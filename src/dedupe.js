import { makeExternalIndexItem, matchExternalItems } from './realt.js';

export function dismissedPairKey(sourceA, sourceIdA, sourceB, sourceIdB) {
  const a = { s: String(sourceA || ''), i: Number(sourceIdA) };
  const b = { s: String(sourceB || ''), i: Number(sourceIdB) };
  if (!a.s || !b.s || !Number.isFinite(a.i) || !Number.isFinite(b.i)) return null;
  const swap = a.s > b.s || (a.s === b.s && a.i > b.i);
  const left = swap ? b : a;
  const right = swap ? a : b;
  return `${left.s}:${left.i}|${right.s}:${right.i}`;
}

export function createDismissalChecker(rows) {
  const set = new Set((rows || []).map((r) => dismissedPairKey(r.source_a, r.source_id_a, r.source_b, r.source_id_b)).filter(Boolean));
  return (sa, ia, sb, ib) => {
    const key = dismissedPairKey(sa, ia, sb, ib);
    return key ? set.has(key) : false;
  };
}

/**
 * Ищет кластеры дублей между внешними площадками.
 * @returns {Array<{ canonicalId: number, mergeIds: number[] }>} группы для mergePrimary(mergeId -> canonicalId)
 */
export function planExternalConsolidation({ primaryRows, linkRows, isDismissedPair }) {
  const clusterItems = [];
  for (const r of primaryRows || []) {
    const item = makeExternalIndexItem(r, r.ad_id);
    if (item) clusterItems.push(item);
  }
  for (const r of linkRows || []) {
    const item = makeExternalIndexItem(r, r.listing_id);
    if (item) clusterItems.push(item);
  }
  if (clusterItems.length < 2) return [];

  const parent = clusterItems.map((_, i) => i);
  const findRoot = (i) => {
    let x = i;
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  const unionRoots = (a, b) => {
    const ra = findRoot(a);
    const rb = findRoot(b);
    if (ra !== rb) parent[rb] = ra;
  };

  const edges = new Map(); // `idA|idB` → лучшее совпадение между группами
  for (let i = 0; i < clusterItems.length; i++) {
    for (let j = i + 1; j < clusterItems.length; j++) {
      const a = clusterItems[i];
      const b = clusterItems[j];
      if (a.listingId == null || b.listingId == null) continue;
      if (Number(a.listingId) === Number(b.listingId)) continue;
      const sa = a.k?.source || '';
      const sb = b.k?.source || '';
      if (!sa || !sb || sa === sb) continue;
      if (isDismissedPair?.(sa, a.k?.source_id, sb, b.k?.source_id)) continue;
      const m = matchExternalItems(a, b);
      if (!m) continue;
      unionRoots(i, j);
      const key = [Number(a.listingId), Number(b.listingId)].sort((x, y) => x - y).join('|');
      const prev = edges.get(key);
      if (!prev || m.score > prev.score) edges.set(key, m);
    }
  }

  const clusters = new Map();
  for (let i = 0; i < clusterItems.length; i++) {
    const root = findRoot(i);
    if (!clusters.has(root)) clusters.set(root, []);
    clusters.get(root).push(clusterItems[i]);
  }

  const plans = [];
  for (const items of clusters.values()) {
    const groupIds = [...new Set(items.map((it) => Number(it.listingId)).filter((x) => Number.isFinite(x) && x > 0))];
    if (groupIds.length < 2) continue;
    // canonical выбирается снаружи по реальным строкам listings (нужны source/first_seen)
    plans.push({ groupIds, edges });
  }
  return plans;
}

export function pickCanonicalListing(rows) {
  const candidates = (rows || []).filter(Boolean);
  if (!candidates.length) return null;
  candidates.sort((x, y) => {
    const xk = (x.source || 'kufar') === 'kufar' ? 0 : 1;
    const yk = (y.source || 'kufar') === 'kufar' ? 0 : 1;
    if (xk !== yk) return xk - yk;
    const fs = String(x.first_seen || '').localeCompare(String(y.first_seen || ''));
    if (fs !== 0) return fs;
    return Number(x.ad_id) - Number(y.ad_id);
  });
  return candidates[0];
}

export function edgeMatchFor(edges, otherId, groupIds) {
  let match = null;
  for (const [key, m] of edges || []) {
    const [ga, gb] = key.split('|').map(Number);
    const partner = ga === otherId ? gb : gb === otherId ? ga : null;
    if (partner != null && groupIds.includes(partner)) {
      match = m;
      break;
    }
  }
  return match;
}
