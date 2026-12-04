# ✝ LordsGuide — The Miracle Edition

**AI-powered sermon prep & Bible study. Every purchase gives the gift of Scripture to someone in need.**

[![Deploy to Cloudflare Pages](https://img.shields.io/badge/Deploy-Cloudflare%20Pages-F38020?logo=cloudflare)](https://pages.cloudflare.com)
[![Tests](https://img.shields.io/badge/Tests-37%2F37%20passing-brightgreen)]()
[![License: MIT](https://img.shields.io/badge/License-MIT-gold)]()

---

## What Is LordsGuide?

LordsGuide is a mobile-first PWA that gives pastors and believers AI-powered tools for sermon preparation, Bible study, and community prayer — with a unique **buy-one-give-one model** where every paid subscription gifts a free "Miracle" tier to a pastor who can't afford study tools.

### Key Features

- 🎤 **AI Sermon Builder** — Generate 3-point sermon outlines from any passage
- 📖 **Live KJV Bible** — Verse-by-verse reading via bible-api.com
- 📚 **6 Source Types** — Commentary, Lexicon, Compare, Dictionary, Cross-Refs, Devotional
- 📄 **Document Builder** — Tap-to-add blocks, reorder, edit, export
- 📺 **Podium Mode** — Full-screen preaching view with font control + back navigation
- 🙏 **Prayer Power Map** — 24-hour timezone clock, global prayer focuses, community prayer wall
- 📰 **Daily Faith Briefing** — AI-curated news (local/regional/global) with prayer points
- 💡 **Illustration Library** — AI-generated sermon illustrations saved to persistent library
- 🎵 **Worship Song Writer** — AI-generated original worship songs
- 🎮 **Bible Games** — 6 quiz categories with AI-generated questions
- 📅 **Events Board** — Community event posting with reactions
- 👨‍👩‍👧‍👦 **Family Activities** — AI-generated weekly faith activity packs
- 🌍 **12 Languages** — English, Spanish, Tagalog, Portuguese, French, Korean, Chinese, Swahili, Hindi, Arabic, Indonesian, Amharic
- 📴 **Works Offline** — LRU cache with automatic fallback

### The Miracle Model

```
🙏 Someone Asks  →  💛 You Give  →  ✝ They Receive  →  🌊 The Ripple
```

Every Shepherd ($9/mo) subscription gifts a free Miracle account to a pastor in need. The love of giving keeps giving.

---

## Quick Start (Local Development)

```bash
# 1. Clone the repo
git clone https://github.com/kjssamsungdev-max/lordsguide.git
cd lordsguide

# 2. Install dependencies
npm install

# 3. Set up environment
cp .env.example .env.local
# Edit .env.local with your proxy URL (see API Proxy section below)

# 4. Run dev server
npm run dev
# Opens at http://localhost:3000

# 5. Run tests
npm test
# 37/37 should pass
```

---

## Deploy to Cloudflare Pages

### Prerequisites

- [Cloudflare account](https://dash.cloudflare.com/sign-up)
- [Wrangler CLI](https://developers.cloudflare.com/workers/wrangler/install-and-update/) installed
- [Anthropic API key](https://console.anthropic.com/)

### Step 1: Deploy the API Proxy (keeps your API key server-side)

```bash
cd api-proxy

# Deploy the Worker
npx wrangler deploy

# Set your Anthropic API key as a secret (never in code!)
npx wrangler secret put ANTHROPIC_API_KEY
# → paste your API key when prompted
```

Your proxy will be live at `https://lg-api-proxy.<your-subdomain>.workers.dev`

### Step 2: Deploy the Frontend

```bash
# Back to project root
cd ..

# Build
npm run build

# Deploy to Cloudflare Pages
npx wrangler pages deploy dist --project-name=lordsguide
```

### Step 3: Set Environment Variables

In [Cloudflare Dashboard](https://dash.cloudflare.com) → Pages → lordsguide → Settings → Environment variables:

| Variable | Value |
|---|---|
| `VITE_ANTHROPIC_PROXY_URL` | `https://lg-api-proxy.<your-subdomain>.workers.dev` |
| `VITE_PAYMENT_URL` | `https://lg-payments.<your-subdomain>.workers.dev` |

### Step 4: (Optional) Set up GitHub CI/CD

Add these secrets in GitHub → Settings → Secrets:

| Secret | Where to find it |
|---|---|
| `CLOUDFLARE_API_TOKEN` | Cloudflare Dashboard → My Profile → API Tokens → Create Token → "Edit Cloudflare Workers" |
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare Dashboard → any domain → Overview → right sidebar |

Every push to `master` runs the tests and the build; PRs get preview URLs. The production
deploy job is gated on `main` and does not run today — see the comment in `.github/workflows/deploy.yml`
before relying on it, and make sure the Cloudflare Pages production branch matches.

---

## Project Structure

```
lordsguide/
├── src/
│   ├── scripture-forge.jsx     # Main app (~3,900 lines, single-file React)
│   ├── scripture-forge.test.js  # 37 tests (self-contained runner)
│   ├── lib/
│   │   └── core.js              # Pure helpers shared by the app and the tests
│   └── main.jsx               # React entry point + storage polyfill
├── api-proxy/
│   ├── worker.js              # Cloudflare Worker API proxy
│   └── wrangler.toml           # Worker config
├── stripe-worker/
│   ├── worker.js               # Checkout, session verification, status, portal, webhook
│   ├── wrangler.toml           # Worker config (KV id must be filled in)
│   └── SETUP.md                # Stripe setup guide
├── public/
│   ├── manifest.json          # PWA manifest
│   ├── favicon.svg            # Gold cross icon
│   ├── _headers               # Security + caching headers
│   ├── _redirects              # SPA fallback
│   └── _routes.json           # Cloudflare routing
├── .github/workflows/
│   └── deploy.yml             # CI/CD: test → build → deploy
├── index.html                 # Vite entry point
├── package.json               # Dependencies + scripts
├── vite.config.js             # Vite build config
├── wrangler.toml.bak          # Cloudflare Pages config (renamed to .bak — see DEPLOY.md)
├── .env.example               # Environment variable template
├── .gitignore
├── .nvmrc                     # Node 20
├── LICENSE                    # MIT
└── README.md                  # This file
```

---

## Security

- **API key is NEVER in client code.** All AI calls route through the Cloudflare Worker proxy (`api-proxy/worker.js`)
- **Rate limiting:** 60 requests/minute per IP on the proxy, 30/minute on the payment worker
- **Model allowlist:** Only `claude-sonnet-4-6` and `claude-haiku-4-5-20251001` are permitted
- **Request shape:** the proxy forwards only `model`, `max_tokens` (capped at 4,096), `system` and `messages`, with size and count caps
- **CORS:** Only allowed origins can reach the proxy or the payment worker
- **Paid tiers are server-verified:** the app asks the payment worker to confirm the Stripe Checkout session and re-checks the subscription on every load — a URL cannot grant a tier
- **Billing endpoints need a signed token:** `/status` and `/portal` reject requests without one
- **Input sanitization:** `sanitize()` on every user field, plus `maxLength` on the inputs
- **Content disclaimers:** AI-generated content has prominent warnings (red alert for lexicon/compare)

---

## Tests

```bash
npm test
```

37 tests across 10 groups: Sanitization (5), Email Validation (3), Passage Validation (6), Sermon Schema (5), Topical Schema (2), Source Schema (3), JSON Parsing (5), LRU Cache (3), Tier Limits (3), Illustration Validation (2).

The helpers are imported from `src/lib/core.js` — the same module the app imports — so the tests cannot drift away from the shipped code.

---

## Architecture Decisions

| Decision | Rationale |
|---|---|
| Single-file React | Solo developer speed. Split into components when team grows. |
| Cloudflare Pages | Free tier, global CDN, Kevin's existing account |
| Worker API proxy | Keep API keys server-side. $0 on Workers free tier (100K req/day) |
| localStorage polyfill | Bridges Claude artifact `window.storage` to standalone deployment |
| LRU cache | Offline fallback without service worker complexity |
| KJV via bible-api.com | Free, open, no API key needed |

---

## Troubleshooting

| Issue | Fix |
|---|---|
| "API 401" errors | Check `ANTHROPIC_API_KEY` secret is set on the Worker |
| Blank page on deploy | Ensure `VITE_ANTHROPIC_PROXY_URL` is set in Pages env vars |
| "Payment could not be confirmed" | Check `TOKEN_SECRET` and the `LORDSGUIDE_KV` binding on the payment worker |
| Tests fail on `isValidPassage` | Ensure regex handles 3-word books (Song of Solomon) |
| Storage not persisting | Check browser localStorage isn't full or disabled |
| Build fails | Run `node -v` — must be 18+ (use `.nvmrc`: 20) |

---

## License

MIT — Kevin / Artisans F&B Corp, Puerto Princesa, Palawan, Philippines

*"Study to shew thyself approved unto God, a workman that needeth not to be ashamed, rightly dividing the word of truth." — 2 Timothy 2:15 KJV*
