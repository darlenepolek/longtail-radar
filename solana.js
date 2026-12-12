// Solana read-only integration for LongTail Radar.
//
// Safety contract: this module NEVER requests a signature, NEVER builds or
// sends a transaction, and NEVER asks for a seed phrase or private key.
// Wallet connection uses Phantom's connect() only to read the public key.
// All chain reads go through public mainnet RPCs:
//   - getBalance
//   - getMultipleAccounts over derived associated token accounts (ATAs)
// Public endpoints block the heavy getTokenAccountsByOwner method with
// HTTP 403 (verified Dec 2026 on mainnet-beta + publicnode, from both a
// datacenter IP and a residential phone), so holdings are read by deriving
// the ATA for each candidate mint from the screener and batch-reading those
// accounts instead — a light method public RPCs still serve.

export const SOLANA_RPC_URL = 'https://solana-rpc.publicnode.com';
// Public RPCs rate-limit aggressively; fall back to a second public endpoint
// when the primary returns 403/429/5xx or blocks a method.
const RPC_ENDPOINTS = [SOLANA_RPC_URL, 'https://api.mainnet-beta.solana.com'];
const ATA_PROGRAM = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
export const WRAPPED_SOL_MINT = 'So11111111111111111111111111111111111111112';

const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const TOKEN_2022_PROGRAM = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';

const BASE58_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export function isValidSolanaAddress(address) {
  return typeof address === 'string' && BASE58_RE.test(address.trim());
}

export class SolanaError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code; // 'INVALID_ADDRESS' | 'RPC' | 'NO_WALLET' | 'REJECTED'
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function rpcOnce(url, method, params) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) {
    const err = new SolanaError('RPC', `Solana RPC returned HTTP ${res.status}.`);
    err.retryable = res.status === 403 || res.status === 429 || res.status >= 500;
    throw err;
  }
  const json = await res.json();
  if (json.error) {
    const err = new SolanaError('RPC', `Solana RPC error: ${json.error.message || 'unknown error'}.`);
    // Some public endpoints block heavy methods; try the next endpoint.
    err.retryable = /blocked|rate|limit/i.test(json.error.message || '');
    throw err;
  }
  return json.result;
}

let preferredEndpoint = 0; // sticky: start from the last endpoint that worked

async function rpc(method, params) {
  let lastErr = null;
  const ordered = RPC_ENDPOINTS.map((_, i) => RPC_ENDPOINTS[(preferredEndpoint + i) % RPC_ENDPOINTS.length]);
  for (const url of ordered) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const result = await rpcOnce(url, method, params);
        preferredEndpoint = RPC_ENDPOINTS.indexOf(url);
        return result;
      } catch (err) {
        lastErr = err;
        if (!err.retryable && err.code === 'RPC') break; // real RPC error: next endpoint won't help
        if (attempt === 0) await sleep(800); // brief backoff for rate limits
      }
    }
  }
  if (lastErr instanceof SolanaError) {
    throw new SolanaError('RPC', `${lastErr.message} Public RPCs are rate-limited — wait a moment and retry.`);
  }
  throw new SolanaError('RPC', `Could not reach the Solana RPC (${lastErr?.message || 'network error'}).`);
}

/** Connect Phantom and return the public key string. Read-only. */
export async function connectPhantom() {
  const provider = window.solana;
  if (!provider || !provider.isPhantom) {
    throw new SolanaError('NO_WALLET', 'Phantom wallet not detected in this browser. Paste a public address instead.');
  }
  try {
    const resp = await provider.connect();
    return resp.publicKey.toString();
  } catch {
    throw new SolanaError('REJECTED', 'Wallet connection was declined. You can paste a public address instead.');
  }
}

export async function fetchSolBalance(address) {
  const result = await rpc('getBalance', [address]);
  const lamports = result?.value ?? 0;
  return lamports / 1e9;
}

/* ---- base58 + ATA derivation (no dependencies) ---- */

const B58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

export function base58Decode(str) {
  let n = 0n;
  for (const c of str) {
    const i = B58_ALPHABET.indexOf(c);
    if (i < 0) throw new SolanaError('INVALID_ADDRESS', `Invalid base58 character: ${c}`);
    n = n * 58n + BigInt(i);
  }
  let hex = n === 0n ? '' : n.toString(16);
  if (hex.length % 2) hex = '0' + hex;
  const bytes = [];
  for (let i = 0; i < hex.length; i += 2) bytes.push(parseInt(hex.slice(i, i + 2), 16));
  let pad = 0;
  while (pad < str.length && str[pad] === '1') pad++;
  return new Uint8Array([...new Array(pad).fill(0), ...bytes]);
}

export function base58Encode(bytes) {
  let n = 0n;
  for (const b of bytes) n = n * 256n + BigInt(b);
  let s = '';
  while (n > 0n) {
    s = B58_ALPHABET[Number(n % 58n)] + s;
    n /= 58n;
  }
  let pad = 0;
  while (pad < bytes.length && bytes[pad] === 0) pad++;
  return '1'.repeat(pad) + s;
}

const ED_P = 2n ** 255n - 19n;
function powmod(base, exp, mod) {
  let result = 1n;
  let b = ((base % mod) + mod) % mod;
  let e = exp;
  while (e > 0n) {
    if (e & 1n) result = (result * b) % mod;
    b = (b * b) % mod;
    e >>= 1n;
  }
  return result;
}
const ED_D = ((-121665n * powmod(121666n, ED_P - 2n, ED_P)) % ED_P + ED_P) % ED_P;

function isOnCurve(bytes) {
  let y = 0n;
  for (let i = 31; i >= 0; i--) y = (y << 8n) | BigInt(bytes[i]);
  y &= (1n << 255n) - 1n; // strip sign bit
  if (y >= ED_P) return false;
  const yy = (y * y) % ED_P;
  const u = (yy - 1n + ED_P) % ED_P;
  const v = (ED_D * yy + 1n) % ED_P;
  const x2 = (u * powmod(v, ED_P - 2n, ED_P)) % ED_P;
  const legendre = powmod(x2, (ED_P - 1n) / 2n, ED_P);
  return legendre === 0n || legendre === 1n;
}

async function deriveAta(ownerBytes, mintBytes, tokenProgramBytes) {
  const ataProgramBytes = base58Decode(ATA_PROGRAM);
  const marker = new TextEncoder().encode('ProgramDerivedAddress');
  for (let bump = 255; bump >= 0; bump--) {
    const buf = new Uint8Array(
      ownerBytes.length + tokenProgramBytes.length + mintBytes.length + 1 + ataProgramBytes.length + marker.length,
    );
    let off = 0;
    for (const part of [ownerBytes, tokenProgramBytes, mintBytes, new Uint8Array([bump]), ataProgramBytes, marker]) {
      buf.set(part, off);
      off += part.length;
    }
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', buf));
    if (!isOnCurve(hash)) return base58Encode(hash);
  }
  throw new SolanaError('RPC', 'Could not derive associated token account.');
}

/**
 * Read holdings for candidate mints by deriving each mint's associated
 * token account (SPL Token + Token-2022) and batch-reading them with
 * getMultipleAccounts (100 accounts per call).
 */
async function fetchHoldingsByAta(address, candidateMints) {
  const ownerBytes = base58Decode(address);
  const programs = [base58Decode(TOKEN_PROGRAM), base58Decode(TOKEN_2022_PROGRAM)];
  const ataToMint = new Map();
  for (const mint of candidateMints) {
    let mintBytes;
    try {
      mintBytes = base58Decode(mint);
    } catch {
      continue;
    }
    if (mintBytes.length !== 32) continue;
    for (const programBytes of programs) {
      const ata = await deriveAta(ownerBytes, mintBytes, programBytes);
      ataToMint.set(ata, mint);
    }
  }
  const atas = [...ataToMint.keys()];
  const holdings = [];
  // Publicnode caps getMultipleAccounts at 10 accounts per call (403 above).
  for (let i = 0; i < atas.length; i += 10) {
    const batch = atas.slice(i, i + 10);
    const result = await rpc('getMultipleAccounts', [batch, { encoding: 'jsonParsed' }]);
    const accounts = result?.value ?? [];
    accounts.forEach((acc, j) => {
      const info = acc?.data?.parsed?.info;
      if (!info) return;
      const amount = info.tokenAmount?.uiAmount;
      if (typeof amount !== 'number' || amount <= 0) return;
      holdings.push({
        mint: info.mint || ataToMint.get(batch[j]),
        amount,
        decimals: info.tokenAmount?.decimals ?? null,
      });
    });
    if (i + 10 < atas.length) await sleep(150); // stay friendly to public RPCs
  }
  return holdings;
}

/**
 * Primary holdings route: Jupiter Ultra holdings API (keyless, CORS-open).
 * One call returns every token account for the wallet; public RPCs block
 * the equivalent getTokenAccountsByOwner method, so this is the reliable
 * path, with the ATA scan above as fallback.
 */
async function fetchHoldingsJupiter(address) {
  const res = await fetch(`https://lite-api.jup.ag/ultra/v1/holdings/${encodeURIComponent(address)}`, {
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new SolanaError('RPC', `Holdings lookup returned HTTP ${res.status}.`);
  const data = await res.json();
  const holdings = [];
  for (const [mint, accounts] of Object.entries(data?.tokens ?? {})) {
    let amount = 0;
    let decimals = null;
    for (const acc of accounts ?? []) {
      if (acc.excludeFromNetWorth) continue;
      if (typeof acc.uiAmount === 'number') amount += acc.uiAmount;
      if (decimals === null && typeof acc.decimals === 'number') decimals = acc.decimals;
    }
    if (amount > 0) holdings.push({ mint, amount, decimals });
  }
  return holdings;
}

/**
 * Fetch SOL balance + all non-zero SPL holdings (Token + Token-2022).
 * Returns { address, solBalance, holdings, holdingsError }.
 * Token-account reads are best-effort: public RPCs sometimes throttle or
 * block that method, in which case the SOL balance still returns and
 * `holdingsError` explains the gap instead of failing the whole lookup.
 */
export async function fetchWallet(address, candidateMints = []) {
  const clean = (address || '').trim();
  if (!isValidSolanaAddress(clean)) {
    throw new SolanaError('INVALID_ADDRESS', 'That does not look like a Solana public address (base58, 32–44 characters).');
  }
  // Sequential calls: public RPCs throttle bursts, and a wallet check is
  // not latency-critical.
  const solBalance = await fetchSolBalance(clean);
  let holdingsError = null;
  let holdings = await fetchHoldingsJupiter(clean).catch(async (jupErr) => {
    if (!candidateMints.length) {
      holdingsError = jupErr instanceof SolanaError ? jupErr.message : 'Token holdings lookup failed.';
      return [];
    }
    // Fallback: ATA scan, capped so public-RPC batch limits stay sane.
    return fetchHoldingsByAta(clean, candidateMints.slice(0, 60)).catch((err) => {
      holdingsError = err instanceof SolanaError ? err.message : 'Token holdings lookup failed.';
      return [];
    });
  });
  // Merge duplicate mints across programs.
  const byMint = new Map();
  for (const h of holdings) {
    const prev = byMint.get(h.mint);
    byMint.set(h.mint, prev ? { ...prev, amount: prev.amount + h.amount } : h);
  }
  return { address: clean, solBalance, holdings: [...byMint.values()], holdingsError };
}

/** USD prices for mints outside the CoinGecko screener, via Jupiter. */
export async function fetchJupiterPrices(mints) {
  const prices = new Map();
  const unique = [...new Set(mints)].slice(0, 100);
  if (!unique.length) return prices;
  const res = await fetch(`https://lite-api.jup.ag/price/v3?ids=${unique.join(',')}`, {
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) return prices;
  const data = await res.json();
  for (const [mint, info] of Object.entries(data ?? {})) {
    if (typeof info?.usdPrice === 'number') prices.set(mint, info.usdPrice);
  }
  return prices;
}

export function solscanTokenUrl(mint) {
  return `https://solscan.io/token/${encodeURIComponent(mint)}`;
}

export function solscanAccountUrl(address) {
  return `https://solscan.io/account/${encodeURIComponent(address)}`;
}
