// SAMPLE DATA — fictional tokens with synthetic numbers.
// This module exists only so the UI can be reviewed without a CoinGecko API
// key. Nothing here is real market data: token names, prices, volumes and
// mint addresses are invented, and the app shows a persistent
// "SAMPLE DATA — not live" banner whenever this dataset is on screen.
// The shape mirrors CoinGecko /coins/markets entries so the same rendering
// and risk-scoring code paths run in both modes.

function seededSeries(seed, start, drift, volatility, points = 168) {
  // Deterministic LCG so the sample chart looks identical on every load.
  let s = seed >>> 0;
  const rand = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
  const out = [];
  let price = start;
  for (let i = 0; i < points; i++) {
    price = Math.max(price * (1 + drift + (rand() - 0.5) * volatility), start * 0.02);
    out.push(Math.round(price * 1e6) / 1e6);
  }
  return out;
}

function sampleToken(i, name, symbol, price, mcap, volume, ch1h, ch24h, ch7d, athChange, seed, drift, vol) {
  return {
    id: `sample-${symbol.toLowerCase()}`,
    symbol,
    name: `${name} (sample)`,
    image: '',
    current_price: price,
    market_cap: mcap,
    market_cap_rank: i + 1,
    total_volume: volume,
    price_change_percentage_1h_in_currency: ch1h,
    price_change_percentage_24h_in_currency: ch24h,
    price_change_percentage_7d_in_currency: ch7d,
    ath_change_percentage: athChange,
    sparkline_in_7d: { price: seededSeries(seed, price * (1 - ch7d / 200), drift, vol) },
    // Clearly fake mint (not a real Solana address) for UI-link testing only.
    _sampleMint: `SAMPLEmint${symbol}1111111111111111111111111111`.slice(0, 44),
  };
}

export const SAMPLE_TOKENS = [
  sampleToken(0, 'Sample Anchor', 'SANC', 182.4, 92_000_000_000, 3_100_000_000, 0.4, 1.8, 4.2, -12.5, 101, 0.0004, 0.012),
  sampleToken(1, 'Sample Harbor', 'SHBR', 24.61, 6_400_000_000, 310_000_000, -0.3, -2.1, 6.8, -28.4, 202, 0.0006, 0.02),
  sampleToken(2, 'Sample Beacon', 'SBCN', 8.92, 2_150_000_000, 96_000_000, 0.9, 3.4, -5.1, -41.2, 303, -0.0004, 0.03),
  sampleToken(3, 'Sample Delta', 'SDLT', 3.47, 940_000_000, 38_000_000, -1.2, -4.6, -11.3, -55.8, 404, -0.001, 0.035),
  sampleToken(4, 'Sample Ember', 'SEMB', 1.284, 512_000_000, 21_500_000, 2.1, 6.9, 14.6, -38.9, 505, 0.0012, 0.045),
  sampleToken(5, 'Sample Fjord', 'SFJD', 0.842, 287_000_000, 6_200_000, -0.6, -1.4, -3.2, -47.6, 606, -0.0003, 0.025),
  sampleToken(6, 'Sample Grove', 'SGRV', 0.517, 164_000_000, 9_800_000, 1.5, -6.2, 9.4, -62.3, 707, 0.0008, 0.05),
  sampleToken(7, 'Sample Helix', 'SHLX', 0.293, 98_000_000, 1_150_000, -2.4, -9.8, -21.5, -78.1, 808, -0.002, 0.06),
  sampleToken(8, 'Sample Iris', 'SIRS', 0.164, 61_000_000, 2_900_000, 3.2, 11.4, 26.7, -44.7, 909, 0.0022, 0.07),
  sampleToken(9, 'Sample Juniper', 'SJNP', 0.098, 34_000_000, 410_000, -1.8, -3.9, -8.6, -83.4, 111, -0.0012, 0.05),
  sampleToken(10, 'Sample Kite', 'SKTE', 0.0612, 19_500_000, 1_720_000, 4.6, 18.2, 41.3, -57.9, 212, 0.003, 0.09),
  sampleToken(11, 'Sample Lumen', 'SLMN', 0.0385, 11_200_000, 96_000, -3.1, -12.7, -29.4, -91.2, 313, -0.003, 0.08),
  sampleToken(12, 'Sample Mist', 'SMST', 0.0214, 6_800_000, 640_000, 2.8, 8.5, -14.9, -69.5, 414, -0.0015, 0.1),
  sampleToken(13, 'Sample Nadir', 'SNDR', 0.0127, 3_900_000, 18_500, -5.2, -32.4, -47.8, -96.3, 515, -0.004, 0.11),
  sampleToken(14, 'Sample Onyx', 'SONX', 0.00731, 2_100_000, 210_000, 6.4, 24.9, 63.5, -72.8, 616, 0.004, 0.13),
  sampleToken(15, 'Sample Pico', 'SPCO', 0.00318, 940_000, 3_400, -4.4, -16.3, -52.6, -98.1, 717, -0.0035, 0.12),
  sampleToken(16, 'Sample Quill', 'SQLL', 0.00152, 460_000, 52_000, 8.9, 31.7, 88.4, -81.6, 818, 0.005, 0.16),
  sampleToken(17, 'Sample Reef', 'SREF', 0.000864, 210_000, 690, -7.3, -28.4, -59.6, -99.2, 919, -0.005, 0.14),
  // One deliberately incomplete record: missing fields must surface as
  // "partial data" in the UI, never as silent zeros.
  {
    id: 'sample-sgap',
    symbol: 'SGAP',
    name: 'Sample Gap (sample)',
    image: '',
    current_price: 0.045,
    market_cap: null,
    market_cap_rank: 19,
    total_volume: null,
    price_change_percentage_1h_in_currency: null,
    price_change_percentage_24h_in_currency: -5.5,
    price_change_percentage_7d_in_currency: null,
    ath_change_percentage: null,
    sparkline_in_7d: { price: seededSeries(4242, 0.05, -0.001, 0.06) },
    _sampleMint: 'SAMPLEmintSGAP1111111111111111111111111111'.slice(0, 44),
  },
];
