import { realtAdId } from './realt.js';
import { irrAdId } from './irr.js';
import { domovitaAdId } from './domovita.js';
import { gohomeAdId } from './gohome.js';
import { realtyAdId } from './realty.js';

export const SOURCE_DEFS = [
  { key: 'kufar', label: 'Kufar', external: false },
  { key: 'realt', label: 'Realt.by', external: true, adId: realtAdId },
  { key: 'irr', label: 'IRR.BY', external: true, adId: irrAdId },
  { key: 'domovita', label: 'Domovita.by', external: true, adId: domovitaAdId },
  { key: 'gohome', label: 'GoHome.by', external: true, adId: gohomeAdId },
  { key: 'realty', label: 'Realty.by', external: true, adId: realtyAdId },
];

export const SOURCES = SOURCE_DEFS.map((s) => s.key);
export const EXTERNAL_SOURCES = SOURCE_DEFS.filter((s) => s.external).map((s) => s.key);
export const SOURCE_LABEL = Object.fromEntries(SOURCE_DEFS.map((s) => [s.key, s.label]));

export function sourceLabel(source) {
  return SOURCE_LABEL[source] || source || 'Kufar';
}

export function isExternalSource(source) {
  return source && source !== 'kufar';
}

export function adIdForSource(source, sourceId) {
  const id = Number(sourceId);
  if (!Number.isFinite(id) || id <= 0) return null;
  const def = SOURCE_DEFS.find((s) => s.key === source);
  if (!def || !def.adId) return null;
  return def.adId(id);
}

export function normalizeDismissPair(aSource, aId, bSource, bId) {
  const a = { source: String(aSource || ''), id: Number(aId) };
  const b = { source: String(bSource || ''), id: Number(bId) };
  if (!a.source || !b.source || !Number.isFinite(a.id) || !Number.isFinite(b.id)) return null;
  const swap = a.source > b.source || (a.source === b.source && a.id > b.id);
  return swap ? { a: b, b: a } : { a, b };
}
