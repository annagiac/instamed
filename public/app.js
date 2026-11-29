// InstaMed feed: renders feed.json as Instagram-style posts with swipeable slides.

// Each specialty is an "account" with its own icon + colours (public/specialties.json).
let SPECIALTIES = {};
const DEFAULT_ACCOUNT = { emoji: "🩺", colors: ["#0ea5a4", "#155e75"] };
const accountFor = (specialty) => SPECIALTIES[specialty] ?? DEFAULT_ACCOUNT;
const handleFor = (specialty = "medicine") =>
  specialty.toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");

const feedEl = document.getElementById("feed");
const filtersEl = document.getElementById("filters");
const template = document.getElementById("post-template");
const refreshBtn = document.getElementById("refresh");
const toastEl = document.getElementById("toast");

let items = [];
let feedUpdated = null;
let activeFilter = "All";

// ---- tiny localStorage wrapper (saved posts) ----
const store = {
  get(key, fallback) {
    try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
  },
  set(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private mode */ }
  },
};
const liked = new Set(store.get("instamed-liked", []));

function timeAgo(iso) {
  const days = Math.floor((Date.now() - new Date(iso)) / 86400000);
  if (days < 1) return "Today";
  if (days === 1) return "Yesterday";
  if (days < 7) return `${days} days ago`;
  return new Date(iso).toLocaleDateString(undefined, { month: "long", day: "numeric" });
}

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter(Boolean));
  return node;
}

// ---- build one post ----
function renderPost(item) {
  const post = template.content.firstElementChild.cloneNode(true);
  post.dataset.id = item.id;
  const account = accountFor(item.specialty);
  const [c1, c2] = account.colors;
  const handle = handleFor(item.specialty);

  const avatar = post.querySelector(".avatar");
  avatar.textContent = account.emoji;
  avatar.style.setProperty("--ring", c1);
  avatar.style.setProperty("--avatar-bg", `color-mix(in srgb, ${c1} 18%, var(--chip))`);
  post.querySelector(".specialty").textContent = handle;
  post.querySelector(".journal").textContent = item.journal ?? item.source;
  const badge = post.querySelector(".badge");
  const preprint = item.peerReviewed === false;
  badge.textContent = preprint ? "Preprint" : "✓ Peer-reviewed";
  badge.classList.toggle("preprint", preprint);
  badge.title = preprint ? "Not yet checked by other scientists" : "Checked by other scientists before publishing";
  post.querySelector(".when").textContent = timeAgo(item.addedAt ?? item.date);
  post.querySelector(".open").href = item.url;

  // slides: cover + content slides
  const carousel = post.querySelector(".carousel");
  const slides = [
    el("div", { className: "slide cover" },
      el("div", { className: "big-emoji", textContent: item.emoji ?? account.emoji }),
      el("div", { className: "step", textContent: item.specialty ?? "Medicine" }),
      el("h2", { textContent: item.hook }),
      item.plain_summary && el("p", { className: "plain", textContent: item.plain_summary }),
      el("div", { className: "swipe-hint", textContent: "Swipe to learn more →" })),
    ...(item.slides ?? []).map((s, i) =>
      el("div", { className: "slide" },
        el("div", { className: "step", textContent: `${i + 1} · ${s.heading}` }),
        el("p", { textContent: s.text }))),
  ];
  slides.forEach((s) => { s.style.setProperty("--c1", c1); s.style.setProperty("--c2", c2); });
  carousel.append(...slides);

  // counter, dots, arrows
  const counter = post.querySelector(".counter");
  const dots = post.querySelector(".dots");
  const prev = post.querySelector(".prev");
  const next = post.querySelector(".next");
  slides.forEach(() => dots.append(el("span")));
  const update = () => {
    const i = Math.round(carousel.scrollLeft / carousel.clientWidth);
    counter.textContent = `${i + 1}/${slides.length}`;
    [...dots.children].forEach((d, j) => d.classList.toggle("on", j === i));
    prev.disabled = i === 0;
    next.disabled = i === slides.length - 1;
  };
  carousel.addEventListener("scroll", () => requestAnimationFrame(update), { passive: true });
  const go = (dir) => carousel.scrollBy({ left: dir * carousel.clientWidth, behavior: "smooth" });
  prev.onclick = () => go(-1);
  next.onclick = () => go(1);
  carousel.addEventListener("keydown", (e) => {
    if (e.key === "ArrowRight") go(1);
    if (e.key === "ArrowLeft") go(-1);
  });
  requestAnimationFrame(update);

  // like / save
  const likeBtn = post.querySelector(".like");
  const setLiked = (on) => likeBtn.setAttribute("aria-pressed", String(on));
  setLiked(liked.has(item.id));
  likeBtn.onclick = () => {
    liked.has(item.id) ? liked.delete(item.id) : liked.add(item.id);
    setLiked(liked.has(item.id));
    store.set("instamed-liked", [...liked]);
  };

  // caption: short line + "more"
  post.querySelector(".cap-user").textContent = handle;
  const short = item.caption.length > 110 ? item.caption.slice(0, 110).replace(/\s+\S*$/, "") + "…" : item.caption;
  post.querySelector(".cap-text").textContent = short;

  const full = post.querySelector(".caption-full");
  const moreBtn = post.querySelector(".more");
  if (item.caption.length <= 110) moreBtn.textContent = "details";
  moreBtn.onclick = () => {
    post.querySelector(".cap-text").textContent = item.caption;
    moreBtn.remove();
    full.hidden = false;
  };

  if (item.tags?.length) {
    full.append(el("p", { className: "tags", textContent: item.tags.map((t) => "#" + t.replace(/\s+/g, "")).join(" ") }));
  }
  if (item.key_terms?.length) {
    const dl = el("dl");
    item.key_terms.forEach((k) => dl.append(el("dt", { textContent: k.term }), el("dd", { textContent: k.definition })));
    full.append(el("h3", { textContent: "📚 Key terms" }), dl);
  }
  full.append(
    el("h3", { textContent: "📄 Original article" }),
    el("p", { className: "orig-title", textContent: item.title }),
  );
  const links = el("div", { className: "links" },
    el("a", { className: "primary", href: item.url, target: "_blank", rel: "noopener", textContent: `Read on ${item.source}` }));
  if (item.doiUrl) links.append(el("a", { href: item.doiUrl, target: "_blank", rel: "noopener", textContent: "Full text (DOI)" }));
  full.append(links);
  full.append(el("p", {
    className: "disclaimer",
    textContent: (item.peerReviewed === false ? "⚠ Preprint: not yet peer reviewed. " : "") +
      (item.aiSummary ? "Summary written by AI from the abstract — check the original before relying on it." : "Built from the article abstract."),
  }));

  return post;
}

// ---- filters ----
function renderFilters() {
  const counts = {};
  items.forEach((i) => (counts[i.specialty] = (counts[i.specialty] ?? 0) + 1));
  const names = ["All", "Saved", ...Object.keys(counts).sort((a, b) => counts[b] - counts[a])];
  filtersEl.replaceChildren(...names.map((name) => {
    const label = name === "All" ? "All" : name === "Saved" ? "♡ Saved" : `${accountFor(name).emoji} ${name}`;
    const chip = el("button", { className: "chip", textContent: label });
    chip.setAttribute("aria-pressed", String(name === activeFilter));
    chip.onclick = () => { activeFilter = name; renderFilters(); renderFeed(); };
    return chip;
  }));
}

function renderFeed() {
  const visible = items.filter((i) =>
    activeFilter === "All" ? true : activeFilter === "Saved" ? liked.has(i.id) : i.specialty === activeFilter);
  if (!visible.length) {
    feedEl.replaceChildren(el("p", { className: "status",
      textContent: activeFilter === "Saved" ? "Tap ♡ on a post to save it here." : "No posts yet — run the fetch script." }));
    return;
  }
  feedEl.replaceChildren(...visible.map(renderPost));
}

// ---- loading + refresh ----
async function loadFeed() {
  const res = await fetch(`feed.json?t=${Date.now()}`, { cache: "no-store" });
  if (!res.ok) throw new Error(res.status);
  return res.json();
}

function toast(msg) {
  toastEl.textContent = msg;
  toastEl.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => (toastEl.hidden = true), 2500);
}

async function refresh(initial = false) {
  refreshBtn.classList.add("spinning");
  try {
    const before = new Set(items.map((i) => i.id));
    const data = await loadFeed();
    items = data.items ?? [];
    feedUpdated = data.updated;
    const newCount = items.filter((i) => !before.has(i.id)).length;
    renderFilters();
    renderFeed();
    if (!initial) {
      toast(newCount ? `${newCount} new post${newCount > 1 ? "s" : ""} ✨` : "You're all caught up ✅");
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  } catch {
    if (initial) feedEl.replaceChildren(el("p", { className: "status", textContent: "Couldn't load the feed. Run `npm run fetch` first." }));
    else toast("Couldn't refresh — try again");
  } finally {
    refreshBtn.classList.remove("spinning");
  }
}

// ---- 🐞 feedback: note + where you were in the app ----
const FEEDBACK_REPO = "annagiac/instamed"; // suggestions become GitHub issues here
const bugSheet = document.getElementById("bug-sheet");
const bugText = document.getElementById("bug-text");
const bugWhere = document.getElementById("bug-where");
let bugContext = null;

// Works out which post is in the middle of the screen, which slide it's on, etc.
function currentContext() {
  let best = null, bestDist = Infinity;
  for (const p of feedEl.querySelectorAll(".post")) {
    const r = p.getBoundingClientRect();
    if (r.bottom < 0 || r.top > innerHeight) continue;
    const d = Math.abs((r.top + r.bottom) / 2 - innerHeight / 2);
    if (d < bestDist) { best = p; bestDist = d; }
  }
  const ctx = {
    filter: activeFilter,
    screen: `${innerWidth}x${innerHeight}`,
    installedApp: matchMedia("(display-mode: standalone)").matches || navigator.standalone === true,
    theme: matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light",
    feedUpdated: feedUpdated ?? "unknown",
    time: new Date().toISOString(),
  };
  if (best) {
    const item = items.find((i) => i.id === best.dataset.id);
    const carousel = best.querySelector(".carousel");
    const slides = carousel.querySelectorAll(".slide");
    const idx = Math.round(carousel.scrollLeft / carousel.clientWidth);
    const heading = idx === 0 ? "Cover" : item?.slides?.[idx - 1]?.heading;
    Object.assign(ctx, {
      postId: item?.id,
      postHook: item?.hook,
      specialty: item?.specialty,
      journal: item?.journal,
      slide: `${idx + 1}/${slides.length} (${heading})`,
      captionOpen: !best.querySelector(".caption-full").hidden,
      aiSummary: item?.aiSummary,
      model: item?.model ?? "n/a",
    });
  }
  return ctx;
}

function contextLabel(ctx) {
  if (!ctx.postId) return `📍 Feed · filter: ${ctx.filter}`;
  return `📍 ${handleFor(ctx.specialty)} post · slide ${ctx.slide}` + (ctx.captionOpen ? " · caption open" : "");
}

function feedbackReport() {
  const lines = Object.entries(bugContext).map(([k, v]) => `- **${k}**: ${v}`);
  return `${bugText.value.trim()}\n\n---\n**Where I was in the app**\n${lines.join("\n")}`;
}

document.getElementById("bug-btn").onclick = () => {
  bugContext = currentContext();
  bugWhere.textContent = contextLabel(bugContext);
  bugText.value = store.get("instamed-bug-draft", "");
  bugSheet.showModal();
  bugText.focus();
};
bugText.addEventListener("input", () => store.set("instamed-bug-draft", bugText.value));
bugSheet.addEventListener("click", (e) => { if (e.target === bugSheet) bugSheet.close(); }); // tap backdrop to close

function finishFeedback(msg) {
  store.set("instamed-bug-draft", "");
  bugText.value = "";
  bugSheet.close();
  toast(msg);
}

document.getElementById("bug-send").onclick = () => {
  if (!bugText.value.trim()) return bugText.focus();
  const first = bugText.value.trim().split("\n")[0];
  const title = `🐞 ${first.length > 60 ? first.slice(0, 60) + "…" : first}`;
  const url = `https://github.com/${FEEDBACK_REPO}/issues/new?title=${encodeURIComponent(title)}` +
    `&body=${encodeURIComponent(feedbackReport())}&labels=feedback`;
  window.open(url, "_blank", "noopener");
  finishFeedback("Opening GitHub… tap “Create” there to save it");
};

document.getElementById("bug-copy").onclick = async () => {
  if (!bugText.value.trim()) return bugText.focus();
  try {
    await navigator.clipboard.writeText(feedbackReport());
    finishFeedback("Copied 📋");
  } catch {
    toast("Couldn't copy — select the text and copy it manually");
  }
};

refreshBtn.onclick = () => refresh(false);
fetch("specialties.json")
  .then((r) => r.json())
  .then((s) => (SPECIALTIES = s))
  .catch(() => {}) // posts still render with the default icon
  .finally(() => refresh(true));
