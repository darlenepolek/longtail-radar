// LongTail Radar — optional local config template.
//
// You do NOT need this file to run the app: the recommended way to provide a
// CoinGecko key is the in-app "API Key" settings panel, which stores the key
// only in your browser's localStorage.
//
// If you prefer a file-based setup for local development, copy this file to
// `config.js` (git-ignored) and fill in your key. NEVER commit a real key.
//
//   cp config.example.js config.js
//
// Key types:
//   'demo' — free CoinGecko Demo key  (header x-cg-demo-api-key, api.coingecko.com)
//   'pro'  — Analyst/Pro key          (header x-cg-pro-api-key,  pro-api.coingecko.com)

export const CONFIG = {
  coingeckoKeyType: 'demo',
  coingeckoApiKey: '', // <-- paste your key in config.js only, never here
};
