// LongTail Radar — app wiring: data modes, screener, detail, wallet.
// Data modes: 'live' (CoinGecko API) and 'sample' (fictional preview data,
// always banner-labelled). Sample numbers are never shown as live data.

import { computeRisk } from './risk.js?v=8';
import {
  loadSettings,
  saveSettings,
  clearSettings,
  fetchMarkets,
  fetchMint,
  fetchMintMap,
  coinGeckoUrl,
  CoinGeckoError,
} from './coingecko.js?v=8';
import {
  connectPhantom,
  fetchWallet,
  fetchJupiterPrices,
  solscanTokenUrl,
  solscanAccountUrl,
  SolanaError,
  WRAPPED_SOL_MINT,
} from './solana.js?v=8';
import { SAMPLE_TOKENS } from './sample-data.js?v=8';

const $ = (id) => document.getElementById(id);

const state = {
  mode: 'loading', // 'live' | 'sample' | 'nokey'
  settings: loadSettings(),
  tokens: [], // enriched: raw markets entry + .risk
  sort: { key: 'rank', dir: 1 },
  selectedId: null,
  band: 'all',
  fetchedAt: null,
  fromCache: false,
  pages: 0,
  mintMap: null,
  wallet: null,
};

/* ---------------- formatting ---------------- */

const usdCompact = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  notation: 'compact',
  maximumFractionDigits: 2,
});

function fmtUSD(v) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return '—';
  return usdCompact.format(v);
}

function fmtPrice(v) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return '—';
  if (v >= 1000) return `$${v.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
  if (v >= 1) return `$${v.toFixed(2)}`;
  if (v >= 0.01) return `$${v.toFixed(4)}`;
  if (v > 0) return `$${v.toPrecision(3)}`;
  return '$0';
}

function fmtPct(v) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return '—';
  const sign = v > 0 ? '+' : '';
  return `${sign}${v.toFixed(1)}%`;
}

function pctClass(v) {
  if (typeof v !== 'number' || !Number.isFinite(v) || v === 0) return 'flat';
  return v > 0 ? 'pos' : 'neg';
}

function fmtAmount(v) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return '—';
  if (v >= 1000) return v.toLocaleString('en-US', { maximumFractionDigits: 2 });
  if (v >= 1) return v.toFixed(3);
  return v.toPrecision(3);
}

function shortAddress(addr) {
  return addr.length > 12 ? `${addr.slice(0, 4)}…${addr.slice(-4)}` : addr;
}

/* ---------------- sparkline ---------------- */

function drawSparkline(canvas, prices, positive, { lineWidth = 1.6, fill = true } = {}) {
  const ctx = canvas.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth || canvas.width;
  const h = canvas.clientHeight || canvas.height;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, w, h);

  const pts = (prices || []).filter((p) => typeof p === 'number' && Number.isFinite(p));
  if (pts.length < 2) {
    ctx.fillStyle = '#8a93a3';
    ctx.font = '11px Fira Sans, sans-serif';
    ctx.fillText('no chart data', 6, h / 2 + 4);
    return;
  }
  const min = Math.min(...pts);
  const max = Math.max(...pts);
  const span = max - min || 1;
  const pad = 3;
  const x = (i) => pad + (i / (pts.length - 1)) * (w - pad * 2);
  const y = (p) => h - pad - ((p - min) / span) * (h - pad * 2);
  const color = positive ? '#1d7a4c' : '#b8322a';

  if (fill) {
    ctx.beginPath();
    pts.forEach((p, i) => (i === 0 ? ctx.moveTo(x(i), y(p)) : ctx.lineTo(x(i), y(p))));
    ctx.lineTo(x(pts.length - 1), h);
    ctx.lineTo(x(0), h);
    ctx.closePath();
    const grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, positive ? 'rgba(29,122,76,.16)' : 'rgba(184,50,42,.14)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = grad;
    ctx.fill();
  }
  ctx.beginPath();
  pts.forEach((p, i) => (i === 0 ? ctx.moveTo(x(i), y(p)) : ctx.lineTo(x(i), y(p))));
  ctx.strokeStyle = color;
  ctx.lineWidth = lineWidth;
  ctx.lineJoin = 'round';
  ctx.stroke();
  return { min, max };
}

/* ---------------- data loading ---------------- */

function enrich(rawTokens) {
  return rawTokens.map((t) => ({ ...t, risk: computeRisk(t) }));
}

function setModeBadge() {
  const badge = $('modeBadge');
  badge.className = 'mode-badge';
  if (state.mode === 'live') {
    badge.classList.add('mode-live');
    badge.textContent = 'Live';
  } else if (state.mode === 'sample') {
    badge.classList.add('mode-sample');
    badge.textContent = 'Sample data';
  } else {
    badge.classList.add('mode-loading');
    badge.textContent = state.mode === 'loading' ? 'Loading…' : 'Not connected';
  }
  $('sampleBanner').hidden = state.mode !== 'sample';
}

function showKeyPanel(message) {
  state.mode = 'nokey';
  setModeBadge();
  $('appMain').hidden = true;
  $('keyPanel').hidden = false;
  const err = $('keyError');
  if (message) {
    err.textContent = message;
    err.hidden = false;
  } else {
    err.hidden = true;
  }
}

function showApp() {
  $('keyPanel').hidden = true;
  $('appMain').hidden = false;
  setModeBadge();
  renderAll();
}

async function loadLive({ force = false } = {}) {
  state.mode = 'loading';
  setModeBadge();
  try {
    const { tokens, fetchedAt, fromCache, pages } = await fetchMarkets(state.settings, { force });
    if (!tokens.length) throw new CoinGeckoError('HTTP', 'CoinGecko returned no Solana-ecosystem tokens.');
    state.tokens = enrich(tokens);
    state.fetchedAt = fetchedAt;
    state.fromCache = fromCache;
    state.pages = pages;
    state.mode = 'live';
    state.selectedId = state.tokens[0]?.id ?? null;
    showApp();
  } catch (err) {
    const msg =
      err instanceof CoinGeckoError
        ? err.message
        : 'Something went wrong loading CoinGecko data. Add a key below or preview with sample data.';
    showKeyPanel(msg);
  }
}

function loadSample() {
  state.tokens = enrich(SAMPLE_TOKENS);
  state.fetchedAt = null;
  state.fromCache = false;
  state.pages = 0;
  state.mode = 'sample';
  // Pre-select an interesting mid-table token so the detail panel is populated.
  state.selectedId = state.tokens.find((t) => t.id === 'sample-skte')?.id ?? state.tokens[0]?.id ?? null;
  showApp();
}

/* ---------------- KPIs ---------------- */

function renderKpis() {
  const tokens = state.tokens;
  $('kpiTokens').textContent = String(tokens.length);

  const scores = tokens.map((t) => t.risk.score).sort((a, b) => a - b);
  const median = scores.length
    ? scores.length % 2
      ? scores[(scores.length - 1) / 2]
      : (scores[scores.length / 2 - 1] + scores[scores.length / 2]) / 2
    : null;
  $('kpiMedian').textContent = median === null ? '—' : median.toFixed(1);

  const risky = tokens.filter((t) => t.risk.band === 'High' || t.risk.band === 'Extreme').length;
  $('kpiHighShare').textContent = tokens.length ? `${((risky / tokens.length) * 100).toFixed(0)}%` : '—';

  const totalVol = tokens.reduce((sum, t) => sum + (typeof t.total_volume === 'number' ? t.total_volume : 0), 0);
  $('kpiVolume').textContent = fmtUSD(totalVol);

  if (state.mode === 'sample') {
    $('kpiFreshness').textContent = 'Fictional tokens';
  } else if (state.fetchedAt) {
    const time = new Date(state.fetchedAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
    $('kpiFreshness').textContent = state.fromCache ? `Updated ${time} · cached` : `Updated ${time}`;
    $('kpiFreshness').title = `CoinGecko · ${state.pages} page${state.pages === 1 ? '' : 's'} fetched`;
  } else {
    $('kpiFreshness').textContent = '';
  }

  renderBandFilter();
}

/* ---------------- risk distribution / band filter ---------------- */

const BAND_NAMES = ['Lower', 'Moderate', 'High', 'Extreme'];

function renderBandFilter() {
  const total = state.tokens.length;
  const counts = Object.fromEntries(BAND_NAMES.map((b) => [b, 0]));
  for (const t of state.tokens) counts[t.risk.band] = (counts[t.risk.band] || 0) + 1;

  const bar = $('distBar');
  bar.replaceChildren();
  for (const band of BAND_NAMES) {
    if (!counts[band]) continue;
    const seg = el('div', `dist-seg seg-${band}`);
    seg.style.flex = `${counts[band]} 1 0`;
    seg.classList.toggle('is-on', state.band === band);
    bar.append(seg);
  }
  bar.parentElement.classList.toggle('has-filter', state.band !== 'all');

  const group = $('bandFilter');
  group.replaceChildren();
  const makeBtn = (value, label, count) => {
    const btn = el('button', 'band-btn');
    btn.type = 'button';
    btn.dataset.band = value;
    btn.setAttribute('aria-pressed', String(state.band === value));
    if (value !== 'all') btn.append(el('span', `dot seg-${value}`));
    btn.append(el('span', '', label), el('span', 'count', String(count)));
    if (value !== 'all' && total) btn.append(el('span', 'pct', `${Math.round((count / total) * 100)}%`));
    btn.addEventListener('click', () => setBand(state.band === value ? 'all' : value));
    return btn;
  };
  group.append(makeBtn('all', 'All', total));
  for (const band of BAND_NAMES) group.append(makeBtn(band, band, counts[band]));
}

function setBand(band) {
  state.band = band;
  renderBandFilter();
  renderTable();
}

function resetFilters() {
  $('searchInput').value = '';
  $('minVolumeFilter').value = '0';
  $('mcapFilter').value = 'all';
  setBand('all');
}

function bandColor(band) {
  return `var(--band-${band.toLowerCase()})`;
}

function riskCell(risk, { inTable = true } = {}) {
  const cell = el('span', 'risk-cell');
  cell.style.setProperty('--band-c', bandColor(risk.band));
  cell.append(el('span', 'risk-num', risk.score.toFixed(0)));
  const meter = el('span', 'risk-meter');
  meter.setAttribute('aria-hidden', 'true');
  const fill = el('span');
  fill.style.width = `${Math.max(3, Math.min(100, risk.score))}%`;
  fill.style.background = bandColor(risk.band);
  meter.append(fill);
  cell.append(meter, el('span', `band-label band-${risk.band}${inTable ? ' in-table' : ''}`, risk.band));
  return cell;
}

/* ---------------- screener table ---------------- */

function currentFilters() {
  return {
    search: $('searchInput').value.trim().toLowerCase(),
    band: state.band,
    minVolume: Number($('minVolumeFilter').value) || 0,
    mcap: $('mcapFilter').value,
  };
}

function passesFilters(t, f) {
  if (f.search) {
    const hay = `${t.name || ''} ${t.symbol || ''}`.toLowerCase();
    if (!hay.includes(f.search)) return false;
  }
  if (f.band !== 'all' && t.risk.band !== f.band) return false;
  if (f.minVolume > 0 && !(typeof t.total_volume === 'number' && t.total_volume >= f.minVolume)) return false;
  if (f.mcap !== 'all') {
    const m = t.market_cap;
    if (typeof m !== 'number') return false;
    if (f.mcap === 'micro' && !(m < 1e7)) return false;
    if (f.mcap === 'small' && !(m >= 1e7 && m < 1e8)) return false;
    if (f.mcap === 'mid' && !(m >= 1e8 && m < 1e9)) return false;
    if (f.mcap === 'large' && !(m >= 1e9)) return false;
  }
  return true;
}

const SORT_GETTERS = {
  rank: (t) => t.market_cap_rank,
  name: (t) => (t.name || '').toLowerCase(),
  price: (t) => t.current_price,
  ch1h: (t) => t.price_change_percentage_1h_in_currency,
  ch24h: (t) => t.price_change_percentage_24h_in_currency,
  ch7d: (t) => t.price_change_percentage_7d_in_currency,
  volume: (t) => t.total_volume,
  mcap: (t) => t.market_cap,
  risk: (t) => t.risk.score,
};

function sortedTokens(list) {
  const get = SORT_GETTERS[state.sort.key] || SORT_GETTERS.rank;
  const dir = state.sort.dir;
  return [...list].sort((a, b) => {
    const va = get(a);
    const vb = get(b);
    const aMissing = va === null || va === undefined || (typeof va === 'number' && !Number.isFinite(va));
    const bMissing = vb === null || vb === undefined || (typeof vb === 'number' && !Number.isFinite(vb));
    if (aMissing && bMissing) return 0;
    if (aMissing) return 1; // missing always last
    if (bMissing) return -1;
    if (typeof va === 'string') return va.localeCompare(vb) * dir;
    return (va - vb) * dir;
  });
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function initials(t) {
  const s = (t.symbol || t.name || '?').trim().toUpperCase();
  return s.slice(0, 2) || '?';
}

function tokenIcon(t) {
  const span = el('span', 'token-fallback', initials(t));
  span.setAttribute('aria-hidden', 'true');
  if (!t.image) return span;
  const img = document.createElement('img');
  img.alt = '';
  img.loading = 'lazy';
  img.addEventListener('error', () => img.replaceWith(span));
  img.src = t.image;
  return img;
}

function pctCell(v) {
  const td = el('td', `num ${pctClass(v)}`, fmtPct(v));
  return td;
}

function renderTable() {
  const filters = currentFilters();
  const visible = sortedTokens(state.tokens.filter((t) => passesFilters(t, filters)));
  const tbody = $('tokenRows');
  tbody.replaceChildren();
  const sparkHeader = document.querySelector('#tokenTable th.col-spark');
  const sparkVisible = sparkHeader && getComputedStyle(sparkHeader).display !== 'none';

  for (const t of visible) {
    const tr = el('tr');
    tr.dataset.id = t.id;
    if (t.id === state.selectedId) tr.classList.add('selected');
    tr.tabIndex = 0;
    tr.setAttribute('aria-label', `${t.name}, risk ${t.risk.score} ${t.risk.band}`);

    tr.append(el('td', 'num col-rank', t.market_cap_rank ? String(t.market_cap_rank) : '—'));

    const tokenCell = el('td', 'col-token');
    const wrap = el('div', 'token-cell');
    wrap.append(tokenIcon(t));
    const nameWrap = el('div');
    const nameLine = el('div', 'name-line');
    nameLine.append(el('span', 'token-name', t.name || t.id));
    if (t.risk.dataQuality === 'partial') {
      const tag = el('span', 'partial-tag', 'partial');
      tag.title = `Missing inputs: ${t.risk.missing.join(', ')}`;
      nameLine.append(tag);
    }
    nameWrap.append(nameLine, el('div', 'token-symbol', (t.symbol || '').toUpperCase()));
    wrap.append(nameWrap);
    tokenCell.append(wrap);
    tr.append(tokenCell);

    const riskTd = el('td', 'col-risk');
    riskTd.append(riskCell(t.risk));
    tr.append(riskTd);

    tr.append(el('td', 'num col-price', fmtPrice(t.current_price)));
    const c24 = pctCell(t.price_change_percentage_24h_in_currency);
    c24.classList.add('col-24h');
    tr.append(c24);
    const c7 = pctCell(t.price_change_percentage_7d_in_currency);
    c7.classList.add('col-7d');
    tr.append(c7);
    const c1 = pctCell(t.price_change_percentage_1h_in_currency);
    c1.classList.add('col-1h');
    tr.append(c1);
    tr.append(el('td', 'num col-vol', fmtUSD(t.total_volume)));
    tr.append(el('td', 'num col-mcap', fmtUSD(t.market_cap)));

    const sparkTd = el('td', 'col-spark');
    const canvas = document.createElement('canvas');
    canvas.className = 'spark';
    canvas.width = 96;
    canvas.height = 28;
    canvas.style.width = '96px';
    canvas.style.height = '28px';
    sparkTd.append(canvas);
    tr.append(sparkTd);

    tr.addEventListener('click', () => selectToken(t.id));
    tr.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        selectToken(t.id);
      }
    });
    tbody.append(tr);

    if (sparkVisible) {
      requestAnimationFrame(() => {
        drawSparkline(canvas, t.sparkline_in_7d?.price, (t.price_change_percentage_7d_in_currency ?? 0) >= 0);
      });
    }
  }

  $('emptyState').hidden = visible.length > 0;
  $('resultCount').textContent =
    visible.length === state.tokens.length
      ? `${state.tokens.length} tokens`
      : `${visible.length} of ${state.tokens.length} tokens`;
  const filtered =
    filters.search || filters.band !== 'all' || filters.minVolume > 0 || filters.mcap !== 'all';
  $('resetFilters').hidden = !filtered;

  // Header sort indicators
  document.querySelectorAll('#tokenTable thead th[data-sort]').forEach((th) => {
    th.classList.remove('sorted', 'sorted-asc');
    if (th.dataset.sort === state.sort.key) {
      th.classList.add(state.sort.dir === 1 ? 'sorted-asc' : 'sorted');
    }
  });
}

/* ---------------- detail panel ---------------- */

const FACTOR_LABELS = {
  athDrawdown: 'ATH drawdown',
  volatility7d: '7d volatility',
  liquidity: 'Liquidity (vol / mcap)',
  marketCapTier: 'Market-cap tier',
  shock24h: '24h shock',
};

function factorValueText(name, factor) {
  if (factor.value === null) return 'no data → neutral';
  if (name === 'athDrawdown') return `${factor.value.toFixed(1)}% below ATH`;
  if (name === 'volatility7d') return `${factor.value.toFixed(1)}% move`;
  if (name === 'shock24h') return `${factor.value.toFixed(1)}% move`;
  if (name === 'liquidity') return `ratio ${factor.value.toFixed(3)}`;
  if (name === 'marketCapTier') return fmtUSD(factor.value);
  return '';
}

function statRow(dt, dd, ddClass) {
  const row = el('div');
  row.append(el('dt', '', dt), el('dd', ddClass || '', dd));
  return row;
}

async function selectToken(id) {
  state.selectedId = id;
  renderTable();
  renderDetail();
  // On narrow screens the detail panel is a slide-over sheet.
  document.body.classList.add('detail-open');
}

/* ---------------- view switching (app shell) ---------------- */

const VIEWS = ['screener', 'wallet', 'formula'];

function showView(name) {
  if (!VIEWS.includes(name)) name = 'screener';
  for (const view of VIEWS) {
    $('view-' + view).classList.toggle('is-active', view === name);
  }
  document.querySelectorAll('.nav-item[data-view]').forEach((btn) => {
    const active = btn.dataset.view === name;
    btn.classList.toggle('is-active', active);
    if (active) btn.setAttribute('aria-current', 'page');
    else btn.removeAttribute('aria-current');
  });
  if (location.hash !== '#' + name) {
    history.replaceState(null, '', '#' + name);
  }
  if (name === 'screener' && state.selectedId) renderDetail();
}

function renderDetail() {
  const t = state.tokens.find((x) => x.id === state.selectedId);
  $('detailEmpty').hidden = Boolean(t);
  $('detailContent').hidden = !t;
  if (!t) return;

  const img = $('detailImg');
  const fallback = $('detailImgFallback');
  fallback.textContent = initials(t);
  fallback.hidden = false;
  img.hidden = true;
  if (t.image) {
    img.onload = () => { img.hidden = false; fallback.hidden = true; };
    img.onerror = () => { img.hidden = true; fallback.hidden = false; };
    img.src = t.image;
  } else {
    img.hidden = true;
  }
  $('detailName').textContent = t.name || t.id;
  $('detailSymbol').textContent = (t.symbol || '').toUpperCase();
  $('detailRank').textContent = t.market_cap_rank ? `#${t.market_cap_rank}` : '—';
  $('detailRiskScore').textContent = t.risk.score.toFixed(1);
  const bandLabel = $('detailRiskBand');
  bandLabel.className = `band-label band-${t.risk.band}`;
  bandLabel.textContent = `${t.risk.band} risk`;
  const pin = $('detailPin');
  pin.style.left = `${Math.max(0, Math.min(100, t.risk.score))}%`;
  pin.style.borderColor = bandColor(t.risk.band);

  const chartResult = drawSparkline(
    $('detailChart'),
    t.sparkline_in_7d?.price,
    (t.price_change_percentage_7d_in_currency ?? 0) >= 0,
    { lineWidth: 2 },
  );
  $('chartMin').textContent = chartResult ? `L ${fmtPrice(chartResult.min)}` : '';
  $('chartMax').textContent = chartResult ? `H ${fmtPrice(chartResult.max)}` : '';

  const stats = $('detailStats');
  stats.replaceChildren();
  stats.append(
    statRow('Price', fmtPrice(t.current_price)),
    statRow('24h change', fmtPct(t.price_change_percentage_24h_in_currency), pctClass(t.price_change_percentage_24h_in_currency)),
    statRow('7d change', fmtPct(t.price_change_percentage_7d_in_currency), pctClass(t.price_change_percentage_7d_in_currency)),
    statRow('1h change', fmtPct(t.price_change_percentage_1h_in_currency), pctClass(t.price_change_percentage_1h_in_currency)),
    statRow('Volume 24h', fmtUSD(t.total_volume)),
    statRow('Market cap', fmtUSD(t.market_cap)),
    statRow('ATH drawdown', typeof t.ath_change_percentage === 'number' ? `${t.ath_change_percentage.toFixed(1)}%` : '—'),
    statRow(
      'Vol / mcap',
      typeof t.total_volume === 'number' && typeof t.market_cap === 'number' && t.market_cap > 0
        ? (t.total_volume / t.market_cap).toFixed(3)
        : '—',
    ),
  );

  const bars = $('factorBars');
  bars.replaceChildren();
  for (const [name, factor] of Object.entries(t.risk.factors)) {
    const row = el('div', 'factor-row');
    const head = el('div', 'factor-head');
    const label = el('span');
    label.append(el('span', 'factor-name', FACTOR_LABELS[name]), el('span', 'factor-val', ` · ${factorValueText(name, factor)}`));
    const pts = el('span', 'factor-pts', String(factor.points));
    pts.append(el('span', 'of', ` / ${factor.max}`));
    head.append(label, pts);
    const bar = el('div', 'factor-bar');
    const fill = el('div', 'factor-fill');
    const pct = factor.max ? (factor.points / factor.max) * 100 : 0;
    fill.style.width = `${pct}%`;
    fill.classList.add(pct < 34 ? 'low' : pct < 67 ? 'mid' : 'high');
    bar.append(fill);
    row.append(head, bar);
    bars.append(row);
  }

  const note = $('detailDataNote');
  if (t.risk.dataQuality === 'partial') {
    note.hidden = false;
    note.textContent = `Partial data: missing ${t.risk.missing.join(', ')}. Missing factors use a neutral midpoint — treat this score with extra caution.`;
  } else {
    note.hidden = true;
  }

  const cgLink = $('detailCgLink');
  cgLink.href = state.mode === 'sample' ? 'https://www.coingecko.com/en/api' : coinGeckoUrl(t.id);
  cgLink.textContent = state.mode === 'sample' ? 'CoinGecko API' : 'View on CoinGecko';

  const solscan = $('detailSolscanLink');
  const mintNote = $('detailMintNote');
  solscan.hidden = true;
  if (state.mode === 'sample') {
    mintNote.textContent = 'Solscan link disabled in sample mode (fictional mint).';
  } else {
    mintNote.textContent = 'Resolving Solana mint…';
    fetchMint(t.id, state.settings)
      .then((mint) => {
        if (state.selectedId !== t.id) return; // selection changed meanwhile
        if (mint) {
          solscan.href = solscanTokenUrl(mint);
          solscan.hidden = false;
          mintNote.textContent = `Mint ${shortAddress(mint)}`;
          mintNote.title = mint;
        } else {
          mintNote.textContent = 'No Solana mint listed on CoinGecko for this coin.';
        }
      })
      .catch(() => {
        if (state.selectedId === t.id) mintNote.textContent = 'Mint lookup failed (API limit?). Try again shortly.';
      });
  }
}

/* ---------------- wallet ---------------- */

function showWalletError(message) {
  const err = $('walletError');
  err.textContent = message;
  err.hidden = false;
}

async function priceByMint() {
  const map = new Map(); // mint -> token
  if (state.mode === 'sample') {
    for (const t of state.tokens) if (t._sampleMint) map.set(t._sampleMint, t);
    return map;
  }
  if (!state.mintMap) {
    state.mintMap = await fetchMintMap(state.settings).catch(() => ({}));
  }
  const byId = new Map(state.tokens.map((t) => [t.id, t]));
  for (const [mint, coinId] of Object.entries(state.mintMap)) {
    const token = byId.get(coinId);
    if (token) map.set(mint, token);
  }
  const sol = byId.get('solana');
  if (sol) map.set(WRAPPED_SOL_MINT, sol);
  return map;
}

async function renderWallet(wallet) {
  state.wallet = wallet;
  $('walletError').hidden = true;
  $('walletResult').hidden = false;
  $('walletEmpty').hidden = true;

  const addrLink = $('walletAddress');
  addrLink.textContent = shortAddress(wallet.address);
  addrLink.title = wallet.address;
  addrLink.href = solscanAccountUrl(wallet.address);
  $('walletSol').textContent = `${fmtAmount(wallet.solBalance)} SOL`;

  const mintPrices = await priceByMint();
  const solToken =
    state.tokens.find((t) => t.id === 'solana') || (state.mode === 'sample' ? state.tokens[0] : null);

  const rows = [];
  let matchedValue = 0;
  const bandValue = { Lower: 0, Moderate: 0, High: 0, Extreme: 0 };

  if (solToken && wallet.solBalance > 0) {
    const value = wallet.solBalance * (solToken.current_price || 0);
    matchedValue += value;
    bandValue[solToken.risk.band] += value;
    rows.push({ label: state.mode === 'sample' ? 'SOL (sample-priced)' : 'SOL', amount: wallet.solBalance, value, token: solToken });
  }

  const unmatched = [];
  for (const h of wallet.holdings) {
    const token = mintPrices.get(h.mint);
    if (token && typeof token.current_price === 'number') {
      const value = h.amount * token.current_price;
      matchedValue += value;
      bandValue[token.risk.band] += value;
      rows.push({ label: `${token.name} (${(token.symbol || '').toUpperCase()})`, amount: h.amount, value, token });
    } else {
      unmatched.push(h);
    }
  }
  rows.sort((a, b) => b.value - a.value);

  $('walletMatchedValue').textContent = fmtUSD(matchedValue);
  const riskyValue = bandValue.High + bandValue.Extreme;
  $('walletExposure').textContent =
    matchedValue > 0 ? `${((riskyValue / matchedValue) * 100).toFixed(0)}% (${fmtUSD(riskyValue)})` : '—';

  const bar = $('exposureBar');
  bar.replaceChildren();
  const legend = $('exposureLegend');
  legend.replaceChildren();
  for (const band of ['Lower', 'Moderate', 'High', 'Extreme']) {
    if (matchedValue <= 0 || bandValue[band] <= 0) continue;
    const seg = el('div', `exposure-seg seg-${band}`);
    seg.style.width = `${(bandValue[band] / matchedValue) * 100}%`;
    bar.append(seg);
    const item = el('span');
    const dot = el('span', `dot seg-${band}`);
    item.append(dot, document.createTextNode(`${band} · ${((bandValue[band] / matchedValue) * 100).toFixed(0)}% · ${fmtUSD(bandValue[band])}`));
    legend.append(item);
  }
  if (matchedValue <= 0) {
    legend.append(el('span', '', 'No holdings could be priced from the current token list.'));
  }

  const tbody = $('holdingsRows');
  tbody.replaceChildren();
  for (const r of rows.slice(0, 30)) {
    const tr = el('tr');
    tr.append(el('td', '', r.label));
    tr.append(el('td', 'num', fmtAmount(r.amount)));
    tr.append(el('td', 'num', fmtUSD(r.value)));
    const riskTd = el('td');
    riskTd.append(riskCell(r.token.risk, { inTable: false }));
    tr.append(riskTd);
    tbody.append(tr);
  }
  // Value off-screener holdings via Jupiter so long-tail bags are visible,
  // but keep them unrated: no CoinGecko risk score, excluded from exposure %.
  let jupiterPrices = new Map();
  if (unmatched.length && state.mode !== 'sample') {
    jupiterPrices = await fetchJupiterPrices(unmatched.map((h) => h.mint)).catch(() => new Map());
  }
  const unmatchedValued = unmatched
    .map((h) => ({ ...h, value: jupiterPrices.has(h.mint) ? h.amount * jupiterPrices.get(h.mint) : null }))
    .sort((a, b) => (b.value ?? -1) - (a.value ?? -1));
  for (const h of unmatchedValued.slice(0, 10)) {
    const tr = el('tr');
    const labelCell = el('td');
    const link = el('a', 'mono', shortAddress(h.mint));
    link.href = solscanTokenUrl(h.mint);
    link.target = '_blank';
    link.rel = 'noopener';
    labelCell.append(link, document.createTextNode(h.value !== null ? ' (unrated)' : ' (unpriced)'));
    tr.append(labelCell);
    tr.append(el('td', 'num', fmtAmount(h.amount)));
    tr.append(el('td', 'num', h.value !== null ? fmtUSD(h.value) : '—'));
    tr.append(el('td', 'flat', 'Unrated'));
    tbody.append(tr);
  }

  const notes = [];
  if (wallet.holdingsError) {
    notes.push(`Token holdings could not be loaded (${wallet.holdingsError}) — showing SOL balance only. Retry in a moment; public RPCs throttle this call.`);
  }
  if (unmatched.length) {
    const valued = unmatchedValued.filter((h) => h.value !== null);
    const valuedTotal = valued.reduce((sum, h) => sum + h.value, 0);
    notes.push(
      `${unmatched.length} holding(s) are outside the tracked CoinGecko list and excluded from exposure %` +
        (valued.length ? `; ${valued.length} of them valued via Jupiter at ${fmtUSD(valuedTotal)} total (unrated).` : '.'),
    );
  }
  if (state.mode === 'sample') {
    notes.push('Sample mode: balances are real (live Solana RPC) but prices and risk bands are fictional — exposure values are illustrative only.');
  }
  notes.push('Exposure uses current CoinGecko prices and the same risk score as the screener. Not financial advice.');
  $('walletNote').textContent = notes.join(' ');
}

async function checkAddress(address) {
  const submitBtn = $('addressForm').querySelector('button[type="submit"]');
  const phantomBtn = $('phantomBtn');
  const originalLabel = submitBtn.textContent;
  submitBtn.disabled = true;
  phantomBtn.disabled = true;
  submitBtn.textContent = 'Checking…';
  $('walletError').hidden = true;
  try {
    const mintPrices = await priceByMint().catch(() => new Map());
    const wallet = await fetchWallet(address, [...mintPrices.keys()]);
    await renderWallet(wallet);
  } catch (err) {
    showWalletError(err instanceof SolanaError ? err.message : 'Wallet lookup failed. Try again in a moment.');
  } finally {
    submitBtn.disabled = false;
    phantomBtn.disabled = false;
    submitBtn.textContent = originalLabel;
  }
}

/* ---------------- settings ---------------- */

function syncSettingsForm() {
  const form = $('settingsForm');
  form.querySelectorAll('input[name="settingsKeyType"]').forEach((r) => {
    r.checked = r.value === state.settings.keyType;
  });
  $('settingsKeyInput').value = state.settings.apiKey || '';
  $('settingsStatus').textContent = state.settings.apiKey
    ? `A ${state.settings.keyType === 'pro' ? 'Analyst/Pro' : 'Demo'} key is saved in this browser.`
    : 'No key saved yet.';
}

function openSettings() {
  syncSettingsForm();
  $('settingsModal').hidden = false;
  $('settingsKeyInput').focus();
}

function closeSettings() {
  $('settingsModal').hidden = true;
  $('settingsBtn').focus();
}

/* ---------------- wiring ---------------- */

function renderAll() {
  renderKpis();
  renderTable();
  renderDetail();
}

function bindEvents() {
  document.querySelectorAll('.nav-item[data-view]').forEach((btn) => {
    btn.addEventListener('click', () => showView(btn.dataset.view));
  });
  $('detailClose').addEventListener('click', () => document.body.classList.remove('detail-open'));
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (!$('settingsModal').hidden) closeSettings();
    else document.body.classList.remove('detail-open');
  });
  document.addEventListener('click', (e) => {
    if (!document.body.classList.contains('detail-open')) return;
    if (window.matchMedia('(min-width: 1141px)').matches) return;
    if (!e.target.isConnected || $('detailPanel').contains(e.target) || e.target.closest('#tokenRows')) return;
    document.body.classList.remove('detail-open');
  });
  $('resetFilters').addEventListener('click', resetFilters);
  $('emptyReset').addEventListener('click', resetFilters);
  $('sampleAddKeyBtn').addEventListener('click', openSettings);
  showView(location.hash.replace('#', '') || 'screener');

  ['searchInput', 'minVolumeFilter', 'mcapFilter'].forEach((id) => {
    $(id).addEventListener('input', renderTable);
    $(id).addEventListener('change', renderTable);
  });

  document.querySelectorAll('#tokenTable thead th[data-sort]').forEach((th) => {
    th.querySelector('button').addEventListener('click', () => {
      const key = th.dataset.sort;
      if (state.sort.key === key) state.sort.dir *= -1;
      else state.sort = { key, dir: key === 'name' ? 1 : -1 };
      if (key === 'rank' && state.sort.dir === -1) state.sort.dir = 1;
      renderTable();
    });
  });

  $('refreshBtn').addEventListener('click', () => {
    if (state.mode === 'sample') renderAll();
    else loadLive({ force: true });
  });

  $('settingsBtn').addEventListener('click', openSettings);
  $('closeSettingsBtn').addEventListener('click', closeSettings);
  $('settingsModal').addEventListener('click', (e) => {
    if (e.target === $('settingsModal')) closeSettings();
  });

  $('settingsForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const keyType = $('settingsForm').querySelector('input[name="settingsKeyType"]:checked').value;
    const apiKey = $('settingsKeyInput').value.trim();
    state.settings = { keyType, apiKey };
    saveSettings(state.settings);
    state.mintMap = null;
    closeSettings();
    loadLive({ force: true });
  });

  $('clearKeyBtn').addEventListener('click', () => {
    state.settings = { keyType: 'demo', apiKey: '' };
    clearSettings();
    syncSettingsForm();
    $('settingsStatus').textContent = 'Key removed from this browser.';
  });

  $('keyForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const keyType = $('keyForm').querySelector('input[name="keyType"]:checked').value;
    const apiKey = $('keyInput').value.trim();
    if (!apiKey) {
      const err = $('keyError');
      err.textContent = 'Paste a key first — or use “Preview with sample data”.';
      err.hidden = false;
      return;
    }
    state.settings = { keyType, apiKey };
    saveSettings(state.settings);
    loadLive({ force: true });
  });

  $('sampleBtn').addEventListener('click', loadSample);

  $('phantomBtn').addEventListener('click', async () => {
    try {
      const address = await connectPhantom();
      $('addressInput').value = address;
      await checkAddress(address);
    } catch (err) {
      showWalletError(err instanceof SolanaError ? err.message : 'Wallet connection failed.');
    }
  });

  $('addressForm').addEventListener('submit', (e) => {
    e.preventDefault();
    checkAddress($('addressInput').value);
  });

  let resizeTimer;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (state.mode !== 'live' && state.mode !== 'sample') return;
      if (state.selectedId) renderDetail();
      renderTable();
    }, 150);
  });
}

/* ---------------- boot ---------------- */

bindEvents();
if (new URLSearchParams(location.search).has('sample')) {
  loadSample();
} else {
  loadLive();
}
