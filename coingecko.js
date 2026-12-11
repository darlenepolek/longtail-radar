// CoinGecko API v3 data layer for LongTail Radar.
//
// Key handling: the user's CoinGecko key lives ONLY in this browser's
// localStorage (key "ltr.settings"). It is never written to code, never
// committed to the repo, and is sent only as a request header to CoinGecko.
//   - Demo (free) keys:  header "x-cg-demo-api-key", host api.coingecko.com
//   - Analyst/Pro keys:  header "x-cg-pro-api-key",  host pro-api.coingecko.com
//
// Endpoints used:
//   GET /coins/markets?vs_currency=usd&category=solana-ecosystem
//       &order=market_cap_desc&per_page=250&page={1,2}&sparkline=true
//       &price_change_percentage=1h,24h,7d
//   GET /coins/{id}?localization=false&tickers=false&market_data=false
//       &community_data=false&developer_data=false   (platforms.solana mint)
//   GET /coins/list?include_platform=true            (mint -> coin id map)

const SETTINGS_KEY = 'ltr.settings';
const MARKETS_CACHE_KEY = 'ltr.markets.cache';
const MINT_CACHE_KEY = 'ltr.mints.cache';
const MINT_MAP_CACHE_KEY = 'ltr.mintmap.cache';
const CACHE_TTL_MS = 5 * 60 * 1000; // markets cache: 5 minutes
const MINT_MAP_TTL_MS = 24 * 60 * 60 * 1000; // mint map cache: 24 hours

export function loadSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { keyType: 'demo', apiKey: '' };
    const parsed = JSON.parse(raw);
    return {
      keyType: parsed.keyType === 'pro' ? 'pro' : 'demo',
      apiKey: typeof parsed.apiKey === 'string' ? parsed.apiKey : '',
    };
  } catch {
    return { keyType: 'demo', apiKey: '' };
  }
}

export function saveSettings(settings) {
  localStorage.setItem(
    SETTINGS_KEY,
    JSON.stringify({ keyType: settings.keyType === 'pro' ? 'pro' : 'demo', apiKey: settings.apiKey || '' }),
  );
}

export function clearSettings() {
  localStorage.removeItem(SETTINGS_KEY);
}

function apiBase(settings) {
  return settings.keyType === 'pro' ? 'https://pro-api.coingecko.com/api/v3' : 'https://api.coingecko.com/api/v3';
}

function apiHeaders(settings) {
  const headers = { accept: 'application/json' };
  if (settings.apiKey) {
    if (settings.keyType === 'pro') headers['x-cg-pro-api-key'] = settings.apiKey;
    else headers['x-cg-demo-api-key'] = settings.apiKey;
  }
  return headers;
}

export class CoinGeckoError extends Error {
  constructor(code, message, status) {
    super(message);
    this.code = code; // 'NO_KEY' | 'RATE_LIMIT' | 'HTTP' | 'NETWORK'
    this.status = status ?? null;
  }
}

async function cgFetch(path, settings) {
  let res;
  try {
    res = await fetch(`${apiBase(settings)}${path}`, {
      headers: apiHeaders(settings),
      signal: AbortSignal.timeout(20000),
    });
  } catch (err) {
    throw new CoinGeckoError('NETWORK', `Could not reach CoinGecko (${err.message}). Check your connection and retry.`);
  }
  if (res.status === 401 || res.status === 403) {
    throw new CoinGeckoError(
      'NO_KEY',
      'CoinGecko rejected the request (401/403). Add a free Demo key or your hackathon Analyst key in Settings.',
      res.status,
    );
  }
  if (res.status === 429) {
    throw new CoinGeckoError('RATE_LIMIT', 'CoinGecko rate limit hit (429). Wait a minute, then refresh.', res.status);
  }
  if (!res.ok) {
    throw new CoinGeckoError('HTTP', `CoinGecko returned HTTP ${res.status}.`, res.status);
  }
  return res.json();
}

function readCache(key, ttlMs) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const { ts, data } = JSON.parse(raw);
    if (typeof ts !== 'number' || Date.now() - ts > ttlMs) return null;
    return { ts, data };
  } catch {
    return null;
  }
}

function writeCache(key, data) {
  try {
    localStorage.setItem(key, JSON.stringify({ ts: Date.now(), data }));
  } catch {
    // Storage full/blocked: caching is an optimisation, never fatal.
  }
}

const MARKETS_PATH = (page) =>
  `/coins/markets?vs_currency=usd&category=solana-ecosystem&order=market_cap_desc&per_page=250&page=${page}&sparkline=true&price_change_percentage=1h,24h,7d`;

/**
 * Fetch Solana-ecosystem markets (page 1, plus page 2 when the API allows).
 * Returns { tokens, fetchedAt, fromCache, pages }.
 */
export async function fetchMarkets(settings, { force = false } = {}) {
  if (!force) {
    const cached = readCache(MARKETS_CACHE_KEY, CACHE_TTL_MS);
    if (cached && Array.isArray(cached.data) && cached.data.length > 0) {
      return { tokens: cached.data, fetchedAt: cached.ts, fromCache: true, pages: 0 };
    }
  }

  const page1 = await cgFetch(MARKETS_PATH(1), settings);
  let tokens = Array.isArray(page1) ? page1 : [];
  let pages = 1;

  // Page 2 is best-effort: on rate limits we keep page 1 rather than failing.
  try {
    const page2 = await cgFetch(MARKETS_PATH(2), settings);
    if (Array.isArray(page2) && page2.length > 0) {
      const seen = new Set(tokens.map((t) => t.id));
      tokens = tokens.concat(page2.filter((t) => !seen.has(t.id)));
      pages = 2;
    }
  } catch {
    // Keep page 1 only.
  }

  writeCache(MARKETS_CACHE_KEY, tokens);
  return { tokens, fetchedAt: Date.now(), fromCache: false, pages };
}

function loadMintCache() {
  try {
    return JSON.parse(localStorage.getItem(MINT_CACHE_KEY) || '{}');
  } catch {
    return {};
  }
}

/**
 * Resolve the Solana mint address for a CoinGecko coin id (cached forever;
 * mints do not change). Returns null when the coin has no Solana platform.
 */
export async function fetchMint(coinId, settings) {
  const cache = loadMintCache();
  if (Object.prototype.hasOwnProperty.call(cache, coinId)) return cache[coinId];

  const data = await cgFetch(
    `/coins/${encodeURIComponent(coinId)}?localization=false&tickers=false&market_data=false&community_data=false&developer_data=false`,
    settings,
  );
  const mint = data?.platforms?.solana || null;
  cache[coinId] = mint;
  try {
    localStorage.setItem(MINT_CACHE_KEY, JSON.stringify(cache));
  } catch {
    // ignore storage errors
  }
  return mint;
}

/**
 * Build a Solana mint -> CoinGecko coin id map from /coins/list
 * (platforms included), keeping only Solana entries. Cached 24h.
 * Used to match wallet holdings to screener tokens.
 */
export async function fetchMintMap(settings) {
  const cached = readCache(MINT_MAP_CACHE_KEY, MINT_MAP_TTL_MS);
  if (cached && cached.data && typeof cached.data === 'object') return cached.data;

  const list = await cgFetch('/coins/list?include_platform=true', settings);
  const map = {};
  if (Array.isArray(list)) {
    for (const coin of list) {
      const mint = coin?.platforms?.solana;
      if (mint && coin.id) map[mint] = coin.id;
    }
  }
  writeCache(MINT_MAP_CACHE_KEY, map);
  return map;
}

export function coinGeckoUrl(coinId) {
  return `https://www.coingecko.com/en/coins/${encodeURIComponent(coinId)}`;
}
