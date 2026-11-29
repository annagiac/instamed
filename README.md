# InstaMed

A scrollable feed of new medical research, styled like Instagram posts. Scroll down to move between posts, and swipe left inside a post to go through its slides. Tap **more** to see the full summary, key terms and links to the original article.

## How it works

```
PubMed (top journals) ─┐
                       ├─> scripts/fetch-articles.mjs ──> Claude writes the cards ──> public/feed.json ──> app
medRxiv (preprints) ───┘
```

- **Sources:** new papers with abstracts from 52 journals worldwide on PubMed: North America, Europe, China, Japan, Korea, India, Australia, Latin America, Africa and the Middle East. Each run rotates through the regions so no single country dominates. The list is in `public/sources.json`, plus a few medRxiv preprints, which carry a "Preprint" badge.
- **Cards:** each post has a cover slide with a catchy headline and four slides: *The finding*, *How they studied it*, *Why it matters* and *Keep in mind*. The caption holds a longer summary, key terms and links.
- **Daily update:** a GitHub Action runs every morning, adds new cards and redeploys the site.
- **Refresh button (↻):** reloads the feed and tells you how many posts are new.

## Run it locally

```bash
npm install
npm run fetch:no-ai   # free test run: cards are built from the raw abstract, no AI
npm run serve         # open http://localhost:5173 (on your phone, use your PC's IP on the same Wi-Fi)
```

To get the real summaries written by Claude, set your key and run the fetch:

```powershell
$env:ANTHROPIC_API_KEY = "sk-ant-..."   # from https://console.anthropic.com
npm run fetch
```

## Put it online with a daily update (free hosting)

1. Create a GitHub repository and push this folder to it.
2. In the repository, go to **Settings → Secrets and variables → Actions → New repository secret**. Name it `ANTHROPIC_API_KEY` and paste your key.
3. Go to **Settings → Pages → Source** and select **GitHub Actions**.
4. Go to **Actions → Daily feed update → Run workflow** to run it the first time. After that it runs every day at 06:00 UTC.
5. Open the Pages URL on your phone, then choose Share → **Add to Home Screen** so it works like an app.

## Settings

Set these as environment variables, or as `env:` entries in the workflow file:

| Variable | Default | What it does |
|---|---|---|
| `PUBMED_COUNT` | 12 | Journal articles added per run |
| `MEDRXIV_COUNT` | 4 | Preprints added per run |
| `CLAUDE_MODEL` | `claude-opus-5-5` | Model that writes the summaries. `claude-haiku-5-5` costs much less |

**Cost:** roughly 16 short summaries a day. That is about $0.30–0.50 a day on Opus 5.5 (around $10–15 a month), or about 1–2 cents a day on Haiku 5.5.

**Note:** summaries are written by AI from the abstract only. Always check the original paper before you rely on a result.
