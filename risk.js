// LongTail Radar — transparent token risk score (pure module, no DOM, no network).
//
// Score range: 0 (lowest observed risk) .. 100 (highest observed risk).
// The score is a weighted sum of five factors, each computed only from
// CoinGecko /coins/markets fields:
//
//   Factor             Max pts  Input field(s)                          Mapping
//   -----------------  -------  --------------------------------------  -------------------------------------------
//   ATH drawdown          25    ath_change_percentage                   |dd|% of ATH lost, capped at 100%
//   7d volatility         25    price_change_percentage_7d_in_currency  |move| capped at 100%
//   Liquidity             20    total_volume / market_cap               log scale: ratio >= 0.20 -> 0, <= 0.005 -> 20
//   Market-cap tier       15    market_cap                              >=$1B:0  >=$100M:4  >=$10M:8  >=$1M:12  else:15
//   24h shock             15    price_change_percentage_24h_in_currency |move| capped at 50%
//
// Missing-data policy (explicit, never silent): when a factor's input is
// missing or not a finite number, that factor contributes 50% of its max
// points (a neutral midpoint) and is reported in `missing`, with
// `dataQuality: 'partial'`. Market cap of 0/null is treated as missing for
// the tier factor (15 pts, the smallest tier) and makes the liquidity ratio
// undefined (neutral 10 pts). Total volume of 0 with a valid market cap is
// real data: ratio 0 -> full 20 liquidity points.
//
// Bands:  score < 25  Lower | 25 <= score < 50  Moderate |
//         50 <= score < 75  High | score >= 75  Extreme
//
// This score describes historical market behaviour only. It is NOT a
// prediction and NOT financial advice.

export const BANDS = [
  { name: 'Lower', min: 0, max: 25 },
  { name: 'Moderate', min: 25, max: 50 },
  { name: 'High', min: 50, max: 75 },
  { name: 'Extreme', min: 75, max: 100 },
];

export const FACTOR_MAX = {
  athDrawdown: 25,
  volatility7d: 25,
  liquidity: 20,
  marketCapTier: 15,
  shock24h: 15,
};

const LIQ_RATIO_FLOOR = 0.005; // at or below -> full liquidity risk points
const LIQ_RATIO_CEIL = 0.2; // at or above -> zero liquidity risk points

function isFiniteNumber(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v));
}

export function bandForScore(score) {
  const s = clamp(isFiniteNumber(score) ? score : 0, 0, 100);
  if (s < 25) return 'Lower';
  if (s < 50) return 'Moderate';
  if (s < 75) return 'High';
  return 'Extreme';
}

function athDrawdownPoints(token, missing) {
  const v = token?.ath_change_percentage;
  if (!isFiniteNumber(v)) {
    missing.push('athDrawdown');
    return { points: FACTOR_MAX.athDrawdown / 2, value: null };
  }
  const dd = clamp(Math.abs(v), 0, 100);
  return { points: (dd / 100) * FACTOR_MAX.athDrawdown, value: dd };
}

function volatility7dPoints(token, missing) {
  const v = token?.price_change_percentage_7d_in_currency;
  if (!isFiniteNumber(v)) {
    missing.push('volatility7d');
    return { points: FACTOR_MAX.volatility7d / 2, value: null };
  }
  const move = clamp(Math.abs(v), 0, 100);
  return { points: (move / 100) * FACTOR_MAX.volatility7d, value: move };
}

function liquidityPoints(token, missing) {
  const vol = token?.total_volume;
  const mcap = token?.market_cap;
  if (!isFiniteNumber(vol) || !isFiniteNumber(mcap) || mcap <= 0) {
    missing.push('liquidity');
    return { points: FACTOR_MAX.liquidity / 2, value: null };
  }
  const ratio = vol / mcap;
  if (ratio <= LIQ_RATIO_FLOOR) {
    return { points: FACTOR_MAX.liquidity, value: ratio };
  }
  if (ratio >= LIQ_RATIO_CEIL) {
    return { points: 0, value: ratio };
  }
  const t =
    (Math.log10(ratio) - Math.log10(LIQ_RATIO_FLOOR)) /
    (Math.log10(LIQ_RATIO_CEIL) - Math.log10(LIQ_RATIO_FLOOR));
  return { points: (1 - clamp(t, 0, 1)) * FACTOR_MAX.liquidity, value: ratio };
}

function marketCapTierPoints(token, missing) {
  const mcap = token?.market_cap;
  if (!isFiniteNumber(mcap) || mcap <= 0) {
    missing.push('marketCapTier');
    return { points: FACTOR_MAX.marketCapTier, value: null };
  }
  let points;
  if (mcap >= 1e9) points = 0;
  else if (mcap >= 1e8) points = 4;
  else if (mcap >= 1e7) points = 8;
  else if (mcap >= 1e6) points = 12;
  else points = 15;
  return { points, value: mcap };
}

function shock24hPoints(token, missing) {
  const v = token?.price_change_percentage_24h_in_currency;
  if (!isFiniteNumber(v)) {
    missing.push('shock24h');
    return { points: FACTOR_MAX.shock24h / 2, value: null };
  }
  const move = clamp(Math.abs(v), 0, 50);
  return { points: (move / 50) * FACTOR_MAX.shock24h, value: move };
}

/**
 * Compute the risk score for one CoinGecko /coins/markets entry.
 * @returns {{score:number, band:string, factors:Object, dataQuality:string, missing:string[]}}
 */
export function computeRisk(token) {
  const missing = [];
  const ath = athDrawdownPoints(token, missing);
  const vol7 = volatility7dPoints(token, missing);
  const liq = liquidityPoints(token, missing);
  const tier = marketCapTierPoints(token, missing);
  const shock = shock24hPoints(token, missing);

  const raw = ath.points + vol7.points + liq.points + tier.points + shock.points;
  const score = Math.round(clamp(raw, 0, 100) * 10) / 10;

  return {
    score,
    band: bandForScore(score),
    factors: {
      athDrawdown: { points: round1(ath.points), max: FACTOR_MAX.athDrawdown, value: ath.value },
      volatility7d: { points: round1(vol7.points), max: FACTOR_MAX.volatility7d, value: vol7.value },
      liquidity: { points: round1(liq.points), max: FACTOR_MAX.liquidity, value: liq.value },
      marketCapTier: { points: round1(tier.points), max: FACTOR_MAX.marketCapTier, value: tier.value },
      shock24h: { points: round1(shock.points), max: FACTOR_MAX.shock24h, value: shock.value },
    },
    dataQuality: missing.length === 0 ? 'complete' : 'partial',
    missing,
  };
}

function round1(v) {
  return Math.round(v * 10) / 10;
}
