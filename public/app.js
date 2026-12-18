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

// A post counts as "seen" once most of it has been on screen for about a second.
const seen = new Set(store.get("instamed-seen", []));
let saveSeenTimer;
function markSeen(id) {
  if (seen.has(id)) return;
  seen.add(id);
  clearTimeout(saveSeenTimer);
  saveSeenTimer = setTimeout(() => store.set("instamed-seen", [...seen].slice(-3000)), 500);
}
const seenObserver = new IntersectionObserver((entries) => {
  for (const e of entries) {
    const post = e.target;
    if (e.isIntersecting && e.intersectionRatio >= 0.6) {
      post.seenTimer ??= setTimeout(() => markSeen(post.dataset.id), 1000);
    } else {
      clearTimeout(post.seenTimer);
      post.seenTimer = null;
    }
  }
}, { threshold: [0, 0.6] });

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
// ---- animated "story" posts: slides play by themselves like Reels/Stories ----
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

// Builds a text element whose words fade in one after another (start after `delay` ms).
function words(tag, text, delay = 0, className = "") {
  const node = el(tag, { className });
  node.setAttribute("aria-label", text);
  (text ?? "").split(/\s+/).filter(Boolean).forEach((w, i) => {
    const span = el("span", { className: "w", textContent: w });
    span.setAttribute("aria-hidden", "true");
    span.style.setProperty("--d", `${delay + i * 55}ms`);
    node.append(span, " ");
  });
  return node;
}

// How long a slide stays up: enough time to read it, within limits.
function slideDuration(slide, isCover) {
  const n = (slide.textContent.match(/\S+/g) ?? []).length;
  return Math.min(11000, Math.max(4000, (isCover ? 2500 : 2000) + n * 260));
}

let activeStory = null;
function makeStory(post, carousel, slides, bars) {
  const fills = [...bars.querySelectorAll("i")];
  const st = { idx: 0, elapsed: 0, held: false, done: false, playing: false, last: 0, autoScrollUntil: 0 };

  function paintBars() {
    fills.forEach((f, j) => {
      const v = j < st.idx ? 1 : j > st.idx ? 0 : Math.min(1, st.elapsed / slideDuration(slides[st.idx], st.idx === 0));
      f.style.transform = `scaleX(${v})`;
    });
  }
  function animate(i) {
    if (reduceMotion) return;
    const sl = slides[i];
    sl.classList.remove("play");
    void sl.offsetWidth; // restart CSS animations
    sl.classList.add("play");
  }
  function goTo(i) {
    st.idx = i; st.elapsed = 0;
    st.autoScrollUntil = performance.now() + 700;
    carousel.scrollTo({ left: i * carousel.clientWidth, behavior: "smooth" });
    animate(i); paintBars();
  }
  function tick(now) {
    if (!st.playing) return;
    const dt = Math.min(1000, now - st.last); st.last = now;
    const blocked = st.held || document.hidden || document.querySelector("dialog[open]");
    if (!blocked && !st.done) {
      st.elapsed += dt;
      if (st.elapsed >= slideDuration(slides[st.idx], st.idx === 0)) {
        if (st.idx < slides.length - 1) goTo(st.idx + 1);
        else { st.done = true; st.elapsed = slideDuration(slides[st.idx], st.idx === 0); }
      }
      paintBars();
    }
    requestAnimationFrame(tick);
  }
  const api = {
    play() {
      if (st.playing) return;
      if (activeStory && activeStory !== api) activeStory.stop();
      activeStory = api; st.playing = true; st.last = performance.now();
      if (st.elapsed === 0 && !st.done) animate(st.idx);
      requestAnimationFrame(tick);
    },
    stop() { st.playing = false; },
    // user swiped to another slide by hand
    syncTo(i) {
      if (performance.now() < st.autoScrollUntil || i === st.idx) return;
      st.idx = i; st.elapsed = 0; st.done = false;
      animate(i); paintBars();
    },
  };

  // tap right = next, tap left = back, hold = pause (like Instagram stories)
  let down = null, holdTimer;
  carousel.addEventListener("pointerdown", (e) => {
    down = { x: e.clientX, y: e.clientY, t: performance.now() };
    holdTimer = setTimeout(() => { st.held = true; post.classList.add("held"); }, 220);
  });
  const release = (e) => {
    clearTimeout(holdTimer);
    const wasHeld = st.held;
    st.held = false; post.classList.remove("held");
    if (!down || !e) return (down = null);
    const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y) > 10;
    const quick = performance.now() - down.t < 220;
    down = null;
    if (moved || wasHeld || !quick || e.target.closest(".nav")) return;
    const r = carousel.getBoundingClientRect();
    if (e.clientX - r.left < r.width / 3) { if (st.idx > 0) { st.done = false; goTo(st.idx - 1); } }
    else if (st.idx < slides.length - 1) { st.done = false; goTo(st.idx + 1); }
  };
  carousel.addEventListener("pointerup", release);
  carousel.addEventListener("pointercancel", () => release(null));
  carousel.addEventListener("contextmenu", (e) => e.preventDefault()); // long-press shouldn't open a menu

  storyObserver.observe(post);
  post.story = api;
  paintBars();
  return api;
}

// The post most in view plays; others pause.
const storyObserver = new IntersectionObserver((entries) => {
  for (const e of entries) {
    const st = e.target.story;
    if (!st) continue;
    if (e.isIntersecting && e.intersectionRatio >= 0.65) st.play();
    else st.stop();
  }
}, { threshold: [0, 0.65] });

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
  const flag = item.country ?? SOURCES?.journals.find((j) => j.name === item.journal)?.country;
  post.querySelector(".journal").textContent = (flag ? flag + " " : "") + (item.journal ?? item.source);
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
      words("h2", item.hook, 300),
      item.plain_summary && words("p", item.plain_summary, 700, "plain"),
      el("div", { className: "swipe-hint", textContent: "Tap to skip · hold to pause" })),
    ...(item.slides ?? []).map((s, i) =>
      el("div", { className: "slide" },
        el("div", { className: "step", textContent: `${i + 1} · ${s.heading}` }),
        words("p", s.text, 250))),
  ];
  slides.forEach((s) => { s.style.setProperty("--c1", c1); s.style.setProperty("--c2", c2); });
  carousel.append(...slides);

  // story progress bars (replace the old "1/5" counter)
  post.querySelector(".counter").remove();
  const bars = el("div", { className: "bars" }, ...slides.map(() => el("span", {}, el("i"))));
  post.querySelector(".carousel-wrap").append(bars);

  // dots + arrows
  const dots = post.querySelector(".dots");
  const prev = post.querySelector(".prev");
  const next = post.querySelector(".next");
  slides.forEach(() => dots.append(el("span")));
  const update = () => {
    const i = Math.round(carousel.scrollLeft / carousel.clientWidth);
    story.syncTo(i);
    [...dots.children].forEach((d, j) => d.classList.toggle("on", j === i));
    prev.disabled = i === 0;
    next.disabled = i === slides.length - 1;
  };
  const story = makeStory(post, carousel, slides, bars);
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

  seenObserver.observe(post);
  return post;
}

// ---- filters ----
function renderFilters() {
  const counts = {};
  items.forEach((i) => (counts[i.specialty] = (counts[i.specialty] ?? 0) + 1));
  const names = ["All", ...Object.keys(counts).sort((a, b) => counts[b] - counts[a])];
  filtersEl.replaceChildren(...names.map((name) => {
    const label = name === "All" ? "All" : `${accountFor(name).emoji} ${name}`;
    const chip = el("button", { className: "chip", textContent: label });
    chip.setAttribute("aria-pressed", String(name === activeFilter));
    chip.onclick = () => { activeFilter = name; renderFilters(); renderFeed(); };
    return chip;
  }));
}

function renderFeed() {
  const visible = items.filter((i) =>
    view === "saved" ? liked.has(i.id) : activeFilter === "All" || i.specialty === activeFilter);
  if (!visible.length) {
    feedEl.replaceChildren(el("p", { className: "status",
      textContent: view === "saved" ? "Nothing saved yet — tap ♡ on a post to keep it here." : "No posts yet — run the fetch script." }));
    return;
  }
  if (view === "saved") return feedEl.replaceChildren(...visible.map(renderPost));

  const { fresh, old } = orderForFeed(visible);
  const caughtUp = el("div", { className: "caught-up" },
    el("div", { className: "caught-up-icon", textContent: "✓" }),
    el("strong", { textContent: "You're all caught up" }),
    el("span", { textContent: fresh.length ? "You've seen all new posts. Older posts are below." : "You've seen every post. New ones arrive every morning." }));
  feedEl.replaceChildren(...fresh.map(renderPost), ...(old.length ? [caughtUp] : []), ...old.map(renderPost));
}

// Posts you haven't seen yet come first: newest day first, and within a day mixed up
// so the same specialty doesn't come twice in a row. Posts you've seen go below.
function orderForFeed(list) {
  const day = (i) => (i.addedAt ?? i.date ?? "").slice(0, 10);
  const unseen = list.filter((i) => !seen.has(i.id));
  const old = list.filter((i) => seen.has(i.id)).sort((a, b) => (day(b) > day(a) ? 1 : day(b) < day(a) ? -1 : 0));
  const days = {};
  unseen.forEach((i) => (days[day(i)] ??= []).push(i));
  const fresh = Object.keys(days).sort().reverse().flatMap((d) => mixTopics(shuffle(days[d])));
  return { fresh, old };
}
function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
function mixTopics(arr) {
  const out = [], rest = [...arr];
  while (rest.length) {
    const k = rest.findIndex((i) => i.specialty !== out.at(-1)?.specialty);
    out.push(...rest.splice(k < 0 ? 0 : k, 1));
  }
  return out;
}

// ---- loading + refresh ----
async function loadFeed() {
  const res = await fetch(`feed.json?t=${Date.now()}`, { cache: "no-store" });
  if (!res.ok) throw new Error(res.status);
  return res.json();
}

function toast(msg, ms = 2500) {
  toastEl.textContent = msg;
  toastEl.hidden = false;
  clearTimeout(toast.t);
  if (ms) toast.t = setTimeout(() => (toastEl.hidden = true), ms);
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
    if (view === "refs") renderRefs();
    else renderFeed();
    if (!initial) {
      const unseenCount = items.filter((i) => !seen.has(i.id)).length;
      toast(newCount ? `${newCount} new post${newCount > 1 ? "s" : ""} ✨`
        : unseenCount ? `${unseenCount} post${unseenCount > 1 ? "s" : ""} you haven't seen yet, at the top`
        : "You're all caught up ✅");
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  } catch {
    if (initial) feedEl.replaceChildren(el("p", { className: "status", textContent: "Couldn't load the feed. Run `npm run fetch` first." }));
    else toast("Couldn't refresh — try again");
  } finally {
    refreshBtn.classList.remove("spinning");
  }
}

// ---- tabs: home / saved / references ----
const refsEl = document.getElementById("refs");
let view = "home";
let SOURCES = null;

function showView(hash) {
  if (hash === "#owner") { // owner-only setup link: unlock the fetch button on this device
    history.replaceState(null, "", "#refs");
    setTimeout(openTokenSheet, 300);
    hash = "#refs";
  }
  const next = ["home", "saved", "refs"].includes(hash.slice(1)) ? hash.slice(1) : "home";
  const changed = next !== view;
  view = next;
  document.querySelectorAll(".tab").forEach((t) => {
    if (t.dataset.tab === view) t.setAttribute("aria-current", "page");
    else t.removeAttribute("aria-current");
  });
  filtersEl.hidden = view !== "home";
  feedEl.hidden = view === "refs";
  refsEl.hidden = view !== "refs";
  if (view === "refs") renderRefs();
  else renderFeed();
  if (changed) window.scrollTo({ top: 0 });
}

function renderRefs() {
  queueMicrotask(() => updateFetchButton());
  if (!SOURCES) {
    refsEl.replaceChildren(el("p", { className: "status", textContent: "Couldn't load the source list." }));
    return;
  }
  const countBy = (fn) => items.filter(fn).length;
  const ext = { target: "_blank", rel: "noopener" };

  const hero = el("div", { className: "refs-hero" },
    el("h2", { textContent: "📚 Where your posts come from" }),
    el("p", { textContent: "Every card links back to the original paper. Every morning we read journals from all over the world." }),
    el("div", { className: "stats" },
      ...[[SOURCES.journals.length, "journals"],
        [new Set(SOURCES.journals.map((j) => j.country).filter((c) => !"🌐🌍🌎🌏🇪🇺".includes(c))).size, "countries"],
        [items.length, "posts so far"]]
        .map(([n, label]) => el("div", { className: "stat" }, el("b", { textContent: n }), el("span", { textContent: label })))));

  const card = (src, extra) => el("a", { className: "src-card", href: src.url, ...ext },
    el("div", { className: "src-emoji", textContent: src.emoji }),
    el("div", { className: "src-body" },
      el("div", { className: "src-top" }, el("strong", { textContent: src.name }), extra),
      el("div", { className: "src-by", textContent: src.by }),
      el("p", { className: "src-about", textContent: src.about }),
      el("div", { className: "src-foot" },
        el("span", { textContent: src.count != null ? `${src.count} post${src.count === 1 ? "" : "s"} in your feed` : "" }),
        el("span", { className: "visit", textContent: "Visit ↗" }))));

  const databases = SOURCES.databases.map((d) => {
    const preprint = d.kind === "preprint";
    const count = countBy((i) => (preprint ? i.peerReviewed === false : i.peerReviewed !== false));
    return card({ ...d, count }, el("span", { className: "pill" + (preprint ? " preprint" : ""), textContent: preprint ? "Preprints" : "✓ Peer-reviewed" }));
  });

  const tile = (j) => {
    const acc = accountFor(j.specialty ?? "General Medicine");
    const mono = el("div", { className: "j-mono" + (j.mono.length > 3 ? " long" : ""), textContent: j.mono });
    mono.style.setProperty("--c1", acc.colors[0]);
    mono.style.setProperty("--c2", acc.colors[1]);
    const n = countBy((i) => i.journal === j.name);
    return el("a", { className: "j-tile", href: j.url, title: j.full, ...ext },
      mono,
      n ? el("span", { className: "j-count", textContent: n, title: `${n} posts in your feed` }) : null,
      el("div", {}, el("div", { className: "j-name", textContent: j.name }),
        el("div", { className: "j-spec", textContent: `${j.country}  ${j.specialty ?? "All of medicine"}` })),
      el("span", { className: "j-arrow", textContent: "↗" }));
  };
  const order = SOURCES.regionOrder ?? [];
  const regions = [...new Set(SOURCES.journals.map((j) => j.region))]
    .sort((a, b) => (order.indexOf(a) + 1 || 99) - (order.indexOf(b) + 1 || 99));
  const journals = regions.flatMap((r) => {
    const list = SOURCES.journals.filter((j) => j.region === r);
    // each region folds open/closed; the closed view shows its countries' flags
    const flags = [...new Set(list.map((j) => j.country))].join(" ");
    const posts = items.filter((i) => list.some((j) => j.name === i.journal)).length;
    return [el("details", { className: "region-box" },
      el("summary", {},
        el("span", { className: "region-title", textContent: `${SOURCES.regionEmoji?.[r] ?? "🌐"} ${r}` }),
        el("span", { className: "region-count", textContent: `${list.length} journal${list.length === 1 ? "" : "s"}${posts ? ` · ${posts} post${posts === 1 ? "" : "s"}` : ""}` }),
        el("span", { className: "region-flags", textContent: flags })),
      el("div", { className: "journal-grid" }, ...list.map(tile)))];
  });

  const steps = el("div", { className: "steps" },
    ...[["🔎", "New papers found on PubMed & medRxiv"], ["✨", "Simplified by Claude for first-years"], ["📱", "In your feed every morning"]]
      .flatMap(([e, t], i) => [i ? el("span", { className: "step-arrow", textContent: "→" }) : null,
        el("div", { className: "step-box" }, el("span", { className: "e", textContent: e }), t)]));

  refsEl.replaceChildren(
    hero,
    el("h3", { textContent: "Search databases" }), ...databases,
    el("h3", { textContent: "Journals we follow" }), ...journals,
    el("h3", { textContent: "How your cards are made" }), steps,
    el("div", { style: "height:12px" }), ...SOURCES.tools.map((t) => card(t, el("span", { className: "pill", textContent: "AI" }))),
    ...(ghToken() ? [
    el("h3", { textContent: "Update the feed" }),
    el("div", { className: "fetch-card" },
      el("p", { textContent: "New articles arrive by themselves every morning. Use this only if you want them right now: it takes about 2 minutes and uses a little Claude credit." }),
      el("p", { className: "fetch-meta", textContent: feedUpdated ? `Last update: ${new Date(feedUpdated).toLocaleString(undefined, { weekday: "short", hour: "2-digit", minute: "2-digit" })}` : "" }),
      Object.assign(el("button", { id: "fetch-now", className: "fetch-btn" }), { onclick: () => runJob() }),
      Object.assign(el("button", { className: "link-btn", textContent: "Change or remove GitHub token" }), { onclick: openTokenSheet })),
    ] : []),
    el("p", { className: "refs-note", textContent: "Summaries are written by AI from the abstract only — always check the original paper before relying on a result." }),
  );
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
    tab: view,
    filter: activeFilter,
    screen: `${innerWidth}x${innerHeight}`,
    installedApp: matchMedia("(display-mode: standalone)").matches || navigator.standalone === true,
    theme: matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light",
    feedUpdated: feedUpdated ?? "unknown",
    time: new Date().toISOString(),
  };
  if (best && view !== "refs") {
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
  if (ctx.tab === "refs") return "📍 References page";
  if (!ctx.postId) return `📍 ${ctx.tab === "saved" ? "Saved" : "Home"} · filter: ${ctx.filter}`;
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

// ---- auto-update: installed home-screen apps keep old files around, so whenever the
// app is opened or brought back to the front, check for a newer version and reload.
const BUILD = document.querySelector('meta[name="build"]')?.content ?? "__BUILD__";
async function checkForUpdate() {
  if (BUILD === "__BUILD__") return; // local testing, nothing to compare
  try {
    const res = await fetch(`version.json?t=${Date.now()}`, { cache: "no-store" });
    const { build } = await res.json();
    if (!build || build === BUILD) return;
    // reload at most once per new version, so a stubborn cache can't cause a reload loop
    let tried = null;
    try { tried = sessionStorage.getItem("instamed-reloaded-for"); } catch {}
    if (tried === build) return;
    try { sessionStorage.setItem("instamed-reloaded-for", build); } catch {}
    location.reload();
  } catch { /* offline: keep the current version */ }
}
document.addEventListener("visibilitychange", () => { if (!document.hidden) checkForUpdate(); });
checkForUpdate();

// ---- ↻ = run the GitHub job that fetches new articles, then load them ----
// The token lives only in this device's storage (never in the code), and should be a
// fine-grained token limited to this repo's Actions.
const WORKFLOW = "daily-feed.yml";
const ghSheet = document.getElementById("gh-sheet");
const ghInput = document.getElementById("gh-token");
let jobRunning = false;

const ghToken = () => store.get("instamed-gh-token", null);
function gh(path, options = {}) {
  return fetch(`https://api.github.com/repos/${FEEDBACK_REPO}${path}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${ghToken()}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      ...(options.body ? { "Content-Type": "application/json" } : {}),
    },
    cache: "no-store",
  });
}
async function latestRun() {
  const res = await gh(`/actions/workflows/${WORKFLOW}/runs?per_page=1&event=workflow_dispatch`);
  if (!res.ok) throw Object.assign(new Error("github"), { status: res.status });
  return (await res.json()).workflow_runs?.[0] ?? null;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const mmss = (ms) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;

function openTokenSheet() {
  ghInput.value = "";
  ghSheet.showModal();
}
document.getElementById("gh-save").onclick = () => {
  const t = ghInput.value.trim();
  if (!/^(github_pat_|ghp_)/.test(t)) { toast("That doesn't look like a GitHub token"); return ghInput.focus(); }
  store.set("instamed-gh-token", t);
  ghSheet.close();
  toast("Fetch button unlocked on this device 🔓", 3000);
  location.hash = "#refs";
  if (view === "refs") renderRefs();
};
document.getElementById("gh-forget").onclick = () => {
  store.set("instamed-gh-token", null);
  ghSheet.close();
  toast("Token removed from this device");
  if (view === "refs") renderRefs();
};
ghSheet.addEventListener("click", (e) => { if (e.target === ghSheet) ghSheet.close(); });

async function runJob() {
  if (!ghToken()) return openTokenSheet();
  if (jobRunning) return toast("Already fetching new articles… ⏳");
  jobRunning = true;
  updateFetchButton();
  const started = Date.now();
  try {
    let run = await latestRun();
    const busy = run && run.status !== "completed";
    if (!busy) {
      const ago = run ? Date.now() - new Date(run.updated_at) : Infinity;
      if (ago < 15 * 60000 && !confirm(`New articles were fetched ${Math.round(ago / 60000)} min ago. Fetch again?
(Each fetch uses a little Claude credit.)`)) {
        jobRunning = false;
        return refresh(false);
      }
      const res = await gh(`/actions/workflows/${WORKFLOW}/dispatches`, { method: "POST", body: JSON.stringify({ ref: "main" }) });
      if (!res.ok) throw Object.assign(new Error("github"), { status: res.status });
    }
    toast("Fetching new articles… ⏳", 0);
    // follow the run until it finishes (fetch + Claude + deploy, usually ~2 min)
    for (;;) {
      await sleep(8000);
      toast(`Fetching new articles… ${mmss(Date.now() - started)} ⏳`, 0);
      updateFetchButton(`Fetching… ${mmss(Date.now() - started)} ⏳`);
      run = await latestRun();
      const ours = run && (busy || new Date(run.created_at) >= started - 30000);
      if (ours && run.status === "completed") break;
      if (Date.now() - started > 10 * 60000) throw new Error("timeout");
    }
    if (run.conclusion !== "success") throw new Error("failed");
    jobRunning = false;
    await sleep(3000); // give the website a moment to update
    await refresh(false);
    checkForUpdate();
  } catch (err) {
    if (err.status === 401 || err.status === 403 || err.status === 404) {
      toast("GitHub didn't accept the token — please add it again", 4000);
      store.set("instamed-gh-token", null);
      setTimeout(openTokenSheet, 800);
    } else if (err.message === "failed") {
      toast("The fetch job failed — check the Actions tab on GitHub", 5000);
    } else if (err.message === "timeout") {
      toast("Still running on GitHub — check again in a minute", 5000);
    } else {
      toast("Couldn't reach GitHub — showing the current feed", 4000);
      refresh(false);
    }
  } finally {
    jobRunning = false;
    updateFetchButton();
  }
}

function updateFetchButton(text) {
  const btn = document.getElementById("fetch-now");
  if (!btn) return;
  btn.disabled = jobRunning;
  btn.textContent = jobRunning ? (text ?? "Fetching… ⏳") : "⟳  Fetch new articles now";
}

// ---- pull down at the top of the feed: reload and put unseen posts first ----
const PULL_TRIGGER = 64; // how far (after resistance) you must pull before it fires
function showPtr(px) {
  refreshBtn.style.setProperty("--pull", px + "px");
  refreshBtn.style.setProperty("--ptr-o", Math.min(1, px / 40));
}
let pullStart = null, pullDist = 0, pulling = false;
addEventListener("touchstart", (e) => {
  if (scrollY > 0 || view !== "home" || document.querySelector("dialog[open]") || e.touches.length > 1) return;
  pullStart = { x: e.touches[0].clientX, y: e.touches[0].clientY };
  pulling = false;
}, { passive: true });
addEventListener("touchmove", (e) => {
  if (!pullStart) return;
  const dx = e.touches[0].clientX - pullStart.x, dy = e.touches[0].clientY - pullStart.y;
  if (!pulling) {
    // only a clear, mostly-vertical downward pull counts (not swiping through slides)
    if (dy > 10 && dy > Math.abs(dx) * 2 && scrollY <= 0) pulling = true;
    else if (Math.abs(dx) > 10 || dy < -5) { pullStart = null; return; }
    else return;
  }
  pullDist = Math.min(96, dy * 0.45); // resistance
  refreshBtn.classList.add("dragging");
  refreshBtn.classList.toggle("armed", pullDist >= PULL_TRIGGER);
  showPtr(pullDist);
}, { passive: true });
function endPull() {
  if (!pullStart) return;
  const fire = pulling && pullDist >= PULL_TRIGGER;
  pullStart = null; pulling = false; pullDist = 0;
  refreshBtn.classList.remove("dragging", "armed");
  if (!fire) return showPtr(0);
  showPtr(56);
  refreshBtn.classList.add("spinning");
  checkForUpdate();
  Promise.all([refresh(false), sleep(600)]).finally(() => { refreshBtn.classList.remove("spinning"); showPtr(0); });
}
addEventListener("touchend", endPull);
addEventListener("touchcancel", endPull);
const getJSON = (url) => fetch(url).then((r) => r.json()).catch(() => null);
Promise.all([getJSON("specialties.json"), getJSON("sources.json")]).then(([spec, src]) => {
  SPECIALTIES = spec ?? {}; // posts still render with the default icon if missing
  SOURCES = src;
  showView(location.hash);
  refresh(true);
});
addEventListener("hashchange", () => showView(location.hash));
