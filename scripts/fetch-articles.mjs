// Fetches new medical research (PubMed core clinical journals + medRxiv preprints),
// turns each article into a swipeable card with Claude, and saves public/feed.json.
//
//   npm run fetch          -> summaries written by Claude (needs ANTHROPIC_API_KEY)
//   npm run fetch:no-ai    -> cards built straight from the abstract (free, for testing)

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Anthropic from "@anthropic-ai/sdk";

const here = path.dirname(fileURLToPath(import.meta.url));
const FEED_PATH = path.join(here, "..", "public", "feed.json");

// Load settings from the local .env file, if there is one (GitHub uses its own secrets instead).
try {
  const envText = await fs.readFile(path.join(here, "..", ".env"), "utf8");
  for (const line of envText.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
} catch {
  /* no .env file */
}
const key = process.env.ANTHROPIC_API_KEY ?? "";
// Free "--no-ai" cards just cut the abstract (unfinished sentences), so they are only made
// when you ask for them explicitly. The daily GitHub job must never fall back to them.
const NO_AI_REQUESTED = process.argv.includes("--no-ai");
if (process.env.GITHUB_ACTIONS && !NO_AI_REQUESTED && !key.startsWith("sk-ant-")) {
  console.error("✖ ANTHROPIC_API_KEY secret is missing or invalid — not adding any cards.");
  process.exit(1);
}
if (!NO_AI_REQUESTED && !key.startsWith("sk-ant-")) {
  console.error("✖ No API key found. Paste yours into the .env file (see README), or run `npm run fetch:no-ai` for rough test cards.");
  process.exit(1);
}

const PUBMED_COUNT = Number(process.env.PUBMED_COUNT ?? 16); // articles per run
const MEDRXIV_COUNT = Number(process.env.MEDRXIV_COUNT ?? 4); // preprints per run
const MAX_FEED_ITEMS = 300; // oldest cards drop off after this
const LOOKBACK_DAYS = 3;
const MODEL = process.env.CLAUDE_MODEL || "claude-opus-5-5"; // empty/unset -> default

let useAI = !process.argv.includes("--no-ai");

// ---------------------------------------------------------------- helpers

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getJSON(url) {
  const res = await fetch(url, { headers: { "User-Agent": "instamed-feed/0.1" } });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText} for ${url}`);
  return res.json();
}

async function getText(url) {
  const res = await fetch(url, { headers: { "User-Agent": "instamed-feed/0.1" } });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText} for ${url}`);
  return res.text();
}

// PubMed (E-utilities) via POST, so long journal lists don't hit URL-length limits.
async function eutils(tool, params) {
  const res = await fetch(`https://eutils.ncbi.nlm.nih.gov/entrez/eutils/${tool}.fcgi`, {
    method: "POST",
    headers: { "User-Agent": "instamed-feed/0.1", "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params),
  });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText} from PubMed ${tool}`);
  return params.retmode === "json" ? res.json() : res.text();
}

function decodeXml(s = "") {
  return s
    .replace(/<[^>]+>/g, "") // strip inline tags like <i>, <sup>
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

const isoDate = (d) => d.toISOString().slice(0, 10);

// ---------------------------------------------------------------- sources

// Fixed list of specialties ("accounts"), shared with the app.
const SPECIALTIES = JSON.parse(
  await fs.readFile(path.join(here, "..", "public", "specialties.json"), "utf8"),
);
const SPECIALTY_NAMES = Object.keys(SPECIALTIES);
const FALLBACK_SPECIALTY = "General Medicine";

// PubMed journals come from public/sources.json (also shown on the app's References tab).
// Keyed by PubMed abbreviation ([ta]); `specialty` is used when no AI picks one (null = general journal).
const SOURCES = JSON.parse(await fs.readFile(path.join(here, "..", "public", "sources.json"), "utf8"));
const JOURNALS = Object.fromEntries(SOURCES.journals.map((j) => [j.ta, j]));

// medRxiv subject categories -> our specialties (matched by keyword).
const MEDRXIV_CATEGORIES = [
  ["cardio", "Cardiology"], ["oncology", "Oncology"], ["neurology", "Neurology"],
  ["psychiatry", "Psychiatry"], ["addiction", "Psychiatry"], ["infectious", "Infectious Disease"],
  ["hiv", "Infectious Disease"], ["respiratory", "Respiratory Medicine"],
  ["gastro", "Gastroenterology"], ["endocrin", "Endocrinology & Diabetes"],
  ["pediatric", "Pediatrics"], ["obstetric", "Obstetrics & Gynecology"], ["sexual and reproductive", "Obstetrics & Gynecology"],
  ["surgery", "Surgery"], ["anesthesia", "Surgery"], ["orthopedic", "Surgery"],
  ["rheumatology", "Immunology & Rheumatology"], ["immunology", "Immunology & Rheumatology"],
  ["dermatology", "Dermatology"], ["nephrology", "Kidney & Urology"], ["urology", "Kidney & Urology"],
  ["hematology", "Hematology"], ["genetic", "Genetics"], ["epidemiology", "Public Health"],
  ["public and global health", "Public Health"], ["occupational", "Public Health"],
  ["informatics", "Digital Health & AI"], ["pharmacology", "Pharmacology"],
  ["ophthalmology", "Eyes, Ears & Nose"], ["otolaryngology", "Eyes, Ears & Nose"],
  ["geriatric", "Aging & Geriatrics"], ["emergency", "Emergency & Critical Care"],
  ["intensive care", "Emergency & Critical Care"],
];
const specialtyForCategory = (category = "") =>
  MEDRXIV_CATEGORIES.find(([kw]) => category.toLowerCase().includes(kw))?.[1] ?? FALLBACK_SPECIALTY;

async function fetchPubMed() {
  // One search per world region, so busy journals in one region can't crowd out the others.
  const byRegion = {};
  for (const j of SOURCES.journals) (byRegion[j.region] ??= []).push(j.ta);
  const ids = [];
  for (const tas of Object.values(byRegion)) {
    const term =
      `(${tas.map((t) => `"${t}"[ta]`).join(" OR ")}) AND hasabstract[text] ` +
      'AND ("journal article"[pt] OR "review"[pt]) ' +
      "NOT (comment[pt] OR editorial[pt] OR letter[pt] OR news[pt] OR published erratum[pt])";
    const search = await eutils("esearch", {
      db: "pubmed", retmode: "json", datetype: "edat", reldate: String(LOOKBACK_DAYS + 4), retmax: "80", term,
    });
    ids.push(...(search.esearchresult?.idlist ?? []));
    await sleep(400); // NCBI asks for <= 3 requests/second without an API key
  }
  if (!ids.length) return [];

  let xml = "";
  for (let i = 0; i < ids.length; i += 200) {
    xml += await eutils("efetch", { db: "pubmed", retmode: "xml", id: ids.slice(i, i + 200).join(",") });
    await sleep(400);
  }

  const articles = [];
  for (const block of xml.split("<PubmedArticle>").slice(1)) {
    const pmid = block.match(/<PMID[^>]*>(\d+)<\/PMID>/)?.[1];
    const title = decodeXml(block.match(/<ArticleTitle[^>]*>([\s\S]*?)<\/ArticleTitle>/)?.[1]);
    const ta = decodeXml(block.match(/<MedlineTA>([\s\S]*?)<\/MedlineTA>/)?.[1]);
    const known = JOURNALS[ta];
    const journal =
      known?.name ?? decodeXml(block.match(/<Journal>[\s\S]*?<Title>([\s\S]*?)<\/Title>/)?.[1]);
    const doi = block.match(/<ArticleId IdType="doi">([^<]+)<\/ArticleId>/)?.[1];
    const sections = [...block.matchAll(/<AbstractText([^>]*)>([\s\S]*?)<\/AbstractText>/g)].map(
      ([, attrs, text]) => {
        const label = attrs.match(/Label="([^"]+)"/)?.[1];
        return { label: label ? label.toUpperCase() : null, text: decodeXml(text) };
      },
    );
    const abstract = sections.map((s) => (s.label ? `${s.label}: ${s.text}` : s.text)).join("\n");
    if (!pmid || !title || abstract.length < 300) continue;
    articles.push({
      id: `pubmed-${pmid}`,
      source: "PubMed",
      journal,
      journalSpecialty: known?.specialty ?? null,
      country: known?.country ?? null,
      region: known?.region ?? "Other",
      peerReviewed: true,
      date: isoDate(new Date()),
      url: `https://pubmed.ncbi.nlm.nih.gov/${pmid}/`,
      doiUrl: doi ? `https://doi.org/${doi}` : null,
      title,
      abstract,
      sections,
    });
  }
  return articles;
}

// Pick articles fairly: rotate through world regions, and within a region through journals,
// so busy journals (and busy regions) can't fill the whole feed.
function pickBalanced(articles, count) {
  const order = SOURCES.regionOrder ?? [];
  const regions = {};
  for (const a of articles) ((regions[a.region] ??= {})[a.journal] ??= []).push(a);
  const queues = Object.keys(regions)
    .sort((a, b) => (order.indexOf(a) + 1 || 99) - (order.indexOf(b) + 1 || 99))
    .map((r) => {
      const journals = Object.values(regions[r]);
      const q = [];
      for (let i = 0; journals.some((j) => j[i]); i++) journals.forEach((j) => j[i] && q.push(j[i]));
      return q;
    });
  const picked = [];
  for (let i = 0; picked.length < count && queues.some((q) => q[i]); i++)
    for (const q of queues) if (q[i] && picked.length < count) picked.push(q[i]);
  return picked;
}

// medRxiv: health-science preprints (new, NOT yet peer reviewed).
async function fetchMedRxiv(count) {
  const to = new Date();
  const from = new Date(Date.now() - LOOKBACK_DAYS * 86400000);
  const data = await getJSON(
    `https://api.biorxiv.org/details/medrxiv/${isoDate(from)}/${isoDate(to)}/0`,
  );
  return (data.collection ?? [])
    .filter((p) => p.version === "1" && p.abstract?.length > 300)
    .slice(0, count)
    .map((p) => ({
      id: `medrxiv-${p.doi}`,
      source: "medRxiv",
      journal: "medRxiv",
      journalSpecialty: specialtyForCategory(p.category),
      peerReviewed: false,
      date: p.date,
      url: `https://www.medrxiv.org/content/${p.doi}v${p.version}`,
      doiUrl: `https://doi.org/${p.doi}`,
      title: decodeXml(p.title),
      abstract: decodeXml(p.abstract),
      sections: [],
    }));
}

// ---------------------------------------------------------------- card writing

const CARD_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["hook", "plain_summary", "emoji", "specialty", "tags", "slides", "caption", "key_terms"],
  properties: {
    hook: { type: "string", description: "Cover headline: max 8 words, everyday words, no jargon" },
    plain_summary: {
      type: "string",
      description: "Cover subtitle: one sentence, max 20 words, explaining the study like to a friend",
    },
    emoji: { type: "string", description: "One emoji that fits this specific study" },
    specialty: { type: "string", enum: SPECIALTY_NAMES },
    tags: { type: "array", items: { type: "string" } },
    slides: {
      type: "array",
      description: "Exactly 4 slides: The finding, How they studied it, Why it matters, Keep in mind",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["heading", "text"],
        properties: { heading: { type: "string" }, text: { type: "string" } },
      },
    },
    caption: { type: "string", description: "4-6 sentence summary for the 'more' section" },
    key_terms: {
      type: "array",
      description: "2-3 terms a medical student might want defined",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["term", "definition"],
        properties: { term: { type: "string" }, definition: { type: "string" } },
      },
    },
  },
};

const SYSTEM_PROMPT = `You turn new medical research abstracts into swipeable social-style cards for FIRST-YEAR medical students. They know basic biology but have not yet studied clinical medicine, statistics or trial design.

The cover is the first thing they see while scrolling, so keep it very simple:
- hook: max 8 words, everyday language, no abbreviations or drug names (say "a new psoriasis pill", not "Envudeucitinib").
- plain_summary: one sentence, max 20 words, as if explaining to a friend over coffee.

Then write 4 slides, in this order, with these headings:
1. "The finding" – the main result in 1–2 short sentences. Translate numbers into plain words ("about a third fewer heart attacks"), and give the original number in brackets only if it helps.
2. "How they studied it" – who was studied, how many, and how, in plain words. Briefly explain the study type (e.g. "a randomised trial: patients were split by chance into two groups").
3. "Why it matters" – why a future doctor should care.
4. "Keep in mind" – the main limitation, explained simply (e.g. "this shows a link, not proof of cause").

Each slide text must be under 40 words. When a medical term is unavoidable, explain it in a few words right after it. Choose the single best specialty from the list for this study. In key_terms, define 2–3 words from the study that a first-year would not know yet.

Be accurate: report only what the abstract supports, never invent numbers, and do not overstate causation. Simple must never mean wrong.`;

let client;
async function writeCardWithClaude(article) {
  client ??= new Anthropic();
  const response = await client.beta.messages.create({
    model: MODEL,
    max_tokens: 16000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: "low", format: { type: "json_schema", schema: CARD_SCHEMA } },
    system: SYSTEM_PROMPT,
    messages: [
      {
        role: "user",
        content:
          `Source: ${article.journal}${article.peerReviewed ? "" : " (preprint, NOT peer reviewed)"}\n` +
          `Title: ${article.title}\n\nAbstract:\n${article.abstract}`,
      },
    ],
  });
  if (response.stop_reason === "refusal") throw new Error("Claude declined this article");
  if (response.stop_reason === "max_tokens") throw new Error("response was cut off");
  const text = response.content.find((b) => b.type === "text")?.text;
  if (!text) throw new Error("no text in response");
  return JSON.parse(text);
}

// Free fallback: build the slides straight from the abstract's own sections.
function writeCardWithoutAI(article) {
  const clip = (s, n = 280) => (s.length > n ? s.slice(0, n).replace(/\s+\S*$/, "") + "…" : s);
  const find = (...labels) =>
    article.sections.find((s) => s.label && labels.some((l) => s.label.includes(l)))?.text;
  const sentences = article.abstract.replace(/^[A-Z ]+: /gm, "").split(/(?<=\.)\s+/);
  const slides = [
    { heading: "The finding", text: clip(find("RESULT", "FINDING") ?? sentences.slice(-3).join(" ")) },
    { heading: "How they studied it", text: clip(find("METHOD", "DESIGN") ?? sentences.slice(1, 3).join(" ")) },
    { heading: "Why it matters", text: clip(find("CONCLUSION", "INTERPRETATION") ?? sentences.slice(-1).join(" ")) },
    { heading: "Background", text: clip(find("BACKGROUND", "IMPORTANCE", "OBJECTIVE") ?? sentences[0]) },
  ];
  const specialty = article.journalSpecialty ?? FALLBACK_SPECIALTY;
  const words = article.title.split(" ");
  return {
    hook: words.length > 12 ? words.slice(0, 12).join(" ").replace(/[,:;]$/, "") + "…" : article.title,
    plain_summary: "",
    emoji: SPECIALTIES[specialty].emoji,
    specialty,
    tags: [],
    slides,
    caption: clip(sentences.join(" "), 700),
    key_terms: [],
  };
}

async function toCard(article) {
  let card;
  let aiSummary = false;
  if (useAI) {
    try {
      card = await writeCardWithClaude(article);
      aiSummary = true;
    } catch (err) {
      if (err instanceof Anthropic.AuthenticationError) {
        console.warn("⚠ The Anthropic API key was rejected – skipping the remaining articles.");
        useAI = false;
      } else {
        console.warn(`⚠ Claude failed for ${article.id}: ${err.message} – skipped, will retry next run`);
      }
      return null; // never fall back to cut-off abstract cards; the article is retried next run
    }
  } else {
    if (!NO_AI_REQUESTED) return null; // AI was switched off by an error: skip, don't make cut-off cards
    card = writeCardWithoutAI(article);
  }
  if (!SPECIALTIES[card.specialty]) card.specialty = article.journalSpecialty ?? FALLBACK_SPECIALTY;
  const { abstract, sections, journalSpecialty, ...meta } = article;
  return { ...meta, ...card, aiSummary, model: aiSummary ? MODEL : null, addedAt: new Date().toISOString() };
}

// ---------------------------------------------------------------- main

async function main() {
  let feed = { updated: null, items: [] };
  try {
    feed = JSON.parse(await fs.readFile(FEED_PATH, "utf8"));
  } catch {
    /* first run */
  }
  const seen = new Set(feed.items.map((i) => i.id));

  const results = await Promise.allSettled([fetchPubMed(), fetchMedRxiv(MEDRXIV_COUNT * 3)]);
  results.forEach((r, i) => r.status === "rejected" && console.warn(`⚠ Source ${i} failed: ${r.reason.message}`));
  const [pubmed, medrxiv] = results.map((r) => (r.status === "fulfilled" ? r.value : []));

  const fresh = [
    ...pickBalanced(pubmed.filter((a) => !seen.has(a.id)), PUBMED_COUNT),
    ...medrxiv.filter((a) => !seen.has(a.id)).slice(0, MEDRXIV_COUNT),
  ];
  if (process.env.DRY_RUN) { // preview the selection only: no Claude, no changes to feed.json
    fresh.forEach((f) => console.log(`${(f.country ?? "🧪").padEnd(3)} ${f.journal.slice(0, 42).padEnd(42)} | ${f.title.slice(0, 60)}`));
    return;
  }
  console.log(`Found ${fresh.length} new articles (${useAI ? `Claude summaries with ${MODEL}` : "no-AI mode"}).`);

  const cards = [];
  for (let i = 0; i < fresh.length; i += 4) {
    // 4 at a time keeps us well inside rate limits
    cards.push(...(await Promise.all(fresh.slice(i, i + 4).map(toCard))).filter(Boolean));
    console.log(`  ${cards.length}/${fresh.length} cards done`);
  }

  feed.items = [...cards, ...feed.items].slice(0, MAX_FEED_ITEMS);
  feed.updated = new Date().toISOString();
  await fs.mkdir(path.dirname(FEED_PATH), { recursive: true });
  await fs.writeFile(FEED_PATH, JSON.stringify(feed, null, 2));
  console.log(`Saved ${feed.items.length} cards to public/feed.json`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
