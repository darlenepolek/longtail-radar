// Solana read-only integration for LongTail Radar.
//
// Safety contract: this module NEVER requests a signature, NEVER builds or
// sends a transaction, and NEVER asks for a seed phrase or private key.
// Wallet connection uses Phantom's connect() only to read the public key.
// All chain reads go through the public mainnet RPC:
//   - getBalance
//   - getTokenAccountsByOwner (jsonParsed, SPL Token + Token-2022 programs)

export const SOLANA_RPC_URL = 'https://api.mainnet-beta.solana.com';
// Public RPCs rate-limit aggressively; fall back to a second public endpoint
// when the primary returns 403/429/5xx or blocks a method.
const RPC_ENDPOINTS = [SOLANA_RPC_URL, 'https://solana-rpc.publicnode.com'];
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

async function fetchTokenAccountsForProgram(address, programId) {
  const result = await rpc('getTokenAccountsByOwner', [
    address,
    { programId },
    { encoding: 'jsonParsed' },
  ]);
  const accounts = result?.value ?? [];
  const holdings = [];
  for (const acc of accounts) {
    const info = acc?.account?.data?.parsed?.info;
    if (!info) continue;
    const amount = info.tokenAmount?.uiAmount;
    if (typeof amount !== 'number' || amount <= 0) continue;
    holdings.push({ mint: info.mint, amount, decimals: info.tokenAmount?.decimals ?? null });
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
export async function fetchWallet(address) {
  const clean = (address || '').trim();
  if (!isValidSolanaAddress(clean)) {
    throw new SolanaError('INVALID_ADDRESS', 'That does not look like a Solana public address (base58, 32–44 characters).');
  }
  // Sequential calls: public RPCs throttle bursts, and a wallet check is
  // not latency-critical.
  const solBalance = await fetchSolBalance(clean);
  let holdingsError = null;
  const spl = await fetchTokenAccountsForProgram(clean, TOKEN_PROGRAM).catch((err) => {
    holdingsError = err instanceof SolanaError ? err.message : 'Token holdings lookup failed.';
    return [];
  });
  const spl2022 = await fetchTokenAccountsForProgram(clean, TOKEN_2022_PROGRAM).catch(() => []);
  // Merge duplicate mints across programs.
  const byMint = new Map();
  for (const h of [...spl, ...spl2022]) {
    const prev = byMint.get(h.mint);
    byMint.set(h.mint, prev ? { ...prev, amount: prev.amount + h.amount } : h);
  }
  return { address: clean, solBalance, holdings: [...byMint.values()], holdingsError };
}

export function solscanTokenUrl(mint) {
  return `https://solscan.io/token/${encodeURIComponent(mint)}`;
}

export function solscanAccountUrl(address) {
  return `https://solscan.io/account/${encodeURIComponent(address)}`;
}
