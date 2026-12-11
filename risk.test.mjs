// Unit tests for risk.js — run with: node --test risk.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeRisk, bandForScore, FACTOR_MAX } from './risk.js';

const calm = {
  ath_change_percentage: -2,
  price_change_percentage_7d_in_currency: 3,
  price_change_percentage_24h_in_currency: 1,
  total_volume: 500_000_000,
  market_cap: 2_000_000_000,
};

test('band boundaries are exact', () => {
  assert.equal(bandForScore(0), 'Lower');
  assert.equal(bandForScore(24.9), 'Lower');
  assert.equal(bandForScore(25), 'Moderate');
  assert.equal(bandForScore(49.9), 'Moderate');
  assert.equal(bandForScore(50), 'High');
  assert.equal(bandForScore(74.9), 'High');
  assert.equal(bandForScore(75), 'Extreme');
  assert.equal(bandForScore(100), 'Extreme');
});

test('bandForScore clamps out-of-range input', () => {
  assert.equal(bandForScore(-10), 'Lower');
  assert.equal(bandForScore(250), 'Extreme');
  assert.equal(bandForScore(NaN), 'Lower');
});

test('calm large-cap token scores Lower with complete data', () => {
  const r = computeRisk(calm);
  assert.equal(r.dataQuality, 'complete');
  assert.deepEqual(r.missing, []);
  assert.equal(r.band, 'Lower');
  // ATH 2% -> 0.5, 7d 3% -> 0.75, liq ratio 0.25 -> 0, tier $2B -> 0, 24h 1% -> 0.3
  assert.equal(r.score, 1.6);
});

test('max-risk token scores 100 Extreme', () => {
  const r = computeRisk({
    ath_change_percentage: -99.9,
    price_change_percentage_7d_in_currency: -180,
    price_change_percentage_24h_in_currency: -60,
    total_volume: 100,
    market_cap: 500_000,
  });
  assert.equal(r.band, 'Extreme');
  assert.ok(r.score >= 99, `expected >=99, got ${r.score}`);
});

test('score is always within 0..100', () => {
  const r = computeRisk({
    ath_change_percentage: -100,
    price_change_percentage_7d_in_currency: 10_000,
    price_change_percentage_24h_in_currency: 10_000,
    total_volume: 0,
    market_cap: 1,
  });
  assert.ok(r.score >= 0 && r.score <= 100);
  assert.equal(r.score, 100);
});

test('missing fields contribute neutral midpoints and are reported', () => {
  const r = computeRisk({});
  assert.equal(r.dataQuality, 'partial');
  assert.deepEqual(
    [...r.missing].sort(),
    ['athDrawdown', 'liquidity', 'marketCapTier', 'shock24h', 'volatility7d'],
  );
  // neutral: 12.5 + 12.5 + 10 + 15 (smallest tier) + 7.5 = 57.5
  assert.equal(r.score, 57.5);
  assert.equal(r.band, 'High');
  assert.equal(r.factors.athDrawdown.value, null);
});

test('null token is handled like an empty token', () => {
  const r = computeRisk(null);
  assert.equal(r.score, 57.5);
  assert.equal(r.dataQuality, 'partial');
});

test('zero market cap: tier is max risk, liquidity is neutral', () => {
  const r = computeRisk({ ...calm, market_cap: 0 });
  assert.equal(r.factors.marketCapTier.points, FACTOR_MAX.marketCapTier);
  assert.equal(r.factors.liquidity.points, FACTOR_MAX.liquidity / 2);
  assert.ok(r.missing.includes('marketCapTier'));
  assert.ok(r.missing.includes('liquidity'));
});

test('zero volume with valid market cap is full liquidity risk (real data)', () => {
  const r = computeRisk({ ...calm, total_volume: 0 });
  assert.equal(r.factors.liquidity.points, FACTOR_MAX.liquidity);
  assert.equal(r.factors.liquidity.value, 0);
  assert.ok(!r.missing.includes('liquidity'));
});

test('liquidity: ratio >= 0.20 scores 0, ratio <= 0.005 scores max', () => {
  const liquid = computeRisk({ ...calm, total_volume: 200, market_cap: 1000 });
  assert.equal(liquid.factors.liquidity.points, 0);
  const dry = computeRisk({ ...calm, total_volume: 5, market_cap: 1000 });
  assert.equal(dry.factors.liquidity.points, FACTOR_MAX.liquidity);
});

test('liquidity points decrease monotonically as ratio rises', () => {
  const pts = [0.006, 0.01, 0.03, 0.1, 0.19].map(
    (ratio) => computeRisk({ ...calm, total_volume: ratio * 1e9, market_cap: 1e9 }).factors.liquidity.points,
  );
  for (let i = 1; i < pts.length; i++) {
    assert.ok(pts[i] < pts[i - 1], `expected decreasing points, got ${pts}`);
  }
});

test('market-cap tiers hit every boundary', () => {
  const tier = (mcap) => computeRisk({ ...calm, market_cap: mcap }).factors.marketCapTier.points;
  assert.equal(tier(1e9), 0);
  assert.equal(tier(1e9 - 1), 4);
  assert.equal(tier(1e8), 4);
  assert.equal(tier(1e8 - 1), 8);
  assert.equal(tier(1e7), 8);
  assert.equal(tier(1e7 - 1), 12);
  assert.equal(tier(1e6), 12);
  assert.equal(tier(1e6 - 1), 15);
});

test('ATH drawdown uses absolute value and caps at 100%', () => {
  const a = computeRisk({ ...calm, ath_change_percentage: -50 });
  assert.equal(a.factors.athDrawdown.points, 12.5);
  const b = computeRisk({ ...calm, ath_change_percentage: -140 });
  assert.equal(b.factors.athDrawdown.points, FACTOR_MAX.athDrawdown);
});

test('24h shock caps at 50% move', () => {
  const a = computeRisk({ ...calm, price_change_percentage_24h_in_currency: 25 });
  assert.equal(a.factors.shock24h.points, 7.5);
  const b = computeRisk({ ...calm, price_change_percentage_24h_in_currency: -90 });
  assert.equal(b.factors.shock24h.points, FACTOR_MAX.shock24h);
});

test('7d volatility caps at 100% move', () => {
  const a = computeRisk({ ...calm, price_change_percentage_7d_in_currency: -40 });
  assert.equal(a.factors.volatility7d.points, 10);
  const b = computeRisk({ ...calm, price_change_percentage_7d_in_currency: 300 });
  assert.equal(b.factors.volatility7d.points, FACTOR_MAX.volatility7d);
});

test('non-numeric field values are treated as missing', () => {
  const r = computeRisk({ ...calm, ath_change_percentage: 'deep', total_volume: undefined });
  assert.ok(r.missing.includes('athDrawdown'));
  assert.ok(r.missing.includes('liquidity'));
  assert.equal(r.factors.athDrawdown.points, FACTOR_MAX.athDrawdown / 2);
});

test('factor points never exceed their max', () => {
  const r = computeRisk({
    ath_change_percentage: -100,
    price_change_percentage_7d_in_currency: -500,
    price_change_percentage_24h_in_currency: 500,
    total_volume: 1,
    market_cap: 10,
  });
  for (const [name, f] of Object.entries(r.factors)) {
    assert.ok(f.points <= f.max, `${name} points ${f.points} > max ${f.max}`);
    assert.ok(f.points >= 0, `${name} points negative`);
  }
});
