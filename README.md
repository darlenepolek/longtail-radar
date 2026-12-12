# LongTail Radar

**Screen thousands of Solana long-tail tokens by transparent market risk — then check how much of your own wallet sits in the danger zone.** LongTail Radar pulls the Solana ecosystem from the CoinGecko API, scores every token 0–100 from five explainable factors (ATH drawdown, 7-day volatility, liquidity, market-cap tier, 24h shock), and lets you sort, filter and inspect the long tail in seconds. Connect a Solana wallet read-only (or paste any public address) and it maps your holdings to the same risk bands, so "how exposed am I?" becomes a number, not a vibe. Built for the **Long Tail Hackathon (CoinGecko API × Superteam)**, Analytics, Data & Media track.

> The risk score summarises historical market behaviour. It does not predict prices and is **not financial advice**.

## Screenshots

> Captured 12 Dec 2026 from the final build with live CoinGecko data.

**Live screener — 500 Solana-ecosystem tokens, KPI strip, risk bands, token detail**

![Live screener](screenshots/final-screener.png)

**Token detail — 7-day chart and transparent risk factor breakdown**

![Token detail](screenshots/final-detail.png)

**Wallet exposure (read-only) — SOL balance, matched value, High+Extreme share**

![Wallet exposure](screenshots/final-wallet.png)

**Mobile — same screener, no horizontal scroll**

![Mobile](screenshots/final-mobile.png)

## Quick start

Zero-build static app — no install step, no bundler.

```bash
git clone <this-repo>
cd longtail-radar
python3 -m http.server 8080
# open http://localhost:8080
```

Any static file server works (`npx serve`, nginx, GitHub Pages, …). The app is plain HTML/CSS/JS modules.

## CoinGecko API key

Live data needs a CoinGecko key (the public API no longer serves keyless requests reliably):

1. **Free Demo key:** create a free account at [coingecko.com/en/api](https://www.coingecko.com/en/api) and generate a Demo key.
2. **Hackathon Analyst key:** Long Tail participants can claim a free Analyst plan during the hackathon window — use that key for higher limits.
3. In the app, click **API Key** (top right), choose the key type, paste the key, save.

The key is stored **only in your browser's localStorage** and sent only to CoinGecko as a request header (`x-cg-demo-api-key` on `api.coingecko.com`, or `x-cg-pro-api-key` on `pro-api.coingecko.com`). It is never written into code or this repo. See `config.example.js` / `.env.example` for the documented configuration shape.

No key handy? Click **Preview with sample data** — the UI runs on clearly-labelled fictional tokens (persistent "SAMPLE DATA — not live" banner) so every screen can be reviewed. Sample numbers are never presented as real market data.

## How CoinGecko is used

CoinGecko data is the core of the product — every number on screen derives from it:

| Endpoint | Used for |
| --- | --- |
| `GET /coins/markets?vs_currency=usd&category=solana-ecosystem&order=market_cap_desc&per_page=250&page=1..2&sparkline=true&price_change_percentage=1h,24h,7d` | The screener universe: price, 1h/24h/7d change, volume, market cap, ATH change and 7d sparklines for up to 500 Solana-ecosystem tokens. Page 2 is fetched best-effort (page 1 is kept on rate limits). Results are cached in localStorage for 5 minutes with a visible freshness timestamp. |
| `GET /coins/{id}?localization=false&tickers=false&market_data=false&community_data=false&developer_data=false` | Resolves a token's Solana mint (`platforms.solana`) for the Solscan link in the detail panel. Cached permanently per coin. |
| `GET /coins/list?include_platform=true` | Builds a Solana mint → coin-id map (Solana entries only, cached 24h) used to match wallet holdings to screener tokens and price them. |

Derived analytics on top of the raw data: the 0–100 risk score and bands, KPI aggregates (median risk, High+Extreme share, tracked volume), liquidity ratios, portfolio exposure percentages, and all charts (rendered from CoinGecko's 7d sparkline series).

## How Solana is used

Solana integration is **read-only by design** — the app never requests a signature, never builds a transaction, and never asks for a seed phrase:

- **Phantom connect** via `window.solana.connect()`, using only the returned public key. A manual public-address paste is offered as a fallback.
- **Public mainnet RPC** (`https://solana-rpc.publicnode.com`, with `api.mainnet-beta.solana.com` as fallback): `getBalance` for the SOL balance, and holdings via the Jupiter Ultra holdings API (keyless, one call, every token account), with a dependency-free ATA-derivation + `getMultipleAccounts` scan in `solana.js` as fallback. This route exists because public RPC endpoints block the heavy `getTokenAccountsByOwner` method with HTTP 403 and cap `getMultipleAccounts` at 10 accounts per call (both verified Dec 2026 from datacenter and residential networks). Calls are sequential with retry/backoff; if holdings reads fail, the SOL balance still renders with the gap stated in the UI.
- Holdings are matched to CoinGecko tokens by mint address and priced with live CoinGecko data, producing a per-band exposure summary (e.g. "38% of matched value sits in High + Extreme tokens"). Unpriced holdings are listed separately and excluded from the percentage, with the exclusion stated in the UI.
- Token and account links point to Solscan for independent verification.

## Risk score formula

Score = sum of five factors, clamped to 0–100. Bands: **Lower** <25 · **Moderate** 25–49 · **High** 50–74 · **Extreme** ≥75.

| Factor | Max pts | Input (CoinGecko field) | Mapping |
| --- | ---: | --- | --- |
| ATH drawdown | 25 | `ath_change_percentage` | \|drawdown\| capped at 100% → linear |
| 7d volatility | 25 | `price_change_percentage_7d_in_currency` | \|7d move\| capped at 100% → linear |
| Liquidity | 20 | `total_volume / market_cap` | Log scale: ratio ≥0.20 → 0 pts; ≤0.005 → 20 pts |
| Market-cap tier | 15 | `market_cap` | ≥$1B: 0 · ≥$100M: 4 · ≥$10M: 8 · ≥$1M: 12 · below: 15 |
| 24h shock | 15 | `price_change_percentage_24h_in_currency` | \|24h move\| capped at 50% → linear |

**Missing-data policy:** if a factor's input is missing or non-numeric, it contributes 50% of its max points (a neutral midpoint), the token is flagged "partial data" in the UI, and the missing factors are named. Market cap of 0/null counts as the smallest tier (15 pts) with undefined liquidity (neutral 10 pts); a volume of exactly 0 with a valid market cap is treated as real data (full 20 liquidity pts).

The scoring code is a pure module (`risk.js`) with unit tests covering band boundaries, tier boundaries, liquidity monotonicity, missing fields, and zero market cap/volume:

```bash
node --test risk.test.mjs solana.test.mjs  # 20 tests
```

## Project structure

```
index.html          App shell (screener, detail, wallet, formula)
styles.css          OLED slate design system, responsive, no h-scroll
app.js              UI wiring: modes, filters, sorting, detail, wallet
risk.js             Pure risk-scoring module (documented formula)
risk.test.mjs       node:test unit tests for risk.js (17)
solana.test.mjs     node:test unit tests for solana.js (3)
coingecko.js        CoinGecko API layer (keys, caching, mint resolution)
solana.js           Read-only Solana RPC + Phantom connect
sample-data.js      Fictional preview dataset (banner-labelled)
config.example.js   Optional local config template (no real keys)
.env.example        Documented env shape for future deployments
assets/fonts/       Vendored Fira Sans / Fira Code (OFL) for offline use
screenshots/        Preview captures
```

## Disclosure

Built 11-15 Dec 2026 during the Long Tail Hackathon. Concept inspired by the author's earlier token-radar experiments; all code in this repo was written fresh for this entry.

AI tools assisted with code generation; the entry is owned and submitted by a real person (MadWar). No fabricated market data is presented as real: the only non-live dataset is the explicitly-labelled sample preview.

## Attribution & license

- Market data: **Data by CoinGecko** — https://www.coingecko.com/en/api
- Chain reads: **Powered by Solana** — public mainnet RPC; explorer links via Solscan.
- Fonts: Fira Sans & Fira Code, SIL Open Font License 1.1 (vendored in `assets/fonts/`).
- Code: MIT (see `LICENSE`).
