import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import {
  PORT, HOST, PUBLIC_DIR, DB_PATH, DATA_DIR, ROOT, REGIONS, REGION_NAME, HOUSE_TYPES, HOUSE_TYPE_NAME,
  MIN_INTERVAL_MIN, MAX_INTERVAL_MIN, normalizeSettings, PROFILE, publicProfile,
} from './config.js';
import { plotRangeOf, otherProfile } from './profiles.js';
import { REGION_AREAS, AREA_BY_ID, AREA_NAME, areaLabel, geographyLabel } from './locations.js';
import {
  getDb, tx, getSettings, saveSettings, getLastScan, toggleFavorite, setMeta, getMeta, closeDb,
} from './db.js';
import { startScan, isScanning, scanProgress, maybeStartScheduledScan } from './scanner.js';
import { hasLocalFilters, matchesLocalFilters, matchesSettingsFilters, describeFilters } from './filters.js';
import { notifyTelegram, sendTelegram, getTelegramStatus, escHtml } from './notify.js';
import { runBackup, getBackupStatus, maybeRunDailyBackup, isBackupRunning } from './cloud.js';
import { SOURCES, EXTERNAL_SOURCES, sourceLabel, adIdForSource, normalizeDismissPair } from './sources.js';
import { priceDifference } from './realt.js';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendCsv(res, filename, csv) {
  const body = '\uFEFF' + csv;
  res.writeHead(200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="${filename}"`,
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function csvEscape(v) {
  if (v == null) return '';
  const s = String(v);
  if (/[;"\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 1_000_000) {
        reject(new HttpError(413, 'Слишком большой запрос'));
        req.destroy();
        return;
      }
      data += chunk;
    });
    req.on('end', () => {
      if (!data.trim()) return resolve({});
      try { resolve(JSON.parse(data)); } catch { reject(new HttpError(400, 'Некорректный JSON')); }
    });
    req.on('error', reject);
  });
}

const DAY_MS = 24 * 60 * 60 * 1000;
const parseListTime = (iso) => { const t = Date.parse(iso || ''); return Number.isFinite(t) ? t : null; };
const daysSince = (iso, now = Date.now()) => { const t = parseListTime(iso); return t == null ? null : Math.max(0, Math.floor((now - t) / DAY_MS)); };

function inGeography(listing, settings) {
  if (settings.areas && settings.areas.length) {
    const byArea = new Set((settings.areas || []).map(Number));
    return byArea.has(Number(listing.area_code));
  }
  const regions = settings.regions || [];
  if (!regions.length) return true;
  return regions.map(Number).includes(Number(listing.region_code));
}

function activeLinkOf(l) { return (Array.isArray(l.linked_sources) ? l.linked_sources : []).filter((s) => s.is_active); }

function decorateListing(row) {
  const l = { ...row };
  const now = Date.now();
  const startUsd = l.initial_price_usd ?? l.price_usd;
  const changeUsd = (l.price_usd != null && startUsd != null) ? l.price_usd - startUsd : null;
  const cur = String(l.currency || '').toUpperCase();
  const curKey = cur === 'USD' ? 'usd' : cur === 'EUR' ? 'eur' : 'byn';
  const startNative = l.initial_price_native ?? l.price_native;
  const nowNative = l.price_native ?? null;
  const changeNative = (nowNative != null && startNative != null) ? nowNative - startNative : null;
  const changePct = changeNative != null && startNative > 0 ? Math.round((changeNative / startNative) * 1000) / 10 : null;
  const per = PROFILE.metricField === 'plot_sotki' ? l.plot_sotki : l.size_m2;
  const perUnit = (l.price_usd > 0 && per > 0) ? Math.round(l.price_usd / per) : null;
  const out = {
    ...l,
    source: l.source || 'kufar',
    source_id: l.source_id ?? l.ad_id,
    is_favorite: !!l.is_favorite,
    change_usd: changeUsd,
    change_native: changeNative,
    change_currency: curKey,
    change_pct: changePct,
    price_per_m2_usd: perUnit,
    price_per_sotka_usd: (l.price_usd > 0 && l.plot_sotki > 0) ? Math.round(l.price_usd / l.plot_sotki) : null,
    is_new: now - Date.parse(l.first_seen) < DAY_MS,
    days_on_market: daysSince(l.list_time, now),
    tracked_days: daysSince(l.first_seen, now) ?? 0,
    prev_removed_at: l.prev_removed_at || null,
    prev_removed_price_usd: l.prev_removed_price_usd ?? null,
    prev_removed_price_byn: l.prev_removed_price_byn ?? null,
    prev_removed_price_native: l.prev_removed_price_native ?? null,
    prev_removed_currency: l.prev_removed_currency || '',
    user_note: l.user_note || '',
    user_status: l.user_status || '',
  };
  delete out.params_json;
  return out;
}

function decorateLinkedSource(s, basePriceUsd, now = Date.now()) {
  const diff = priceDifference(basePriceUsd, s.price_usd);
  return {
    source: s.source, source_id: s.source_id, url: s.url, subject: s.subject, status: s.status,
    price_native: s.price_native, currency: s.currency, price_usd: s.price_usd, price_byn: s.price_byn,
    initial_price_native: s.initial_price_native ?? s.price_native ?? null,
    list_time: s.list_time, first_seen: s.first_seen, last_seen: s.last_seen, removed_at: s.removed_at,
    last_change_at: s.last_change_at, changes_count: s.changes_count || 0,
    size_m2: s.size_m2, plot_sotki: s.plot_sotki, address: s.address, district: s.district,
    is_active: s.status === 'active',
    days_on_market: daysSince(s.list_time, now),
    tracked_days: daysSince(s.first_seen, now) ?? 0,
    prev_removed_at: s.prev_removed_at || null,
    prev_removed_price_usd: s.prev_removed_price_usd ?? null,
    prev_removed_price_byn: s.prev_removed_price_byn ?? null,
    prev_removed_price_native: s.prev_removed_price_native ?? null,
    prev_removed_currency: s.prev_removed_currency || '',
    ...diff,
  };
}

function getAllLinkedSources() {
  const rows = getDb().prepare(`SELECT * FROM listing_sources ORDER BY id`).all();
  const map = new Map();
  for (const r of rows) {
    if (!map.has(r.listing_id)) map.set(r.listing_id, []);
    map.get(r.listing_id).push(r);
  }
  return map;
}

function attachLinked(items) {
  const links = getAllLinkedSources();
  for (const it of items) {
    const srcs = (links.get(it.ad_id) || []).map((s) => decorateLinkedSource(s, it.price_usd));
    it.linked_sources = srcs;
    it.has_linked_active = srcs.some((s) => s.is_active);
    it.has_price_diff = srcs.some((s) => s.is_active && s.price_differs);
  }
  return items;
}

function getAllListingsForApi() {
  const rows = getDb().prepare(`
    SELECT l.*, CASE WHEN f.ad_id IS NULL THEN 0 ELSE 1 END AS is_favorite
    FROM listings l LEFT JOIN favorites f ON f.ad_id = l.ad_id
  `).all();
  const items = rows.map(decorateListing);
  return attachLinked(items);
}

function sortListings(items, sort) {
  const arr = [...items];
  const byDate = (v) => Date.parse(v || '') || 0;
  const byNum = (v, def = Infinity) => (v == null || !Number.isFinite(Number(v)) ? def : Number(v));
  if (sort === 'price_asc') arr.sort((a,b)=>byNum(a.price_usd)-byNum(b.price_usd));
  else if (sort === 'price_desc') arr.sort((a,b)=>byNum(b.price_usd,-Infinity)-byNum(a.price_usd,-Infinity));
  else if (sort === 'price_m2_asc') arr.sort((a,b)=>byNum(a.price_per_m2_usd)-byNum(b.price_per_m2_usd));
  else if (sort === 'newest') arr.sort((a,b)=>byDate(b.list_time||b.first_seen)-byDate(a.list_time||a.first_seen));
  else if (sort === 'changed') arr.sort((a,b)=>byDate(b.last_change_at)-byDate(a.last_change_at) || byDate(b.first_seen)-byDate(a.first_seen));
  else arr.sort((a,b)=>byDate(b.first_seen)-byDate(a.first_seen));
  return arr;
}

function applyListFilters(all, opts) {
  const { settings, status='active', favoritesOnly=false, changed=false, newDays=0, type='', text='', source='', priceMin=null, priceMax=null, respectFilters=true, respectGeography=true } = opts;
  const q = String(text || '').trim().toLowerCase();
  const now = Date.now();
  let items = all;
  if (favoritesOnly) items = items.filter((l)=>l.is_favorite);
  if (status) items = items.filter((l)=>l.status === status);
  if (respectGeography) items = items.filter((l)=>inGeography(l, settings));
  if (respectFilters) items = items.filter((l)=>matchesLocalFilters(l, settings));
  if (changed) items = items.filter((l)=> (l.changes_count || 0) > 0 || !!l.last_change_at);
  if (newDays > 0) items = items.filter((l)=> now - Date.parse(l.first_seen) < newDays * DAY_MS);
  const minUsd = priceMin !== '' && priceMin != null && Number.isFinite(Number(priceMin)) ? Number(priceMin) : null;
  const maxUsd = priceMax !== '' && priceMax != null && Number.isFinite(Number(priceMax)) ? Number(priceMax) : null;
  if (minUsd != null) items = items.filter((l)=> l.price_usd != null && Number(l.price_usd) >= minUsd);
  if (maxUsd != null) items = items.filter((l)=> l.price_usd != null && Number(l.price_usd) <= maxUsd);
  if (type) {
    if (PROFILE.breakdown === 'plotRanges') items = items.filter((l)=> plotRangeOf(l.plot_sotki, PROFILE)?.code === type);
    else items = items.filter((l)=> String(l.house_type_code || '') === String(type));
  }
  if (source && source !== 'all') items = items.filter((l)=> (l.source || 'kufar') === source);
  if (q) items = items.filter((l)=> [l.subject,l.region,l.district,l.address,l.body_short].some((v)=>String(v||'').toLowerCase().includes(q)));
  return items;
}

function attachMarket(items, all, settings) {
  // ??????? ?????: ??????? ?? ???????/???? ??? ???????? ? ?????????
  const geo = all.filter((l)=>l.status==='active' && inGeography(l, settings));
  const byKey = new Map();
  for (const l of geo) {
    const key = `${l.region_code || 0}|${l.house_type_code || ''}`;
    if(!byKey.has(key)) byKey.set(key, []);
    if(l.price_usd>0) byKey.get(key).push(l.price_usd);
  }
  for (const [k, arr] of byKey) arr.sort((a,b)=>a-b);
  const median = (arr)=> arr.length ? arr[Math.floor(arr.length/2)] : null;
  for (const it of items) {
    const key = `${it.region_code || 0}|${it.house_type_code || ''}`;
    const m = median(byKey.get(key) || []);
    it.market_median_usd = m;
    it.market_diff_usd = (m && it.price_usd) ? it.price_usd - m : null;
    it.market_diff_pct = (m && it.price_usd) ? Math.round(((it.price_usd - m)/m)*1000)/10 : null;
  }
  return items;
}

function filterListingsForQuery(q) {
  const settings = getSettings();
  const favoritesOnly = q.get('favorites') === '1';
  const nofilters = q.get('nofilters') === '1';
  const status = q.get('status') || 'active';
  const respectFilters = !favoritesOnly && !nofilters;
  const all = getAllListingsForApi();
  let items = applyListFilters(all, {
    settings, status, favoritesOnly,
    changed: q.get('changed') === '1',
    newDays: Number(q.get('newDays') || 0),
    type: q.get('type') || '',
    text: q.get('q') || '',
    source: q.get('source') || '',
    priceMin: q.get('priceMin'),
    priceMax: q.get('priceMax'),
    respectFilters,
    respectGeography: !favoritesOnly,
  });
  items = sortListings(items, q.get('sort') || 'newest');
  attachMarket(items, all, settings);
  return { items, settings, respectFilters };
}

function handleListListings(q) {
  const { items, settings, respectFilters } = filterListingsForQuery(q);
  const limit = Math.min(300, Math.max(1, Number(q.get('limit') || 60)));
  const offset = Math.max(0, Number(q.get('offset') || 0));
  return { total: items.length, offset, limit, items: items.slice(offset, offset + limit),
    filtersActive: respectFilters && hasLocalFilters(settings),
    filtersDescription: hasLocalFilters(settings) ? describeFilters(settings) : '',
    geographyLabel: geographyLabel(settings) };
}

function handleExportListings(q) {
  const { items } = filterListingsForQuery(q);
  const header = ['id','площадка','статус','заголовок','тип','область','город/район','адрес','цена_usd','цена_byn','цена_родная','валюта','цена_за_м2_или_сотку_usd','площадь_м2','участок_соток','комнат','год','дата_подачи','дней_в_продаже','первое_появление','последнее_обновление','снято','изменений_цены','предыдущая_цена_до_снятия_usd','предыдущая_цена_до_снятия_родная','дата_снятия_предыдущая','заметка','статус_пользователя','ссылка','есть_дубли','дубли'];
  const rows = items.map((l) => {
    const linked = (l.linked_sources || []).map((s) => `${sourceLabel(s.source)}:${s.url || s.source_id}`).join(' | ');
    return [l.ad_id, sourceLabel(l.source), l.status === 'removed' ? 'снято/продано' : 'активно', l.subject||'', l.house_type||'', l.region||'', l.district||'', l.address||'', l.price_usd??'', l.price_byn??'', l.price_native??'', l.currency||'', l.price_per_m2_usd??'', l.size_m2??'', l.plot_sotki??'', l.rooms??'', l.year_built??'', l.list_time||'', l.days_on_market??'', l.first_seen||'', l.last_seen||'', l.removed_at||'', l.changes_count??0, l.prev_removed_price_usd??'', l.prev_removed_price_native??'', l.prev_removed_at||'', l.user_note||'', l.user_status||'', l.url||'', (l.linked_sources||[]).some((s)=>s.is_active)?'??':'', linked];
  });
  return [header, ...rows].map((row)=>row.map(csvEscape).join(';')).join('\r\n');
}

function parseParams(json) { try { const p = JSON.parse(json || '[]'); return Array.isArray(p) ? p : []; } catch { return []; } }

function handleListingDetail(adId) {
  const db = getDb();
  const row = db.prepare(`SELECT l.*, CASE WHEN f.ad_id IS NULL THEN 0 ELSE 1 END AS is_favorite FROM listings l LEFT JOIN favorites f ON f.ad_id = l.ad_id WHERE l.ad_id = ?`).get(adId);
  if (!row) throw new HttpError(404, 'Объявление не найдено');
  const now = Date.now();
  const params = parseParams(row.params_json);
  const linkRows = db.prepare('SELECT * FROM listing_sources WHERE listing_id = ? ORDER BY id').all(adId);
  const linkUrlByKey = new Map(linkRows.map((s) => [`${s.source}:${s.source_id}`, s.url]));
  const historyStmt = db.prepare('SELECT ts, price_usd, price_byn, source, source_id FROM price_history WHERE ad_id = ? AND source = ? AND source_id = ? ORDER BY ts ASC');
  const history = historyStmt.all(adId, row.source || 'kufar', row.source_id ?? adId);
  const events = db.prepare(`SELECT id, ts, type, ad_id, source, source_id, currency, old_price_usd, new_price_usd, old_price_byn, new_price_byn, old_price_native, new_price_native, message FROM events WHERE ad_id = ? ORDER BY ts DESC, id DESC LIMIT 100`).all(adId).map((e) => {
    const src = e.source || 'kufar';
    const linkedUrl = linkUrlByKey.get(`${src}:${e.source_id}`);
    return { ...e, source: src, url: linkedUrl || (src === 'kufar' ? `https://re.kufar.by/vi/${e.ad_id}` : row.url || '') };
  });
  const sources = linkRows.map((s) => {
    const linked = decorateLinkedSource(s, row.price_usd, now);
    return { ...linked, params: parseParams(s.params_json), body_short: s.body_short || '', image_url: s.image_url, seller: s.seller, match_score: s.match_score, match_dist: s.match_dist, match_meta: s.match_meta || '',
      history: historyStmt.all(adId, s.source, s.source_id),
      events: db.prepare(`SELECT id, ts, type, ad_id, source, source_id, currency, old_price_usd, new_price_usd, old_price_byn, new_price_byn, old_price_native, new_price_native, message FROM events WHERE ad_id = ? AND source = ? AND source_id = ? ORDER BY ts DESC, id DESC LIMIT 100`).all(adId, s.source, s.source_id).map((e)=>({ ...e, url: s.url })) };
  });
  return { listing: decorateListing(row), params, history, events, sources };
}

function handleEvents(q) {
  const settings = getSettings();
  const limit = Math.min(300, Math.max(1, Number(q.get('limit') || 60)));
  const offset = Math.max(0, Number(q.get('offset') || 0));
  const types = (q.get('types') || '').split(',').map((s)=>s.trim()).filter(Boolean);
  const favoritesOnly = q.get('favorites') === '1';
  const respectFilters = q.get('nofilters') !== '1';
  const where = [];
  const params = [];
  if (types.length) { where.push(`e.type IN (${types.map(()=>'?').join(',')})`); params.push(...types); }
  if (favoritesOnly) where.push('f.ad_id IS NOT NULL');
  const regions = settings.regions || [];
  if (regions.length) {
    const regionSet = new Set(regions.map(Number));
    const restricted = new Map();
    for (const id of (settings.areas || [])) { const a = AREA_BY_ID.get(Number(id)); if(!a || !regionSet.has(Number(a.regionCode))) continue; if(!restricted.has(Number(a.regionCode))) restricted.set(Number(a.regionCode), new Set()); restricted.get(Number(a.regionCode)).add(Number(a.id)); }
    const conds = [];
    for (const rgn of regionSet) { const set = restricted.get(rgn); if (set && set.size) { conds.push(`(l.region_code = ? AND l.area_code IN (${[...set].map(()=>'?').join(',')}))`); params.push(rgn, ...[...set]); } else { conds.push('(l.region_code = ?)'); params.push(rgn); } }
    if (conds.length) where.push(`(${conds.join(' OR ')})`);
  }
  if (respectFilters) {
    if (PROFILE.hasHouseTypes && settings.houseTypes?.length) { where.push(`l.house_type_code IN (${settings.houseTypes.map(()=>'?').join(',')})`); params.push(...settings.houseTypes); }
    if (settings.onlyOwner) where.push('l.company_ad = 0');
    if (settings.priceMinUsd != null) { where.push('l.price_usd >= ?'); params.push(settings.priceMinUsd); }
    if (settings.priceMaxUsd != null) { where.push('l.price_usd <= ?'); params.push(settings.priceMaxUsd); }
    if (PROFILE.hasHouseTypes && settings.sizeMin != null) { where.push('l.size_m2 >= ?'); params.push(settings.sizeMin); }
    if (PROFILE.hasHouseTypes && settings.sizeMax != null) { where.push('l.size_m2 <= ?'); params.push(settings.sizeMax); }
    if (settings.plotMin != null) { where.push('l.plot_sotki >= ?'); params.push(settings.plotMin); }
    if (settings.plotMax != null) { where.push('l.plot_sotki <= ?'); params.push(settings.plotMax); }
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const fromSql = `FROM events e JOIN listings l ON l.ad_id = e.ad_id LEFT JOIN favorites f ON f.ad_id = e.ad_id LEFT JOIN listing_sources ls ON ls.source = e.source AND ls.source_id = e.source_id ${whereSql}`;
  const db = getDb();
  const total = db.prepare(`SELECT COUNT(*) AS c ${fromSql}`).get(...params).c;
  const rows = db.prepare(`SELECT e.id,e.ts,e.type,e.ad_id,COALESCE(e.source,'kufar') AS source,e.source_id,e.currency,e.old_price_usd,e.new_price_usd,e.old_price_byn,e.new_price_byn,e.old_price_native,e.new_price_native,e.message,e.notified,l.subject,l.house_type,l.house_type_code,l.size_m2,l.plot_sotki,l.district,l.region,l.region_code,l.area_code,l.image_url,l.url,l.status AS listing_status,l.currency AS listing_currency,ls.url AS linked_url,l.source AS listing_source,CASE WHEN f.ad_id IS NULL THEN 0 ELSE 1 END AS is_favorite ${fromSql} ORDER BY e.ts DESC, e.id DESC LIMIT ? OFFSET ?`).all(...params, limit, offset);
  const items = rows.map((r) => {
    const cur = String(r.currency || r.listing_currency || '').toUpperCase();
    let oldV, newV;
    if (r.old_price_native != null || r.new_price_native != null) { oldV = r.old_price_native; newV = r.new_price_native; }
    else if (cur === 'BYR' || cur === 'BYN') { oldV = r.old_price_byn; newV = r.new_price_byn; }
    else { oldV = r.old_price_usd; newV = r.new_price_usd; }
    const pct = oldV > 0 && newV != null && oldV !== newV ? Math.round(((newV - oldV) / oldV) * 1000) / 10 : null;
    const src = r.source || 'kufar';
    const url = r.linked_url || r.url || (src === 'kufar' ? `https://re.kufar.by/vi/${r.ad_id}` : '');
    const { linked_url, listing_currency, listing_source, ...rest } = r;
    return { ...rest, source: src, source_id: r.source_id ?? r.ad_id, currency: cur, url, change_pct: pct, base_price_usd: r.new_price_usd ?? r.old_price_usd };
  });
  return { total, offset, limit, items };
}

function scopeRows(scopeKey, status = 'active') {
  const settings = getSettings();
  let rows = getDb().prepare(`SELECT ad_id, region_code, area_code, source, status, house_type_code, house_type, price_usd, price_byn, size_m2, plot_sotki, first_seen FROM listings WHERE status = ?`).all(status);
  rows = rows.filter((r)=>inGeography(r, settings));
  if (!scopeKey || scopeKey === 'all') return rows;
  const mR = /^rgn:(\d+)$/.exec(scopeKey); if (mR) return rows.filter((r)=>Number(r.region_code)===Number(mR[1]));
  const mA = /^ar:(\d+)$/.exec(scopeKey); if (mA) { const a=AREA_BY_ID.get(Number(mA[1])); return rows.filter((r)=>Number(r.area_code)===Number(mA[1]) && (!a || Number(r.region_code)===Number(a.regionCode))); }
  return rows;
}
function activeRowsForScope(scopeKey){ return scopeRows(scopeKey,'active'); }
function median(arr){ const a=[...arr].filter((v)=>Number.isFinite(Number(v))).map(Number).sort((x,y)=>x-y); if(!a.length) return null; const m=Math.floor(a.length/2); return a.length%2?a[m]:(a[m-1]+a[m])/2; }
function mean(arr){ const a=[...arr].filter((v)=>Number.isFinite(Number(v))).map(Number); if(!a.length) return null; return a.reduce((s,v)=>s+v,0)/a.length; }
function quantile(arr,q){ const a=[...arr].filter((v)=>Number.isFinite(Number(v))).map(Number).sort((x,y)=>x-y); if(!a.length) return null; const pos=(a.length-1)*q; const b=Math.floor(pos); const r=pos-b; return a[b+1]===undefined?a[b]:a[b]+r*(a[b+1]-a[b]); }
function round(v, d=0){ if(v==null||!Number.isFinite(Number(v))) return null; const p=10**d; return Math.round(v*p)/p; }

function sourceStatsForScope(scopeKey, activeRows) {
  const removedRows = scopeRows(scopeKey, 'removed');
  const linkCounts = new Map(getDb().prepare("SELECT listing_id, COUNT(*) AS c FROM listing_sources WHERE status = 'active' GROUP BY listing_id").all().map((r)=>[r.listing_id, Number(r.c)||0]));
  const srcOf = (r)=>r.source||'kufar';
  const countBy = (rows, src)=>rows.filter((r)=>srcOf(r)===src).length;
  const countDupl = (r)=>linkCounts.get(r.ad_id)||0;
  const duplicatesKufar = activeRows.filter((r)=>srcOf(r)==='kufar').reduce((n,r)=>n+countDupl(r),0);
  const duplicatesExternal = activeRows.filter((r)=>srcOf(r)!=='kufar').reduce((n,r)=>n+countDupl(r),0);
  const dupCardsBySource = { kufar:0,realt:0,irr:0,domovita:0,gohome:0,realty:0 };
  for (const r of activeRows) if (countDupl(r)>0 && srcOf(r) in dupCardsBySource) dupCardsBySource[srcOf(r)]++;
  return { kufar:countBy(activeRows,'kufar'), realt:countBy(activeRows,'realt'), irr:countBy(activeRows,'irr'), domovita:countBy(activeRows,'domovita'), gohome:countBy(activeRows,'gohome'), realty:countBy(activeRows,'realty'), total:activeRows.length,
    duplicates:duplicatesKufar+duplicatesExternal, duplicatesKufar, duplicatesExternal, duplicatesCards: activeRows.filter((r)=>countDupl(r)>0).length, duplicatesCardsKufar:dupCardsBySource.kufar, duplicatesCardsBySource:dupCardsBySource,
    removed:removedRows.length, removedKufar:countBy(removedRows,'kufar'), removedRealt:countBy(removedRows,'realt'), removedIrr:countBy(removedRows,'irr'), removedDomovita:countBy(removedRows,'domovita'), removedGohome:countBy(removedRows,'gohome'), removedRealty:countBy(removedRows,'realty') };
}

function statsOf(list) {
  const prices = list.map((r)=>r.price_usd).filter((v)=>v>0);
  const byn = list.map((r)=>r.price_byn).filter((v)=>v>0);
  const isPlot = PROFILE.metricField === 'plot_sotki';
  const per = list.filter((r)=>r.price_usd>0 && (isPlot ? r.plot_sotki>=0.5 && r.plot_sotki<=1000 : r.size_m2>=5 && r.size_m2<=2000)).map((r)=>r.price_usd/(isPlot?r.plot_sotki:r.size_m2));
  return { count:list.length, median_usd:round(median(prices)), avg_usd:round(mean(prices)), p25_usd:round(quantile(prices,0.25)), p75_usd:round(quantile(prices,0.75)), median_usd_m2:round(median(per),1), avg_usd_m2:round(mean(per),1), median_byn:round(median(byn)) };
}
function breakdownTypes(){ if(PROFILE.breakdown==='plotRanges') return (PROFILE.plotRanges||[]).map((r)=>({code:r.code,name:r.name})); return HOUSE_TYPES.map((t)=>({ ...t })); }
function rowMatchesBreakdown(r,type){ if(PROFILE.breakdown==='plotRanges'){ const range=plotRangeOf(r.plot_sotki,PROFILE); return !!range && range.code===type.code; } return String(r.house_type_code)===String(type.code); }

function handleMarketSummary(q) {
  const scopeKey = (q.get('scope') || 'all');
  const settings = getSettings();
  const rows = activeRowsForScope(scopeKey);
  const now = Date.now();
  const overall = statsOf(rows);
  const new24h = rows.filter((r)=> now - Date.parse(r.first_seen) < DAY_MS).length;
  const types = breakdownTypes();
  const breakdown = types.map((t)=>{ const list=rows.filter((r)=>rowMatchesBreakdown(r,t)); const s=statsOf(list); return { code:t.code, name:t.name, count:s.count, share: overall.count ? Math.round((s.count/overall.count)*1000)/10 : 0, median_usd:s.median_usd, median_usd_m2:s.median_usd_m2 }; }).filter((b)=>b.count>0);
  if (PROFILE.breakdown==='plotRanges') {
    const noArea = rows.filter((r)=>!plotRangeOf(r.plot_sotki,PROFILE));
    if (noArea.length){ const s=statsOf(noArea); breakdown.push({ code:'unknown', name:'Площадь не указана', count:s.count, share: overall.count?Math.round((s.count/overall.count)*1000)/10:0, median_usd:s.median_usd, median_usd_m2:s.median_usd_m2 }); }
  }
  const dropRows = getDb().prepare(`SELECT l.region_code,l.area_code,l.house_type_code,l.price_usd,l.size_m2,l.plot_sotki FROM events e JOIN listings l ON l.ad_id=e.ad_id WHERE e.type='price_down' AND e.ts >= ?`).all(new Date(now-7*DAY_MS).toISOString());
  const drops7d = dropRows.filter((r)=> matchesSettingsFilters(r, settings)).length;
  const regions = settings.regions || [];
  const multiRegion = regions.length > 1;
  const scopes = [{ key:'all', label: geographyLabel(settings) }];
  for (const rgn of regions) {
    const areas = (settings.areas||[]).map((id)=>AREA_BY_ID.get(Number(id))).filter((a)=>a && a.regionCode===rgn);
    if (areas.length) for (const a of areas) scopes.push({ key: `ar:${a.id}`, label: areaLabel(a.id, { withRegion: multiRegion }) });
    else scopes.push({ key: `rgn:${rgn}`, label: REGION_NAME[rgn] });
  }
  const lastSnap = getDb().prepare("SELECT ts FROM market_snapshots WHERE scope = ? AND house_type = '' ORDER BY ts DESC LIMIT 1").get(scopeKey);
  return { scope:scopeKey, generatedAt:new Date().toISOString(), overall, sources: sourceStatsForScope(scopeKey, rows), new24h, drops7d, breakdown, scopes, types, lastSnapshotAt: lastSnap ? lastSnap.ts : null };
}
function localDayKey(iso){ const d=new Date(iso); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`; }
function handleMarketSeries(q) {
  const scopeKey = (q.get('scope') || 'all');
  const type = String(q.get('type') || '');
  const rows = getDb().prepare("SELECT ts, active_count, median_usd, median_usd_m2 FROM market_snapshots WHERE scope = ? AND house_type = ? ORDER BY ts ASC").all(scopeKey, type);
  const byDay = new Map();
  for (const r of rows) byDay.set(localDayKey(r.ts), r);
  const points = [...byDay.entries()].map(([day,r])=>({ day, ts:r.ts, count:r.active_count, median_usd:r.median_usd, median_usd_m2:r.median_usd_m2 }));
  return { scope:scopeKey, type, points };
}

function dbFileSizes() {
  const files = [DB_PATH, DB_PATH + '-wal', DB_PATH + '-shm'];
  let total = 0, wal = 0, db = 0;
  for (const f of files) {
    try {
      const st = fs.statSync(f);
      total += st.size;
      if (f.endsWith('-wal')) wal += st.size;
      if (f.endsWith('.db')) db = st.size;
    } catch {}
  }
  return { total, wal, db };
}

function handleDbStats() {
  const db = getDb();
  const settings = getSettings();
  const current = new Set((settings.regions || []).map(Number));
  const listings = db.prepare(`SELECT region_code, status, COUNT(*) AS c FROM listings GROUP BY region_code, status`).all();
  // linked sources (external duplicates) per region of their listing
  const srcRows = db.prepare(`
    SELECT l.region_code, ls.status AS src_status, COUNT(*) AS c
    FROM listing_sources ls JOIN listings l ON l.ad_id = ls.listing_id
    GROUP BY l.region_code, ls.status
  `).all();
  const byRegion = new Map();
  for (const r of REGIONS) byRegion.set(Number(r.code), { code:Number(r.code), name:r.name, listings:0, active:0, sources:0, sourcesActive:0, bytes:0, current: current.has(Number(r.code)) });
  for (const r of listings) {
    const e = byRegion.get(Number(r.region_code));
    if (!e) continue;
    e.listings += Number(r.c)||0;
    if (r.status === 'active') e.active += Number(r.c)||0;
  }
  for (const r of srcRows) {
    const e = byRegion.get(Number(r.region_code));
    if (!e) continue;
    e.sources += Number(r.c)||0;
    if (r.src_status === 'active') e.sourcesActive += Number(r.c)||0;
  }
  const sizes = dbFileSizes();
  const totalListings = [...byRegion.values()].reduce((s,r)=>s+r.listings,0);
  const totalSources = [...byRegion.values()].reduce((s,r)=>s+r.sources,0);
  // rough per-region bytes proportion by listings count (good enough for UI)
  for (const r of byRegion.values()) {
    r.bytes = totalListings ? Math.round((sizes.db * r.listings) / totalListings) : 0;
  }
  return { regions: [...byRegion.values()], totalListings, totalSources, sizes };
}

function handleDbPurge(regionCodes) {
  const codes = [...new Set((Array.isArray(regionCodes)?regionCodes:[]).map(Number).filter((c)=>REGION_NAME[c]))];
  if (!codes.length) throw new HttpError(400, 'Выберите хотя бы одну область');
  const db = getDb();
  const sizeBefore = dbFileSizes().total;
  const placeholders = codes.map(()=>'?').join(',');
  const ids = db.prepare(`SELECT ad_id FROM listings WHERE region_code IN (${placeholders})`).all(...codes).map((r)=>r.ad_id);
  let deleted = { listings:0, sources:0, events:0, history:0, favorites:0 };
  if (ids.length) {
    tx(() => {
      const ph = ids.map(()=>'?').join(',');
      const del = (sql) => { try { return db.prepare(sql).run(...ids).changes || 0; } catch { return 0; } };
      deleted.history = del(`DELETE FROM price_history WHERE ad_id IN (${ph})`);
      deleted.events = del(`DELETE FROM events WHERE ad_id IN (${ph})`);
      deleted.sources = del(`DELETE FROM listing_sources WHERE listing_id IN (${ph})`);
      deleted.favorites = del(`DELETE FROM favorites WHERE ad_id IN (${ph})`);
      // dismissals reference pairs; clean ones touching these ids
      try {
        const allPairs = db.prepare('SELECT source_a,id_a,source_b,id_b FROM duplicate_dismissals').all();
        const idSet = new Set(ids.map(String));
        const rm = db.prepare('DELETE FROM duplicate_dismissals WHERE source_a=? AND id_a=? AND source_b=? AND id_b=?');
        for (const p of allPairs) {
          if (idSet.has(String(p.id_a)) || idSet.has(String(p.id_b))) rm.run(p.source_a,p.id_a,p.source_b,p.id_b);
        }
      } catch {}
      deleted.listings = db.prepare(`DELETE FROM listings WHERE ad_id IN (${ph})`).run(...ids).changes || 0;
    });
  }
  try { db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch {}
  try { db.exec('VACUUM'); } catch {}
  const sizeAfter = dbFileSizes().total;
  return { ok:true, regions: codes, deleted, sizeBefore, sizeAfter };
}

function runtimePathForProfile(profile) {
  const dir = process.env.KUFAR_DATA_DIR ? DATA_DIR : path.join(ROOT, profile.dataDir);
  return path.join(dir, 'runtime.json');
}

function readRuntime(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

function writeRuntime() {
  const file = path.join(DATA_DIR, 'runtime.json');
  const payload = { profile: PROFILE.key, pid: process.pid, port: PORT, host: HOST, url: `http://127.0.0.1:${PORT}`, startedAt: new Date().toISOString() };
  try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(payload, null, 2), 'utf8'); } catch {}
  return file;
}
function clearRuntime() {
  try { fs.unlinkSync(path.join(DATA_DIR, 'runtime.json')); } catch {}
}

async function probeUrl(url, timeoutMs = 1200) {
  return await new Promise((resolve) => {
    try {
      const u = new URL(url);
      const req = http.get({ hostname: u.hostname, port: u.port, path: '/api/state', timeout: timeoutMs }, (res) => {
        let body=''; res.setEncoding('utf8');
        res.on('data',(c)=> body+=c);
        res.on('end', ()=> { try { resolve({ ok: res.statusCode===200, data: JSON.parse(body) }); } catch { resolve({ ok: res.statusCode===200, data:null }); } });
      });
      req.on('timeout', ()=> { req.destroy(); resolve({ ok:false }); });
      req.on('error', ()=> resolve({ ok:false }));
    } catch { resolve({ ok:false }); }
  });
}

async function handleOtherStatus() {
  const other = otherProfile(PROFILE);
  const runtime = readRuntime(runtimePathForProfile(other));
  const url = runtime?.url || `http://127.0.0.1:${other.port}`;
  const probe = await probeUrl(url);
  return {
    key: other.key,
    running: !!probe.ok,
    url,
    port: other.port,
    title: other.title,
    logo: other.logo,
    label: other.switchLabel,
    exe: other.exeName,
    exeName: other.exeName,
  };
}

function contentTypeFor(file) {
  return MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
}

function serveStatic(req, res, urlPath) {
  let rel = decodeURIComponent(urlPath);
  if (rel === '/') rel = '/index.html';
  const safe = path.normalize(rel).replace(/^([\/])+/, '');
  const file = path.join(PUBLIC_DIR, safe);
  const pub = path.resolve(PUBLIC_DIR);
  const resolved = path.resolve(file);
  if (!resolved.startsWith(pub)) throw new HttpError(403, 'Forbidden');
  let stat;
  try { stat = fs.statSync(resolved); } catch { throw new HttpError(404, 'Not found'); }
  if (stat.isDirectory()) return serveStatic(req, res, path.posix.join(urlPath, 'index.html'));
  const body = fs.readFileSync(resolved);
  res.writeHead(200, { 'Content-Type': contentTypeFor(resolved), 'Cache-Control': 'no-store', 'Content-Length': body.length });
  res.end(body);
}

function computeCounts(settings) {
  try {
    const rows = getDb().prepare(`SELECT ad_id, region_code, area_code, house_type_code, price_usd, size_m2, plot_sotki, company_ad FROM listings WHERE status = 'active'`).all();
    const matchingActive = rows.filter((l) => inGeography(l, settings) && matchesLocalFilters(l, settings)).length;
    const since = new Date(Date.now() - 7 * DAY_MS).toISOString();
    const dropRows = getDb().prepare(`SELECT l.region_code, l.area_code, l.house_type_code, l.price_usd, l.size_m2, l.plot_sotki, l.company_ad FROM events e JOIN listings l ON l.ad_id=e.ad_id WHERE e.type='price_down' AND e.ts >= ?`).all(since);
    const drops7d = dropRows.filter((r) => inGeography(r, settings) && matchesLocalFilters(r, settings)).length;
    return { matchingActive, drops7d };
  } catch {
    return { matchingActive: 0, drops7d: 0 };
  }
}

function getStatePayload() {
  const settings = getSettings();
  const lastScan = getLastScan();
  const backup = getBackupStatus();
  const telegram = getTelegramStatus();
  const counts = computeCounts(settings);
  return {
    ok: true,
    profile: publicProfile(PROFILE),
    profileKey: PROFILE.key,
    port: PORT,
    dbPath: DB_PATH,
    scanning: isScanning(),
    progress: scanProgress(),
    lastScan,
    settings,
    backup,
    telegram,
    counts,
    parseAlerts: [],
    regions: REGIONS,
    regionAreas: REGION_AREAS,
    houseTypes: HOUSE_TYPES,
    now: new Date().toISOString(),
  };
}

async function handleApi(req, res, url) {
  const { pathname, searchParams } = url;
  const method = req.method || 'GET';

  if (method === 'GET' && pathname === '/api/state') return sendJson(res, 200, getStatePayload());
  if (method === 'GET' && pathname === '/api/settings') return sendJson(res, 200, { settings: getSettings() });
  if (method === 'PUT' && pathname === '/api/settings') {
    const body = await readJsonBody(req);
    saveSettings(body);
    return sendJson(res, 200, { ok: true, settings: getSettings() });
  }

  if (method === 'POST' && pathname === '/api/scan') {
    if (isScanning()) return sendJson(res, 200, { ok: true, busy: true });
    startScan('manual').catch((e) => console.error('[scan] manual failed:', e?.message || e));
    return sendJson(res, 200, { ok: true, busy: false, started: true });
  }

  if (method === 'GET' && pathname === '/api/listings') return sendJson(res, 200, handleListListings(searchParams));
  if (method === 'GET' && pathname === '/api/export.csv') {
    const csv = handleExportListings(searchParams);
    const name = PROFILE.key === 'land' ? 'kufar-uchastki.csv' : 'kufar-doma.csv';
    return sendCsv(res, name, csv);
  }

  const listingDetail = pathname.match(/^\/api\/listings\/(\d+)$/);
  if (listingDetail && method === 'GET') return sendJson(res, 200, handleListingDetail(Number(listingDetail[1])));

  const unlink = pathname.match(/^\/api\/listings\/(\d+)\/unlink-duplicate$/);
  if (unlink && method === 'POST') {
    const adId = Number(unlink[1]);
    const body = await readJsonBody(req);
    const source = String(body.source || '');
    const sourceId = String(body.source_id || body.sourceId || '');
    if (!EXTERNAL_SOURCES.includes(source) || !sourceId) throw new HttpError(400, 'Некорректный источник дубля');
    const result = unlinkDuplicate(adId, source, sourceId);
    return sendJson(res, 200, { ok: true, ...result });
  }

  const userMeta = pathname.match(/^\/api\/listings\/(\d+)\/user$/);
  if (userMeta && method === 'POST') {
    const adId = Number(userMeta[1]);
    const body = await readJsonBody(req);
    const note = String(body.note ?? '').trim().slice(0, 2000);
    const status = String(body.status ?? '').trim().slice(0, 60);
    const db = getDb();
    const exists = db.prepare('SELECT ad_id FROM listings WHERE ad_id = ?').get(adId);
    if (!exists) throw new HttpError(404, 'Объявление не найдено');
    db.prepare('UPDATE listings SET user_note = ?, user_status = ? WHERE ad_id = ?').run(note, status, adId);
    return sendJson(res, 200, { ok: true, ad_id: adId, user_note: note, user_status: status });
  }

  const fav = pathname.match(/^\/api\/favorites\/(\d+)$/);
  if (fav && (method === 'POST' || method === 'DELETE')) {
    const adId = Number(fav[1]);
    const desired = method === 'POST';
    const is_favorite = toggleFavorite(adId, desired);
    return sendJson(res, 200, { ok: true, ad_id: adId, is_favorite });
  }

  if (method === 'GET' && pathname === '/api/events') return sendJson(res, 200, handleEvents(searchParams));

  if (method === 'GET' && pathname === '/api/market/summary') return sendJson(res, 200, handleMarketSummary(searchParams));
  if (method === 'GET' && pathname === '/api/market/series') return sendJson(res, 200, handleMarketSeries(searchParams));

  if (method === 'GET' && pathname === '/api/db/stats') return sendJson(res, 200, handleDbStats());
  if (method === 'POST' && pathname === '/api/db/purge') {
    const body = await readJsonBody(req);
    return sendJson(res, 200, handleDbPurge(body.regions || []));
  }

  if (method === 'GET' && pathname === '/api/backup/download') {
    if (!fs.existsSync(DB_PATH)) throw new HttpError(404, 'База данных не найдена');
    const name = PROFILE.key === 'land' ? 'kufar-land-backup.db' : 'kufar-houses-backup.db';
    const stat = fs.statSync(DB_PATH);
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': `attachment; filename="${name}"`,
      'Content-Length': stat.size,
      'Cache-Control': 'no-store',
    });
    fs.createReadStream(DB_PATH).pipe(res);
    return;
  }

  if (method === 'POST' && pathname === '/api/backup/now') {
    const body = await readJsonBody(req);
    const token = String(body.token ?? '').trim();
    const telegram = !!body.telegram;
    const settings = getSettings();
    const overrides = { ...settings };
    if (token) overrides.backupYandexToken = token;
    if (telegram) overrides.backupTelegram = true;
    saveSettings(overrides);
    const result = await runBackup('manual');
    return sendJson(res, 200, result);
  }

  if (method === 'POST' && pathname === '/api/test-telegram') {
    const body = await readJsonBody(req);
    const token = String(body.token || '').trim();
    const chatId = String(body.chatId || '').trim();
    if (!token || !chatId) throw new HttpError(400, 'Укажите token и chatId');
    const result = await sendTelegram(token, chatId, '✅ <b>Kufar Tracker</b>: тестовое сообщение. Связь работает.');
    if (!result.ok) throw new HttpError(400, 'Telegram не принял сообщение: ' + (result.error || 'unknown'));
    return sendJson(res, 200, { ok: true });
  }

  if (method === 'GET' && pathname === '/api/other-status') return sendJson(res, 200, await handleOtherStatus());

  throw new HttpError(404, 'Не найдено');
}

function unlinkDuplicate(adId, source, sourceId) {
  const db = getDb();
  const pair = normalizeDismissPair('kufar', String(adId), source, String(sourceId));
  const main = db.prepare('SELECT * FROM listings WHERE ad_id = ?').get(adId);
  if (!main) throw new HttpError(404, 'Основное объявление не найдено');
  const link = db.prepare('SELECT * FROM listing_sources WHERE listing_id = ? AND source = ? AND source_id = ?').get(adId, source, sourceId);
  if (!link) throw new HttpError(404, 'Связанный дубль не найден');

  tx(() => {
    db.prepare(`
      INSERT INTO duplicate_dismissals(source_a, id_a, source_b, id_b, created_at)
      VALUES(?, ?, ?, ?, ?)
      ON CONFLICT(source_a, id_a, source_b, id_b) DO UPDATE SET created_at = excluded.created_at
    `).run(pair.sourceA, pair.idA, pair.sourceB, pair.idB, new Date().toISOString());

    db.prepare('DELETE FROM listing_sources WHERE listing_id = ? AND source = ? AND source_id = ?').run(adId, source, sourceId);

    const existing = db.prepare('SELECT ad_id FROM listings WHERE source = ? AND source_id = ?').get(source, sourceId);
    const targetId = existing ? existing.ad_id : (source === 'realt' ? Number(sourceId) : null);

    if (targetId != null && db.prepare('SELECT ad_id FROM listings WHERE ad_id = ?').get(targetId)) {
      db.prepare('UPDATE price_history SET ad_id = ? WHERE source = ? AND source_id = ?').run(targetId, source, sourceId);
      db.prepare('UPDATE events SET ad_id = ? WHERE source = ? AND source_id = ?').run(targetId, source, sourceId);
    } else {
      const syntheticId = stableSyntheticId(source, sourceId);
      const existsSynthetic = db.prepare('SELECT ad_id FROM listings WHERE ad_id = ?').get(syntheticId);
      if (!existsSynthetic) {
        db.prepare(`
          INSERT INTO listings (
            ad_id, source, source_id, url, subject, region, district, city, address,
            house_type, house_type_code, rooms, floor, floors_total, size_m2, land_area_sotki, plot_sotki, year_built, wall_material, renovation, condition,
            price_usd, price_byn, price_native, currency, seller, company_ad, images_count, image_url, list_time, updated_time, last_seen, first_seen, status, removed_at,
            initial_price_usd, initial_price_byn, initial_price_native, last_change_at, changes_count, params_json, body_short,
            lat, lng, location_source, region_code, area_code,
            prev_removed_at, prev_removed_price_usd, prev_removed_price_byn, prev_removed_price_native, prev_removed_currency,
            user_note, user_status
          ) VALUES (
            @ad_id, @source, @source_id, @url, @subject, @region, @district, @city, @address,
            @house_type, @house_type_code, @rooms, @floor, @floors_total, @size_m2, @land_area_sotki, @plot_sotki, @year_built, @wall_material, @renovation, @condition,
            @price_usd, @price_byn, @price_native, @currency, @seller, @company_ad, @images_count, @image_url, @list_time, @updated_time, @last_seen, @first_seen, @status, @removed_at,
            @initial_price_usd, @initial_price_byn, @initial_price_native, @last_change_at, @changes_count, @params_json, @body_short,
            @lat, @lng, @location_source, @region_code, @area_code,
            @prev_removed_at, @prev_removed_price_usd, @prev_removed_price_byn, @prev_removed_price_native, @prev_removed_currency,
            '', ''
          )
        `).run({
          ad_id: syntheticId,
          source, source_id: sourceId, url: link.url || '', subject: link.subject || '(объявление с другой площадки)',
          region: main.region || '', district: main.district || '', city: main.city || '', address: link.address || main.address || '',
          house_type: main.house_type || '', house_type_code: main.house_type_code || '', rooms: main.rooms ?? null, floor: main.floor ?? null, floors_total: main.floors_total ?? null,
          size_m2: link.size_m2 ?? main.size_m2 ?? null, land_area_sotki: main.land_area_sotki ?? null, plot_sotki: link.plot_sotki ?? main.plot_sotki ?? null,
          year_built: main.year_built ?? null, wall_material: main.wall_material || '', renovation: main.renovation || '', condition: main.condition || '',
          price_usd: link.price_usd ?? null, price_byn: link.price_byn ?? null, price_native: link.price_native ?? null, currency: link.currency || '',
          seller: link.seller || '', company_ad: 0, images_count: 0, image_url: link.image_url || '', list_time: link.list_time || link.first_seen || new Date().toISOString(),
          updated_time: link.last_seen || '', last_seen: link.last_seen || new Date().toISOString(), first_seen: link.first_seen || new Date().toISOString(), status: link.status || 'active', removed_at: link.removed_at || null,
          initial_price_usd: link.initial_price_usd ?? link.price_usd ?? null, initial_price_byn: link.price_byn ?? null, initial_price_native: link.initial_price_native ?? link.price_native ?? null,
          last_change_at: link.last_change_at || null, changes_count: link.changes_count || 0, params_json: link.params_json || '[]', body_short: link.body_short || '',
          lat: main.lat ?? null, lng: main.lng ?? null, location_source: main.location_source || '', region_code: main.region_code ?? null, area_code: main.area_code ?? null,
          prev_removed_at: link.prev_removed_at || null, prev_removed_price_usd: link.prev_removed_price_usd ?? null, prev_removed_price_byn: link.prev_removed_price_byn ?? null,
          prev_removed_price_native: link.prev_removed_price_native ?? null, prev_removed_currency: link.prev_removed_currency || '',
        });
      }
      db.prepare('UPDATE price_history SET ad_id = ? WHERE source = ? AND source_id = ?').run(syntheticId, source, sourceId);
      db.prepare('UPDATE events SET ad_id = ? WHERE source = ? AND source_id = ?').run(syntheticId, source, sourceId);
    }
  });

  return { unlinked: { source, source_id: sourceId } };
}

function stableSyntheticId(source, sourceId) {
  const s = String(source) + ':' + String(sourceId);
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  const n = (h >>> 0) % 900000000;
  return 1000000000 + n;
}

export function startServer() {
  getDb(); // ensure DB/migrations
  writeRuntime();

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
      if (url.pathname.startsWith('/api/')) {
        await handleApi(req, res, url);
        return;
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Method not allowed');
      serveStatic(req, res, url.pathname);
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      const message = err instanceof HttpError ? err.message : 'Внутренняя ошибка сервера';
      if (!(err instanceof HttpError)) console.error('[server]', err);
      if (!res.headersSent) sendJson(res, status, { ok: false, error: message });
      else try { res.end(); } catch {}
    }
  });

  server.listen(PORT, HOST, () => {
    console.log(`[${PROFILE.title}] http://${HOST}:${PORT}  (db: ${DB_PATH})`);
  });

  // periodic scheduler
  const timer = setInterval(() => {
    try { maybeStartScheduledScan(); } catch (e) { console.error('[scheduler]', e?.message || e); }
    try { maybeRunDailyBackup().catch(() => {}); } catch {}
  }, 60 * 1000);
  timer.unref?.();

  // kick an initial scheduled check shortly after boot
  setTimeout(() => { try { maybeStartScheduledScan(); } catch {} }, 5000).unref?.();

  server.on('close', () => { clearInterval(timer); clearRuntime(); });
  return server;
}
