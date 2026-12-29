import { PROFILE } from './config.js';

export function quantile(values, q) {
  if (!values || !values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const pos = (sorted.length - 1) * q;
  const base = Math.floor(pos);
  const rest = pos - base;
  const next = sorted[base + 1] !== undefined ? sorted[base + 1] : sorted[base];
  return sorted[base] + rest * (next - sorted[base]);
}

export function median(values) {
  return quantile(values, 0.5);
}

export function mean(values) {
  if (!values || !values.length) return null;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

export const round = (v, digits = 0) => {
  if (v === null || v === undefined || !Number.isFinite(v)) return null;
  const f = 10 ** digits;
  return Math.round(v * f) / f;
};

export function buildSnapshot(listings, ts, scope, houseType, profile = PROFILE) {
  const pricesUsd = [];
  const pricesByn = [];
  // Для домов — $/м² (size_m2), для участков — $/сотка (plot_sotki); колонки БД те же
  const perUnit = [];
  const isPlot = profile.metricField === 'plot_sotki';
  for (const l of listings) {
    if (l.price_usd > 0) pricesUsd.push(l.price_usd);
    if (l.price_byn > 0) pricesByn.push(l.price_byn);
    if (!(l.price_usd > 0)) continue;
    if (isPlot) {
      if (l.plot_sotki >= 0.5 && l.plot_sotki <= 1000) perUnit.push(l.price_usd / l.plot_sotki);
    } else if (l.size_m2 >= 5 && l.size_m2 <= 2000) {
      perUnit.push(l.price_usd / l.size_m2);
    }
  }
  return {
    ts,
    scope,
    house_type: houseType,
    active_count: listings.length,
    median_usd: round(median(pricesUsd)),
    avg_usd: round(mean(pricesUsd)),
    p25_usd: round(quantile(pricesUsd, 0.25)),
    p75_usd: round(quantile(pricesUsd, 0.75)),
    median_usd_m2: round(median(perUnit), 1),
    avg_usd_m2: round(mean(perUnit), 1),
    median_byn: round(median(pricesByn)),
  };
}
