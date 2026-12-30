import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  PORT, HOST, PUBLIC_DIR, DB_PATH, DATA_DIR, ROOT, REGIONS, REGION_NAME, HOUSE_TYPES, HOUSE_TYPE_NAME,
  MIN_INTERVAL_MIN, MAX_INTERVAL_MIN, normalizeSettings, PROFILE, publicProfile,
} from './config.js';
import { plotRangeOf, otherProfile } from './profiles.js';
import { REGION_AREAS, AREA_BY_ID, AREA_NAME, areaLabel, geographyLabel } from './locations.js';
import { getDb, tx, getSettings, saveSettings, getLastScan, toggleFavorite, setMeta, getMeta, closeDb } from './db.js';
import { startScan, isScanning, scanProgress, maybeStartScheduledScan } from './scanner.js';
import { sendTelegram, getTelegramStatus } from './notify.js';
import { runBackup, getBackupStatus, maybeRunDailyBackup, isBackupRunning } from './cloud.js';
import { matchesSettingsFilters, matchesLocalFilters, inGeography, hasLocalFilters, describeFilters } from './filters.js';
import { median, quantile, mean, round } from './stats.js';
import { priceDifference, realtAdId } from './realt.js';
import { irrAdId } from './irr.js';
import { domovitaAdId } from './domovita.js';

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
};

const DAY_MS = 24 * 60 * 60 * 1000;
// Площадки-источники: 'kufar' — основная, остальные привязываются к ней дублями или живут своей карточкой
const LISTING_SOURCES = ['kufar', 'realt', 'irr', 'domovita', 'gohome', 'realty'];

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
      if (!data) return resolve({});
      try {
        resolve(JSON.parse(data));
      } catch {
        reject(new HttpError(400, 'Некорректный JSON'));
      }
    });
    req.on('error', reject);
  });
}

// ---------------------------------------------------------------------------
// Объявления
// ---------------------------------------------------------------------------

const LIST_COLS = `
  l.ad_id, l.source, l.source_id, l.subject, l.url, l.category, l.house_type, l.house_type_code,
  l.price_byn, l.price_usd, l.price_native, l.currency,
  l.initial_price_byn, l.initial_price_usd, l.initial_price_native, l.region, l.region_code, l.area_code,
  l.district, l.address, l.rooms, l.size_m2, l.plot_sotki, l.year_built, l.walls, l.image_url, l.seller,
  l.company_ad, l.list_time, l.first_seen, l.last_seen, l.removed_at, l.status, l.last_change_at, l.changes_count
`;

function daysSince(iso, now = Date.now()) {
  if (!iso) return null;
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return null;
  return Math.max(0, Math.floor((now - t) / DAY_MS));
}

/** Родная валюта объявления в нижнем регистре: usd / byn / eur / usd */
function nativeCurKey(currency) {
  const c = String(currency || '').toUpperCase();
  if (c === 'BYR' || c === 'BYN') return 'byn';
  if (c === 'EUR') return 'eur';
  return 'usd';
}

function decorateListing(l, now = Date.now(), withBody = true) {
  const changeUsd = l.price_usd != null && l.initial_price_usd != null ? l.price_usd - l.initial_price_usd : null;
  // Изменение с начала отслеживания считаем в валюте объявления: у BYR-объявлений и EUR-объявлений
  // пересчёт в доллары «плывёт» вместе с курсом и не должен выглядеть как изменение цены.
  const curKey = nativeCurKey(l.currency);
  let nowNative;
  let startNative;
  if (curKey === 'byn') {
    nowNative = l.price_native ?? l.price_byn;
    startNative = l.initial_price_native ?? l.initial_price_byn;
  } else if (curKey === 'eur') {
    nowNative = l.price_native;
    startNative = l.initial_price_native;
  } else {
    nowNative = l.price_native ?? l.price_usd;
    startNative = l.initial_price_native ?? l.initial_price_usd;
  }
  const changeNative = nowNative != null && startNative != null ? nowNative - startNative : null;
  const changePct =
    changeNative != null && startNative > 0 ? Math.round((changeNative / startNative) * 1000) / 10 : null;
  const ppm = l.price_usd > 0 && l.size_m2 > 0 ? Math.round(l.price_usd / l.size_m2) : null;
  const pps = l.price_usd > 0 && l.plot_sotki > 0 ? Math.round(l.price_usd / l.plot_sotki) : null;
  // Единое поле цены за единицу площади: для домов — $/м², для участков — $/сотка
  const perUnit = PROFILE.metricField === 'plot_sotki' ? pps : ppm;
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
    price_per_sotka_usd: pps,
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
  if (!withBody) delete out.body_short;
  delete out.params_json;
  return out;
}

/** Привязанное объявление с другой площадки (дубль) в контексте основной карточки */
function decorateLinkedSource(s, basePriceUsd, now = Date.now()) {
  const diff = priceDifference(basePriceUsd, s.price_usd);
  return {
    source: s.source,
    source_id: s.source_id,
    url: s.url,
    subject: s.subject,
    status: s.status,
    price_native: s.price_native,
    currency: s.currency,
    price_usd: s.price_usd,
    price_byn: s.price_byn,
    initial_price_native: s.initial_price_native ?? s.price_native ?? null,
    list_time: s.list_time,
    first_seen: s.first_seen,
    last_seen: s.last_seen,
    removed_at: s.removed_at,
    last_change_at: s.last_change_at,
    changes_count: s.changes_count || 0,
    size_m2: s.size_m2,
    plot_sotki: s.plot_sotki,
    address: s.address,
    district: s.district,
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

/** Активные и снятые дубли по всем основным карточкам (для списка и счётчиков) */
function getAllLinkedSources() {
  const rows = getDb()
    .prepare(
      `SELECT listing_id, source, source_id, url, subject, status, price_native, currency, price_usd, price_byn,
              list_time, first_seen, last_seen, removed_at, last_change_at, changes_count, size_m2, plot_sotki,
              address, district
       FROM listing_sources ORDER BY id`,
    )
    .all();
  const map = new Map();
  for (const r of rows) {
    if (!map.has(r.listing_id)) map.set(r.listing_id, []);
    map.get(r.listing_id).push(r);
  }
  return map;
}

function getAllListingsForApi() {
  const rows = getDb()
    .prepare(
      `SELECT ${LIST_COLS}, CASE WHEN f.ad_id IS NULL THEN 0 ELSE 1 END AS is_favorite
       FROM listings l LEFT JOIN favorites f ON f.ad_id = l.ad_id`,
    )
    .all();
  const now = Date.now();
  const links = getAllLinkedSources();
  return rows.map((r) => {
    const item = decorateListing(r, now);
    const linked = links.get(r.ad_id);
    item.linked_sources = linked ? linked.map((s) => decorateLinkedSource(s, r.price_usd, now)) : [];
    return item;
  });
}

function applyListFilters(items, { settings, status, favoritesOnly, changed, newDays, type, text, source, priceMin, priceMax, respectFilters, respectGeography }) {
  const now = Date.now();
  const needle = (text || '').trim().toLowerCase();
  const sourceFilter = LISTING_SOURCES.includes(source) ? source : '';
  const minUsd = priceMin !== '' && priceMin != null && Number.isFinite(Number(priceMin)) ? Number(priceMin) : null;
  const maxUsd = priceMax !== '' && priceMax != null && Number.isFinite(Number(priceMax)) ? Number(priceMax) : null;
  return items.filter((l) => {
    if (favoritesOnly) {
      if (!l.is_favorite) return false;
    } else if (status !== 'all' && l.status !== status) {
      return false;
    }
    // Основная карточка принадлежит одной площадке; дубли с других площадок видны в её составе
    if (sourceFilter && l.source !== sourceFilter) return false;
    if (changed && !(l.changes_count > 0)) return false;
    if (newDays > 0 && now - Date.parse(l.first_seen) > newDays * DAY_MS) return false;
    if (type && String(l.house_type_code) !== String(type)) return false;
    if (minUsd != null && (l.price_usd == null || Number(l.price_usd) < minUsd)) return false;
    if (maxUsd != null && (l.price_usd == null || Number(l.price_usd) > maxUsd)) return false;
    // География из настроек действует всегда (кроме избранного); nofilters отключает только локальные фильтры
    if (respectGeography && !inGeography(l, settings)) return false;
    if (respectFilters && !matchesLocalFilters(l, settings)) return false;
    if (needle) {
      const hay = `${l.subject} ${l.district} ${l.region} ${l.address} ${l.house_type}`.toLowerCase();
      if (!hay.includes(needle)) return false;
    }
    return true;
  });
}

function sortListings(items, sort) {
  const arr = [...items];
  const num = (v) => (v === null || v === undefined ? Number.POSITIVE_INFINITY : v);
  const isPlot = PROFILE.metricField === 'plot_sotki';
  const perUnit = (x) => (isPlot ? x.price_per_sotka_usd : x.price_per_m2_usd);
  switch (sort) {
    case 'price_asc':
      arr.sort((a, b) => num(a.price_usd) - num(b.price_usd));
      break;
    case 'price_desc':
      arr.sort((a, b) => (b.price_usd ?? -1) - (a.price_usd ?? -1));
      break;
    case 'ppm_asc':
      arr.sort((a, b) => num(perUnit(a)) - num(perUnit(b)));
      break;
    case 'ppm_desc':
      arr.sort((a, b) => (perUnit(b) ?? -1) - (perUnit(a) ?? -1));
      break;
    case 'change_asc': // сильнее всего подешевели
      arr.sort((a, b) => (a.change_pct ?? Number.POSITIVE_INFINITY) - (b.change_pct ?? Number.POSITIVE_INFINITY));
      break;
    case 'change_desc': // сильнее всего подорожали
      arr.sort((a, b) => (b.change_pct ?? Number.NEGATIVE_INFINITY) - (a.change_pct ?? Number.NEGATIVE_INFINITY));
      break;
    case 'first_seen_desc':
      arr.sort((a, b) => String(b.first_seen).localeCompare(String(a.first_seen)));
      break;
    case 'size_desc':
      arr.sort((a, b) => (b[isPlot ? 'plot_sotki' : 'size_m2'] ?? -1) - (a[isPlot ? 'plot_sotki' : 'size_m2'] ?? -1));
      break;
    case 'newest':
    default:
      arr.sort((a, b) => String(b.list_time || '').localeCompare(String(a.list_time || '')));
  }
  return arr;
}

// Общая медиана по типу объекта (для домов — тип дома, для участков — диапазон площади)
function marketTypeKey(l) {
  if (PROFILE.hasHouseTypes) return String(l.house_type_code || '');
  const r = plotRangeOf(l.plot_sotki, PROFILE);
  return r ? r.code : '';
}

function marketStatsOf(list) {
  const prices = list.map((r) => r.price_usd).filter((v) => v > 0);
  const isPlot = PROFILE.metricField === 'plot_sotki';
  const per = list
    .filter((r) => r.price_usd > 0 && (isPlot ? r.plot_sotki >= 0.5 && r.plot_sotki <= 1000 : r.size_m2 >= 5 && r.size_m2 <= 2000))
    .map((r) => r.price_usd / (isPlot ? r.plot_sotki : r.size_m2));
  return { count: list.length, median_usd: round(median(prices)), median_usd_m2: round(median(per), 1) };
}

/** Добавляет к карточкам медиану рынка: город/район + тип (если мало объявлений — область + тип) */
function attachMarket(items, all, settings) {
  const active = all.filter((l) => l.status === 'active' && inGeography(l, settings));
  const areaGroups = new Map();
  const regionGroups = new Map();
  const push = (map, key, l) => {
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(l);
  };
  for (const l of active) {
    const t = marketTypeKey(l);
    if (l.area_code != null) push(areaGroups, `${l.region_code}:${l.area_code}:${t}`, l);
    push(regionGroups, `${l.region_code}::${t}`, l);
  }
  for (const l of items) {
    if (l.status !== 'active' || !(l.price_usd > 0)) continue;
    const t = marketTypeKey(l);
    const areaKey = l.area_code != null ? `${l.region_code}:${l.area_code}:${t}` : null;
    const useArea = !!areaKey && (areaGroups.get(areaKey) || []).length >= 5;
    const group = (useArea ? areaGroups.get(areaKey) : regionGroups.get(`${l.region_code}::${t}`)) || [];
    if (group.length < 3) continue;
    const st = marketStatsOf(group);
    if (!(st.median_usd > 0) && !(st.median_usd_m2 > 0)) continue;
    l.market = {
      scope: useArea ? 'area' : 'region',
      label: useArea ? l.district || l.region || '' : l.region || '',
      count: st.count,
      median_usd: st.median_usd,
      median_usd_m2: st.median_usd_m2,
    };
  }
}

function filterListingsForQuery(q) {
  const settings = getSettings();
  const favoritesOnly = q.get('favorites') === '1';
  const nofilters = q.get('nofilters') === '1';
  const status = q.get('status') || 'active';
  const respectFilters = !favoritesOnly && !nofilters;
  const all = getAllListingsForApi();
  let items = applyListFilters(all, {
    settings,
    status,
    favoritesOnly,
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
  return {
    total: items.length,
    offset,
    limit,
    items: items.slice(offset, offset + limit),
    filtersActive: respectFilters && hasLocalFilters(settings),
    filtersDescription: hasLocalFilters(settings) ? describeFilters(settings) : '',
    geographyLabel: geographyLabel(settings),
  };
}


function handleBackupDownload(res) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kufar-backup-'));
  const name = `kufar-tracker-${PROFILE.key}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.db`;
  const file = path.join(tmpDir, name);
  const sqlPath = file.replace(/'/g, "''");
  getDb().exec(`VACUUM INTO '${sqlPath}'`);
  const stat = fs.statSync(file);
  res.writeHead(200, {
    'Content-Type': 'application/octet-stream',
    'Content-Length': stat.size,
    'Content-Disposition': `attachment; filename="${name}"`,
    'Cache-Control': 'no-store',
  });
  const stream = fs.createReadStream(file);
  const cleanup = () => { try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {} };
  stream.on('close', cleanup);
  stream.on('error', cleanup);
  stream.pipe(res);
}
function handleExportListings(q) {
  const { items } = filterListingsForQuery(q);
  const header = [
    'id','площадка','статус','заголовок','тип','область','город/район','адрес',
    'цена_usd','цена_byn','цена_родная','валюта','цена_за_м2_или_сотку_usd',
    'площадь_м2','участок_соток','комнат','год','дата_подачи','дней_в_продаже',
    'первое_появление','последнее_обновление','снято','изменений_цены',
    'предыдущая_цена_до_снятия_usd','предыдущая_цена_до_снятия_родная','дата_снятия_предыдущая',
    'заметка','статус_пользователя','ссылка','есть_дубли','дубли'
  ];
  const rows = items.map((l) => {
    const linked = (l.linked_sources || []).map((s) => `${sourceLabelStatic(s.source)}:${s.url || s.source_id}`).join(' | ');
    return [
      l.ad_id,
      sourceLabelStatic(l.source),
      l.status === 'removed' ? 'снято/продано' : 'активно',
      l.subject || '',
      l.house_type || '',
      l.region || '',
      l.district || '',
      l.address || '',
      l.price_usd ?? '',
      l.price_byn ?? '',
      l.price_native ?? '',
      l.currency || '',
      l.price_per_m2_usd ?? '',
      l.size_m2 ?? '',
      l.plot_sotki ?? '',
      l.rooms ?? '',
      l.year_built ?? '',
      l.list_time || '',
      l.days_on_market ?? '',
      l.first_seen || '',
      l.last_seen || '',
      l.removed_at || '',
      l.changes_count ?? 0,
      l.prev_removed_price_usd ?? '',
      l.prev_removed_price_native ?? '',
      l.prev_removed_at || '',
      l.user_note || '',
      l.user_status || '',
      l.url || '',
      (l.linked_sources || []).some((s) => s.is_active) ? 'да' : '',
      linked,
    ];
  });
  const lines = [header, ...rows].map((row) => row.map(csvEscape).join(';')).join('\r\n');
  return lines;
}

function sourceLabelStatic(src) {
  const map = { kufar: 'Kufar', realt: 'Realt.by', irr: 'IRR.BY', domovita: 'Domovita.by', gohome: 'GoHome.by', realty: 'Realty.by' };
  return map[src] || src || 'Kufar';
}

function parseParams(json) {
  try {
    const p = JSON.parse(json || '[]');
    return Array.isArray(p) ? p : [];
  } catch {
    return [];
  }
}



function adIdForSource(source, sourceId) {
  const id = Number(sourceId);
  if (!Number.isFinite(id) || id <= 0) return null;
  if (source === 'realt') return realtAdId(id);
  if (source === 'irr') return irrAdId(id);
  if (source === 'domovita') return domovitaAdId(id);
  return null;
}

function normalizeDismissPair(aSource, aId, bSource, bId) {
  const a = { source: String(aSource || ''), id: Number(aId) };
  const b = { source: String(bSource || ''), id: Number(bId) };
  if (!a.source || !b.source || !Number.isFinite(a.id) || !Number.isFinite(b.id)) return null;
  const left = [a.source, a.id];
  const right = [b.source, b.id];
  const swap = left[0] > right[0] || (left[0] === right[0] && left[1] > right[1]);
  return swap ? { a: b, b: a } : { a, b };
}

function addDuplicateDismissal(sourceA, sourceIdA, sourceB, sourceIdB) {
  const p = normalizeDismissPair(sourceA, sourceIdA, sourceB, sourceIdB);
  if (!p) return;
  getDb().prepare(
    `INSERT INTO duplicate_dismissals (source_a, source_id_a, source_b, source_id_b, created_at)
     VALUES (?, ?, ?, ?, ?) ON CONFLICT(source_a, source_id_a, source_b, source_id_b) DO NOTHING`
  ).run(p.a.source, p.a.id, p.b.source, p.b.id, new Date().toISOString());
}

function isDuplicateDismissed(sourceA, sourceIdA, sourceB, sourceIdB) {
  const p = normalizeDismissPair(sourceA, sourceIdA, sourceB, sourceIdB);
  if (!p) return false;
  const row = getDb().prepare(
    'SELECT 1 AS x FROM duplicate_dismissals WHERE source_a = ? AND source_id_a = ? AND source_b = ? AND source_id_b = ?'
  ).get(p.a.source, p.a.id, p.b.source, p.b.id);
  return !!row;
}

function handleUnlinkDuplicate(adId, body) {
  const db = getDb();
  const source = String(body?.source || '').trim();
  const sourceId = Number(body?.source_id);
  if (!source || !Number.isFinite(sourceId)) throw new HttpError(400, '???????????? ???????? ?????');
  const main = db.prepare('SELECT * FROM listings WHERE ad_id = ?').get(adId);
  if (!main) throw new HttpError(404, '???????? ?????????? ?? ???????');
  const link = db.prepare('SELECT * FROM listing_sources WHERE listing_id = ? AND source = ? AND source_id = ?').get(adId, source, sourceId);
  if (!link) throw new HttpError(404, '????? ?? ??????');

  const newAdId = adIdForSource(source, sourceId);
  if (!newAdId) throw new HttpError(400, '?????? ??????????? ???? ???????? ?????????????');

  tx(() => {
    const exists = db.prepare('SELECT ad_id FROM listings WHERE ad_id = ? OR (source = ? AND source_id = ?)').get(newAdId, source, sourceId);
    const targetAdId = exists?.ad_id ? Number(exists.ad_id) : newAdId;
    if (!exists) {
      db.prepare(
        `INSERT INTO listings (
          ad_id, source, source_id, subject, url, category, house_type, house_type_code,
          price_byn, price_usd, price_native, currency, initial_price_byn, initial_price_usd, initial_price_native,
          region, region_code, area_code, district, address, rooms, size_m2, plot_sotki, year_built, walls, lat, lon,
          image_url, body_short, seller, company_ad, list_time, first_seen, last_seen, removed_at, status,
          last_change_at, changes_count, params_json, prev_removed_at, prev_removed_price_usd, prev_removed_price_byn,
          prev_removed_price_native, prev_removed_currency
        ) VALUES (
          ?, ?, ?, ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?, ?, ?, ?
        )`
      ).run(
        targetAdId, link.source, link.source_id, link.subject || '', link.url || '', link.category || '', link.house_type || '', link.house_type_code || '',
        link.price_byn ?? null, link.price_usd ?? null, link.price_native ?? null, link.currency || '', link.initial_price_byn ?? null, link.initial_price_usd ?? null, link.initial_price_native ?? null,
        link.region || '', link.region_code ?? null, link.area_code ?? null, link.district || '', link.address || '', '', link.size_m2 ?? null, link.plot_sotki ?? null, link.year_built ?? null, '', link.lat ?? null, link.lon ?? null,
        link.image_url ?? null, link.body_short || '', link.seller || '', link.company_ad ? 1 : 0, link.list_time ?? null, link.first_seen || new Date().toISOString(), link.last_seen || new Date().toISOString(), link.removed_at ?? null, link.status || 'active',
        link.last_change_at ?? null, link.changes_count || 0, link.params_json || '[]', link.prev_removed_at ?? null, link.prev_removed_price_usd ?? null, link.prev_removed_price_byn ?? null,
        link.prev_removed_price_native ?? null, link.prev_removed_currency || ''
      );
    } else {
      // ???? ???????? ??? ??????????, ?????? ????????????? ??????/???? ?? ?????
      db.prepare(`UPDATE listings SET status = ?, removed_at = ?, last_seen = ?, price_usd = ?, price_byn = ?, price_native = ?, currency = ?, url = COALESCE(NULLIF(?, ''), url)
                   WHERE ad_id = ?`)
        .run(link.status || 'active', link.removed_at ?? null, link.last_seen || new Date().toISOString(), link.price_usd ?? null, link.price_byn ?? null, link.price_native ?? null, link.currency || '', link.url || '', targetAdId);
    }

    // ????????? ???????/??????? ????? ????????? ?? ????????? ????????
    db.prepare('UPDATE events SET ad_id = ? WHERE ad_id = ? AND source = ? AND source_id = ?').run(targetAdId, adId, source, sourceId);
    db.prepare('UPDATE price_history SET ad_id = ? WHERE ad_id = ? AND source = ? AND source_id = ?').run(targetAdId, adId, source, sourceId);
    db.prepare('DELETE FROM listing_sources WHERE id = ?').run(link.id);

    // ?? ???? ????-??????? ??????? ???????
    addDuplicateDismissal(main.source || 'kufar', main.source_id ?? main.ad_id, source, sourceId);
  });

  return { ok: true, ad_id: adId, detached: { source, source_id: sourceId, ad_id: adIdForSource(source, sourceId) } };
}
function handleListingUserUpdate(adId, body) {
  const db = getDb();
  const row = db.prepare('SELECT ad_id FROM listings WHERE ad_id = ?').get(adId);
  if (!row) throw new HttpError(404, 'Объявление не найдено');
  const allowed = new Set(['', 'new', 'call', 'fit', 'no', 'later', 'hide']);
  const note = String(body?.note ?? '').slice(0, 2000);
  const status = String(body?.status ?? '').trim();
  if (!allowed.has(status)) throw new HttpError(400, 'Некорректный статус');
  db.prepare('UPDATE listings SET user_note = ?, user_status = ? WHERE ad_id = ?').run(note, status, adId);
  return { ok: true, ad_id: adId, user_note: note, user_status: status };
}
function handleListingDetail(adId) {
  const db = getDb();
  const row = db
    .prepare(
      `SELECT l.*, CASE WHEN f.ad_id IS NULL THEN 0 ELSE 1 END AS is_favorite
       FROM listings l LEFT JOIN favorites f ON f.ad_id = l.ad_id WHERE l.ad_id = ?`,
    )
    .get(adId);
  if (!row) throw new HttpError(404, 'Объявление не найдено');
  const now = Date.now();
  const params = parseParams(row.params_json);
  const linkRows = db.prepare('SELECT * FROM listing_sources WHERE listing_id = ? ORDER BY id').all(adId);
  const linkUrlByKey = new Map(linkRows.map((s) => [`${s.source}:${s.source_id}`, s.url]));
  const historyStmt = db.prepare(
    'SELECT ts, price_usd, price_byn, source, source_id FROM price_history WHERE ad_id = ? AND source = ? AND source_id = ? ORDER BY ts ASC',
  );
  const history = historyStmt.all(adId, row.source || 'kufar', row.source_id ?? adId);
  // Все события карточки (включая изменения цены на привязанных дублях)
  const events = db
    .prepare(
      `SELECT id, ts, type, ad_id, source, source_id, currency,
              old_price_usd, new_price_usd, old_price_byn, new_price_byn, old_price_native, new_price_native, message
       FROM events WHERE ad_id = ? ORDER BY ts DESC, id DESC LIMIT 100`,
    )
    .all(adId)
    .map((e) => {
      const src = e.source || 'kufar';
      const linkedUrl = linkUrlByKey.get(`${src}:${e.source_id}`);
      // Ссылка на событие: дубль с площадки → её URL; своя карточка внешней площадки → её URL; Kufar → re.kufar.by
      const url = linkedUrl || (src === 'kufar' ? `https://re.kufar.by/vi/${e.ad_id}` : row.url || '');
      return { ...e, source: src, url };
    });
  const sources = linkRows.map((s) => {
    const linked = decorateLinkedSource(s, row.price_usd, now);
    const detail = {
      ...linked,
      params: parseParams(s.params_json),
      body_short: s.body_short || '',
      image_url: s.image_url,
      seller: s.seller,
      match_score: s.match_score,
      match_dist: s.match_dist,
      match_meta: s.match_meta || '',
      history: historyStmt.all(adId, s.source, s.source_id),
      events: db
        .prepare(
          `SELECT id, ts, type, ad_id, source, source_id, currency,
                  old_price_usd, new_price_usd, old_price_byn, new_price_byn, old_price_native, new_price_native, message
           FROM events WHERE ad_id = ? AND source = ? AND source_id = ? ORDER BY ts DESC, id DESC LIMIT 100`,
        )
        .all(adId, s.source, s.source_id)
        .map((e) => ({ ...e, url: s.url })),
    };
    return detail;
  });
  return {
    listing: decorateListing(row),
    params,
    history,
    events,
    sources,
  };
}

// ---------------------------------------------------------------------------
// События
// ---------------------------------------------------------------------------

function handleEvents(q) {
  const settings = getSettings();
  const limit = Math.min(300, Math.max(1, Number(q.get('limit') || 60)));
  const offset = Math.max(0, Number(q.get('offset') || 0));
  const types = (q.get('types') || '').split(',').map((s) => s.trim()).filter(Boolean);
  const sources = (q.get('source') || q.get('sources') || '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => LISTING_SOURCES.includes(s));
  const favoritesOnly = q.get('favorites') === '1';
  const nofilters = q.get('nofilters') === '1';
  const respectFilters = !nofilters;

  // Фильтры применяем прямо в SQL, чтобы получать точное количество событий
  const where = [];
  const params = [];
  if (types.length) {
    where.push(`e.type IN (${types.map(() => '?').join(', ')})`);
    params.push(...types);
  }
  if (sources.length) {
    where.push(`COALESCE(e.source, 'kufar') IN (${sources.map(() => '?').join(', ')})`);
    params.push(...sources);
  }
  if (favoritesOnly) where.push('f.ad_id IS NOT NULL');
  // Диапазон дат: from / to в формате YYYY-MM-DD (включительно, по дате события)
  const from = String(q.get('from') || '').trim();
  const to = String(q.get('to') || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(from)) {
    where.push('substr(e.ts, 1, 10) >= ?');
    params.push(from);
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(to)) {
    where.push('substr(e.ts, 1, 10) <= ?');
    params.push(to);
  }

  // География из настроек действует всегда: выбранные области + города/районы
  const regions = settings.regions || [];
  if (regions.length) {
    const restricted = new Map(); // область → выбранные в ней города/районы
    for (const id of settings.areas || []) {
      const a = AREA_BY_ID.get(Number(id));
      if (!a || !regions.includes(a.regionCode)) continue;
      if (!restricted.has(a.regionCode)) restricted.set(a.regionCode, []);
      restricted.get(a.regionCode).push(a.id);
    }
    const geoParts = [];
    for (const rgn of regions) {
      const ids = restricted.get(rgn);
      if (ids && ids.length) {
        geoParts.push(`(l.region_code = ? AND l.area_code IN (${ids.map(() => '?').join(', ')}))`);
        params.push(rgn, ...ids);
      } else {
        geoParts.push('l.region_code = ?');
        params.push(rgn);
      }
    }
    where.push(`(${geoParts.join(' OR ')})`);
  }

  if (respectFilters) {
    if (PROFILE.hasHouseTypes && settings.houseTypes.length) {
      where.push(`l.house_type_code IN (${settings.houseTypes.map(() => '?').join(', ')})`);
      params.push(...settings.houseTypes.map(String));
    }
    const priceExpr = 'COALESCE(e.new_price_usd, e.old_price_usd)';
    if (settings.priceMinUsd != null || settings.priceMaxUsd != null) where.push(`${priceExpr} > 0`);
    if (settings.priceMinUsd != null) {
      where.push(`${priceExpr} >= ?`);
      params.push(settings.priceMinUsd);
    }
    if (settings.priceMaxUsd != null) {
      where.push(`${priceExpr} <= ?`);
      params.push(settings.priceMaxUsd);
    }
    if (PROFILE.hasHouseTypes && settings.sizeMin != null) {
      where.push('l.size_m2 >= ?');
      params.push(settings.sizeMin);
    }
    if (PROFILE.hasHouseTypes && settings.sizeMax != null) {
      where.push('l.size_m2 <= ?');
      params.push(settings.sizeMax);
    }
    if (settings.plotMin != null) {
      where.push('l.plot_sotki >= ?');
      params.push(settings.plotMin);
    }
    if (settings.plotMax != null) {
      where.push('l.plot_sotki <= ?');
      params.push(settings.plotMax);
    }
    if (settings.onlyPriceDown) {
      where.push(
        `COALESCE(
          CASE WHEN l.price_native IS NOT NULL AND l.initial_price_native IS NOT NULL THEN l.price_native < l.initial_price_native END,
          CASE WHEN l.price_usd IS NOT NULL AND l.initial_price_usd IS NOT NULL THEN l.price_usd < l.initial_price_usd END
        ) = 1`,
      );
    }
    if (settings.onlyOwner) where.push('COALESCE(l.company_ad, 0) = 0');
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  // ls — привязанный дубль с другой площадки (ссылка на Realt.by); для событий Kufar его нет
  const fromSql = `FROM events e JOIN listings l ON l.ad_id = e.ad_id LEFT JOIN favorites f ON f.ad_id = e.ad_id
    LEFT JOIN listing_sources ls ON ls.source = e.source AND ls.source_id = e.source_id ${whereSql}`;

  const db = getDb();
  const total = db.prepare(`SELECT COUNT(*) AS c ${fromSql}`).get(...params).c;
  const rows = db
    .prepare(
      `SELECT e.id, e.ts, e.type, e.ad_id, COALESCE(e.source, 'kufar') AS source, e.source_id, e.currency,
              e.old_price_usd, e.new_price_usd, e.old_price_byn, e.new_price_byn, e.old_price_native, e.new_price_native,
              e.message, e.notified, l.subject, l.house_type, l.house_type_code, l.size_m2, l.plot_sotki,
              l.district, l.region, l.region_code, l.area_code, l.image_url, l.url, l.status AS listing_status,
              l.currency AS listing_currency, ls.url AS linked_url, l.source AS listing_source,
              CASE WHEN f.ad_id IS NULL THEN 0 ELSE 1 END AS is_favorite
       ${fromSql}
       ORDER BY e.ts DESC, e.id DESC LIMIT ? OFFSET ?`,
    )
    .all(...params, limit, offset);

  const items = rows.map((r) => {
    // Процент изменения — в валюте события (нативная цена продавца: USD / BYN / EUR),
    // а base_price_usd остаётся в долларах для фильтров и сортировок.
    const cur = String(r.currency || r.listing_currency || '').toUpperCase();
    let oldV;
    let newV;
    if (r.old_price_native != null || r.new_price_native != null) {
      oldV = r.old_price_native;
      newV = r.new_price_native;
    } else if (cur === 'BYR' || cur === 'BYN') {
      oldV = r.old_price_byn;
      newV = r.new_price_byn;
    } else {
      oldV = r.old_price_usd;
      newV = r.new_price_usd;
    }
    const pct =
      oldV > 0 && newV != null && oldV !== newV ? Math.round(((newV - oldV) / oldV) * 1000) / 10 : null;
    const src = r.source || 'kufar';
    const url = r.linked_url || r.url || (src === 'kufar' ? `https://re.kufar.by/vi/${r.ad_id}` : '');
    const { linked_url, listing_currency, listing_source, ...rest } = r;
    return {
      ...rest,
      source: src,
      source_id: r.source_id ?? r.ad_id,
      currency: cur,
      url,
      change_pct: pct,
      base_price_usd: r.new_price_usd ?? r.old_price_usd,
    };
  });
  return { total, offset, limit, items };
}

// ---------------------------------------------------------------------------
// Рынок (сводка и динамика)
// ---------------------------------------------------------------------------

function parseScope(scope) {
  const s = scope || 'all';
  if (s === 'all') return { key: 'all', regionCode: null, areaCode: null };
  let m = /^rgn:(\d+)$/.exec(s);
  if (m && REGION_NAME[Number(m[1])]) return { key: s, regionCode: Number(m[1]), areaCode: null };
  m = /^ar:(\d+)$/.exec(s);
  if (m && AREA_BY_ID.has(Number(m[1]))) {
    return { key: s, regionCode: AREA_BY_ID.get(Number(m[1])).regionCode, areaCode: Number(m[1]) };
  }
  throw new HttpError(400, 'Неизвестный scope');
}

function scopeRows(scopeKey, status = 'active') {
  const { regionCode, areaCode } = parseScope(scopeKey);
  const settings = getSettings();
  const rows = getDb()
    .prepare(
      `SELECT ad_id, region_code, area_code, source, status, house_type_code, house_type, price_usd, price_byn, size_m2, plot_sotki, first_seen
       FROM listings WHERE status = ?`,
    )
    .all(status);
  if (areaCode !== null) return rows.filter((r) => r.area_code === areaCode);
  if (regionCode !== null) return rows.filter((r) => r.region_code === regionCode && inGeography(r, settings));
  return rows.filter((r) => inGeography(r, settings));
}

function activeRowsForScope(scopeKey) {
  return scopeRows(scopeKey, 'active');
}

/** Счётчики по площадкам в рамках scope: Kufar, Realt.by, IRR.BY, Domovita.by (свои карточки), дубли, всего, снятые */
function sourceStatsForScope(scopeKey, activeRows) {
  const removedRows = scopeRows(scopeKey, 'removed');
  const linkCounts = new Map(
    getDb()
      .prepare("SELECT listing_id, COUNT(*) AS c FROM listing_sources WHERE status = 'active' GROUP BY listing_id")
      .all()
      .map((r) => [r.listing_id, Number(r.c) || 0]),
  );
  const srcOf = (r) => r.source || 'kufar';
  const countBy = (rows, src) => rows.filter((r) => srcOf(r) === src).length;
  const countDupl = (r) => linkCounts.get(r.ad_id) || 0;
  const duplicatesKufar = activeRows.filter((r) => srcOf(r) === 'kufar').reduce((n, r) => n + countDupl(r), 0);
  const duplicatesExternal = activeRows.filter((r) => srcOf(r) !== 'kufar').reduce((n, r) => n + countDupl(r), 0);
  const dupCardsBySource = { kufar: 0, realt: 0, irr: 0, domovita: 0, gohome: 0, realty: 0 };
  for (const r of activeRows) {
    if (countDupl(r) > 0 && srcOf(r) in dupCardsBySource) dupCardsBySource[srcOf(r)]++;
  }
  return {
    kufar: countBy(activeRows, 'kufar'),
    realt: countBy(activeRows, 'realt'),
    irr: countBy(activeRows, 'irr'),
    domovita: countBy(activeRows, 'domovita'),
    gohome: countBy(activeRows, 'gohome'),
    realty: countBy(activeRows, 'realty'),
    total: activeRows.length,
    duplicates: duplicatesKufar + duplicatesExternal,
    duplicatesKufar,
    duplicatesExternal,
    duplicatesCards: activeRows.filter((r) => countDupl(r) > 0).length,
    duplicatesCardsKufar: dupCardsBySource.kufar,
    duplicatesCardsBySource: dupCardsBySource,
    removed: removedRows.length,
    removedKufar: countBy(removedRows, 'kufar'),
    removedRealt: countBy(removedRows, 'realt'),
    removedIrr: countBy(removedRows, 'irr'),
    removedDomovita: countBy(removedRows, 'domovita'),
    removedGohome: countBy(removedRows, 'gohome'),
    removedRealty: countBy(removedRows, 'realty'),
  };
}

function statsOf(list) {
  const prices = list.map((r) => r.price_usd).filter((v) => v > 0);
  const byn = list.map((r) => r.price_byn).filter((v) => v > 0);
  const isPlot = PROFILE.metricField === 'plot_sotki';
  // Для домов — $/м² (size_m2), для участков — $/сотка (plot_sotki); поля API те же
  const per = list
    .filter((r) => r.price_usd > 0 && (isPlot ? r.plot_sotki >= 0.5 && r.plot_sotki <= 1000 : r.size_m2 >= 5 && r.size_m2 <= 2000))
    .map((r) => r.price_usd / (isPlot ? r.plot_sotki : r.size_m2));
  return {
    count: list.length,
    median_usd: round(median(prices)),
    avg_usd: round(mean(prices)),
    p25_usd: round(quantile(prices, 0.25)),
    p75_usd: round(quantile(prices, 0.75)),
    median_usd_m2: round(median(per), 1),
    avg_usd_m2: round(mean(per), 1),
    median_byn: round(median(byn)),
  };
}

/** Варианты разбивки (селектор в динамике): типы домов или диапазоны площади участка */
function breakdownTypes() {
  if (PROFILE.breakdown === 'plotRanges') {
    return (PROFILE.plotRanges || []).map((r) => ({ code: r.code, name: r.name }));
  }
  return HOUSE_TYPES.map((t) => ({ ...t }));
}

function rowMatchesBreakdown(r, type) {
  if (PROFILE.breakdown === 'plotRanges') {
    const range = plotRangeOf(r.plot_sotki, PROFILE);
    return !!range && range.code === type.code;
  }
  return String(r.house_type_code) === String(type.code);
}

function handleMarketSummary(q) {
  const scopeKey = parseScope(q.get('scope') || 'all').key;
  const { regionCode, areaCode } = parseScope(scopeKey);
  const settings = getSettings();
  const rows = activeRowsForScope(scopeKey);
  const now = Date.now();

  const overall = statsOf(rows);
  const new24h = rows.filter((r) => now - Date.parse(r.first_seen) < DAY_MS).length;

  const types = breakdownTypes();
  const breakdown = types.map((t) => {
    const list = rows.filter((r) => rowMatchesBreakdown(r, t));
    const s = statsOf(list);
    return {
      code: t.code,
      name: t.name,
      count: s.count,
      share: overall.count ? Math.round((s.count / overall.count) * 1000) / 10 : 0,
      median_usd: s.median_usd,
      median_usd_m2: s.median_usd_m2,
    };
  }).filter((b) => b.count > 0);
  if (PROFILE.breakdown === 'plotRanges') {
    // Участки без указанной площади участка — отдельной строкой, чтобы сумма сходилась
    const noArea = rows.filter((r) => !plotRangeOf(r.plot_sotki, PROFILE));
    if (noArea.length) {
      const s = statsOf(noArea);
      breakdown.push({
        code: 'unknown',
        name: 'Площадь не указана',
        count: s.count,
        share: overall.count ? Math.round((s.count / overall.count) * 1000) / 10 : 0,
        median_usd: s.median_usd,
        median_usd_m2: s.median_usd_m2,
      });
    }
  }

  // Снижения цены за 7 дней в рамках scope (с учётом географии и локальных фильтров)
  const dropRows = getDb()
    .prepare(
      `SELECT l.region_code, l.area_code, l.house_type_code, l.price_usd, l.size_m2, l.plot_sotki
       FROM events e JOIN listings l ON l.ad_id = e.ad_id
       WHERE e.type = 'price_down' AND e.ts >= ?`,
    )
    .all(new Date(now - 7 * DAY_MS).toISOString());
  const drops7d = dropRows.filter((r) => {
    if (areaCode !== null) return r.area_code === areaCode && matchesSettingsFilters(r, settings);
    if (regionCode !== null) return r.region_code === regionCode && matchesSettingsFilters(r, settings);
    return matchesSettingsFilters(r, settings);
  }).length;

  // Переключатель географии: «всё отслеживаемое» + выбранные города/районы или целые области
  const regions = settings.regions || [];
  const multiRegion = regions.length > 1;
  const scopes = [{ key: 'all', label: geographyLabel(settings) }];
  for (const rgn of regions) {
    const areas = (settings.areas || [])
      .map((id) => AREA_BY_ID.get(Number(id)))
      .filter((a) => a && a.regionCode === rgn);
    if (areas.length) {
      for (const a of areas) scopes.push({ key: `ar:${a.id}`, label: areaLabel(a.id, { withRegion: multiRegion }) });
    } else {
      scopes.push({ key: `rgn:${rgn}`, label: REGION_NAME[rgn] });
    }
  }

  const lastSnap = getDb()
    .prepare("SELECT ts FROM market_snapshots WHERE scope = ? AND house_type = '' ORDER BY ts DESC LIMIT 1")
    .get(scopeKey);

  return {
    scope: scopeKey,
    generatedAt: new Date().toISOString(),
    overall,
    sources: sourceStatsForScope(scopeKey, rows),
    new24h,
    drops7d,
    breakdown,
    scopes,
    types,
    lastSnapshotAt: lastSnap ? lastSnap.ts : null,
  };
}

function localDayKey(iso) {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function handleMarketSeries(q) {
  const scopeKey = parseScope(q.get('scope') || 'all').key;
  const type = String(q.get('type') || '');
  if (type) {
    if (PROFILE.breakdown === 'plotRanges') {
      if (!(PROFILE.plotRanges || []).some((r) => r.code === type)) throw new HttpError(400, 'Неизвестный диапазон площади участка');
    } else if (!HOUSE_TYPE_NAME[type]) {
      throw new HttpError(400, 'Неизвестный тип дома');
    }
  }
  let rows = getDb()
    .prepare(
      `SELECT ts, active_count, median_usd, avg_usd, p25_usd, p75_usd, median_usd_m2, avg_usd_m2, median_byn
       FROM market_snapshots WHERE scope = ? AND house_type = ? ORDER BY ts ASC`,
    )
    .all(scopeKey, type);
  if (scopeKey === 'all') {
    // После смены географии старые снимки «all» относятся к другому набору объявлений — не смешиваем
    const changedAt = getMeta('geo_changed_at');
    if (changedAt) rows = rows.filter((r) => r.ts >= changedAt);
  }
  if (!rows.length) return { scope: scopeKey, type, mode: 'raw', points: [] };

  // Пока точек мало — показываем каждый снимок (видно динамику уже в первый день).
  // Когда история большая — оставляем по одному (последнему) снимку в день, чтобы график был читаемым.
  if (rows.length <= 60) {
    return { scope: scopeKey, type, mode: 'raw', points: rows.map((r) => ({ d: localDayKey(r.ts), ...r })) };
  }
  const byDay = new Map();
  for (const r of rows) byDay.set(localDayKey(r.ts), r);
  const points = [...byDay.entries()].map(([d, r]) => ({ d, ...r }));
  return { scope: scopeKey, type, mode: 'daily', points };
}

// ---------------------------------------------------------------------------
// Состояние, настройки, действия
// ---------------------------------------------------------------------------

/** Предупреждения о возможной поломке парсеров площадок (пишет сканер в meta) */
function getParseAlerts() {
  try {
    const arr = JSON.parse(getMeta('parse_alerts') || '[]');
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function handleState() {
  const db = getDb();
  const settings = getSettings();
  const now = Date.now();
  const all = getAllListingsForApi();
  // Счётчики для интерфейса — в пределах выбранной географии (область + города/районы)
  const geoAll = all.filter((l) => inGeography(l, settings));
  const active = geoAll.filter((l) => l.status === 'active');
  const matchingActive = active.filter((l) => matchesLocalFilters(l, settings));
  const new24h = matchingActive.filter((l) => now - Date.parse(l.first_seen) < DAY_MS).length;

  const dropRows = db
    .prepare(
      `SELECT l.region_code, l.area_code, l.house_type_code, l.price_usd, l.size_m2, l.plot_sotki,
              l.company_ad, l.currency, l.price_native, l.initial_price_native, l.initial_price_usd
       FROM events e JOIN listings l ON l.ad_id = e.ad_id
       WHERE e.type = 'price_down' AND e.ts >= ?`,
    )
    .all(new Date(now - 7 * DAY_MS).toISOString());
  const drops7d = dropRows.filter((r) => matchesSettingsFilters(r, settings)).length;

  const settingsForClient = { ...settings };
  // Карточки с активным дублем на другой площадке и из них — с отличающейся ценой
  const activeLinkedOf = (l) => (l.linked_sources || []).filter((s) => s.is_active);
  const withLinked = active.filter((l) => activeLinkedOf(l).length > 0);
  const priceDiff = withLinked.filter((l) => activeLinkedOf(l).some((s) => s.price_differs));
  const srcOf = (l) => l.source || 'kufar';
  const countSrc = (rows, src) => rows.filter((l) => srcOf(l) === src).length;
  const removedAll = geoAll.filter((l) => l.status !== 'active');
  const duplicatesActive = active.reduce((n, l) => n + activeLinkedOf(l).length, 0);
  // Дубли с Kufar (основная карточка Kufar) и между внешними площадками (основная — внешняя)
  const duplicatesKufar = active.filter((l) => srcOf(l) === 'kufar').reduce((n, l) => n + activeLinkedOf(l).length, 0);
  const duplicatesExternal = active.filter((l) => srcOf(l) !== 'kufar').reduce((n, l) => n + activeLinkedOf(l).length, 0);
  const duplicatesCardsKufar = active.filter((l) => srcOf(l) === 'kufar' && activeLinkedOf(l).length > 0).length;

  const sourceStatus = {};
  for (const src of ['kufar', 'realt', 'irr', 'domovita', 'gohome', 'realty']) {
    const row = db.prepare("SELECT MAX(last_seen) AS last_seen, SUM(CASE WHEN status='active' THEN 1 ELSE 0 END) AS active FROM listings WHERE source=?").get(src);
    const linkRow = db.prepare("SELECT MAX(last_seen) AS last_seen, SUM(CASE WHEN status='active' THEN 1 ELSE 0 END) AS active FROM listing_sources WHERE source=?").get(src);
    const lastSeen = [row?.last_seen, linkRow?.last_seen].filter(Boolean).sort().slice(-1)[0] || null;
    sourceStatus[src] = { lastSeen, activeListings: Number(row?.active || 0), activeLinks: Number(linkRow?.active || 0) };
  }

  return {
    profile: publicProfile(PROFILE),
    settings: settingsForClient,
    regions: REGIONS,
    areasByRegion: REGION_AREAS,
    houseTypes: HOUSE_TYPES,
    geographyLabel: geographyLabel(settings),
    scanning: isScanning(),
    progress: scanProgress(),
    lastScan: getLastScan(),
    parseAlerts: getParseAlerts(),
    sourceStatus,
    telegramStatus: getTelegramStatus(),
    backupStatus: getBackupStatus(),
    backupRunning: isBackupRunning(),
    filtersActive: hasLocalFilters(settings),
    filtersDescription: hasLocalFilters(settings) ? describeFilters(settings) : '',
    counts: {
      total: geoAll.length,
      totalInDb: all.length,
      active: active.length,
      kufar: countSrc(active, 'kufar'),
      realt: countSrc(active, 'realt'),
      irr: countSrc(active, 'irr'),
      domovita: countSrc(active, 'domovita'),
      gohome: countSrc(active, 'gohome'),
      realty: countSrc(active, 'realty'),
      duplicates: duplicatesActive,
      duplicatesKufar,
      duplicatesExternal,
      duplicatesCardsKufar,
      removed: removedAll.length,
      removedKufar: countSrc(removedAll, 'kufar'),
      removedRealt: countSrc(removedAll, 'realt'),
      removedIrr: countSrc(removedAll, 'irr'),
      removedDomovita: countSrc(removedAll, 'domovita'),
      removedGohome: countSrc(removedAll, 'gohome'),
      removedRealty: countSrc(removedAll, 'realty'),
      favorites: all.filter((l) => l.is_favorite).length,
      matchingActive: matchingActive.length,
      new24h,
      drops7d,
      withLinked: withLinked.length,
      priceDiff: priceDiff.length,
    },
    dataDir: path.dirname(DB_PATH),
    minIntervalMin: MIN_INTERVAL_MIN,
    maxIntervalMin: MAX_INTERVAL_MIN,
    serverTime: new Date().toISOString(),
  };
}

function validateSettingsPatch(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new HttpError(400, 'Ожидается объект настроек');
  const current = getSettings();
  const next = { ...current };

  if ('regions' in patch) {
    const arr = Array.isArray(patch.regions) ? [...new Set(patch.regions.map(Number))] : [];
    const valid = arr.filter((c) => REGION_NAME[c]);
    if (!valid.length) throw new HttpError(400, 'Выберите хотя бы одну область');
    next.regions = valid;
  }
  if ('areas' in patch) {
    if (!Array.isArray(patch.areas)) throw new HttpError(400, 'Список городов и районов должен быть массивом');
    const arr = [...new Set(patch.areas.map(Number))];
    const regionSet = new Set(next.regions);
    for (const id of arr) {
      const a = AREA_BY_ID.get(id);
      if (!a) throw new HttpError(400, `Неизвестный город или район (id ${id})`);
      if (!regionSet.has(a.regionCode)) {
        throw new HttpError(400, `Город или район «${a.name}» не относится к выбранной области`);
      }
    }
    next.areas = arr;
  }
  if ('houseTypes' in patch) {
    const arr = Array.isArray(patch.houseTypes) ? [...new Set(patch.houseTypes.map(String))] : [];
    next.houseTypes = PROFILE.hasHouseTypes ? arr.filter((c) => HOUSE_TYPE_NAME[c]) : [];
  }
  const numFields = ['priceMinUsd', 'priceMaxUsd', 'sizeMin', 'sizeMax', 'plotMin', 'plotMax'];
  for (const f of numFields) {
    if (f in patch) {
      const v = patch[f];
      if (v === null || v === '' || v === undefined) next[f] = null;
      else if (typeof v === 'number' && Number.isFinite(v) && v >= 0) next[f] = v;
      else throw new HttpError(400, `Некорректное значение поля ${f}`);
    }
  }
  const pairs = [
    ['priceMinUsd', 'priceMaxUsd', 'Мин. цена больше максимальной'],
    ...(PROFILE.hasHouseTypes ? [['sizeMin', 'sizeMax', 'Мин. площадь больше максимальной']] : []),
    [
      'plotMin',
      'plotMax',
      PROFILE.hasHouseTypes ? 'Мин. участок больше максимального' : 'Мин. площадь участка больше максимальной',
    ],
  ];
  for (const [a, b, msg] of pairs) {
    if (next[a] != null && next[b] != null && next[a] > next[b]) throw new HttpError(400, msg);
  }
  if ('scanIntervalMin' in patch) {
    const v = Number(patch.scanIntervalMin);
    if (!Number.isFinite(v) || v < MIN_INTERVAL_MIN || v > MAX_INTERVAL_MIN) {
      throw new HttpError(400, `Интервал сканирования: от ${MIN_INTERVAL_MIN} до ${MAX_INTERVAL_MIN} минут`);
    }
    next.scanIntervalMin = Math.round(v);
  }
  if ('telegramToken' in patch) next.telegramToken = String(patch.telegramToken || '').trim();
  if ('telegramChatId' in patch) next.telegramChatId = String(patch.telegramChatId || '').trim();
  if ('backupYandexToken' in patch) next.backupYandexToken = String(patch.backupYandexToken || '').trim();
  for (const flag of ['scanRealt', 'scanIrr', 'scanDomovita', 'scanGohome', 'scanRealty', 'onlyPriceDown', 'onlyOwner', 'backupEnabled', 'backupTelegram']) {
    if (flag in patch) {
      if (typeof patch[flag] !== 'boolean') throw new HttpError(400, `Поле ${flag} должно быть true или false`);
      next[flag] = patch[flag];
    }
  }
  if ('notify' in patch) next.notify = { ...current.notify, ...(patch.notify || {}) };

  return normalizeSettings(next);
}

async function handleTestTelegram(body) {
  const settings = getSettings();
  const token = String(body.token || settings.telegramToken || '').trim();
  const chatId = String(body.chatId || settings.telegramChatId || '').trim();
  if (!token || !chatId) return { ok: false, error: 'Укажите токен бота и chat_id' };
  try {
    await sendTelegram(token, chatId, `✅ <b>${PROFILE.tgTitle}</b>: тестовое сообщение. Уведомления подключены.`);
    setMeta('telegram_last', JSON.stringify({ ok: true, ts: new Date().toISOString(), error: null }));
    return { ok: true };
  } catch (err) {
    setMeta('telegram_last', JSON.stringify({ ok: false, ts: new Date().toISOString(), error: err.message }));
    return { ok: false, error: err.message };
  }
}

function dbFileSizes() {
  const sizes = { main: 0, wal: 0, shm: 0, total: 0 };
  for (const [key, suffix] of [['main', ''], ['wal', '-wal'], ['shm', '-shm']]) {
    try {
      sizes[key] = fs.statSync(DB_PATH + suffix).size;
    } catch {
      sizes[key] = 0;
    }
    sizes.total += sizes[key];
  }
  return sizes;
}

// Как страницы таблиц/индексов из dbstat относятся к группам данных, которые удаляет очистка областей
const DB_PAGE_GROUPS = [
  ['listings', (n) => n === 'listings' || n.startsWith('idx_listings_')],
  ['sources', (n) => n === 'listing_sources' || n.startsWith('idx_listing_sources_') || n.startsWith('sqlite_autoindex_listing_sources')],
  ['events', (n) => n === 'events' || n.startsWith('idx_events_')],
  ['history', (n) => n === 'price_history' || n.startsWith('idx_price_history_')],
  ['favorites', (n) => n === 'favorites' || n.startsWith('sqlite_autoindex_favorites')],
  ['snapshots', (n) => n === 'market_snapshots' || n.startsWith('idx_snapshots_')],
];

/** Байты по группам таблиц (dbstat); null, если виртуальная таблица dbstat недоступна */
function dbPageBytesByGroup(db) {
  const out = { listings: 0, sources: 0, events: 0, history: 0, favorites: 0, snapshots: 0, other: 0 };
  try {
    const rows = db.prepare('SELECT name, SUM(pgsize) AS bytes FROM dbstat GROUP BY name').all();
    for (const r of rows) {
      const name = String(r.name || '');
      const hit = DB_PAGE_GROUPS.find(([, test]) => test(name));
      out[hit ? hit[0] : 'other'] += Number(r.bytes) || 0;
    }
    return out;
  } catch {
    return null;
  }
}

// id города/района → код области (для сопоставления снимков рынка)
const AREA_REGION = new Map();
for (const [code, areas] of Object.entries(REGION_AREAS)) {
  for (const a of areas) AREA_REGION.set(Number(a.id), Number(code));
}

/** Сводка по базе: размеры файлов, данные по областям и оценка занимаемого/освобождаемого места */
function handleDbStats() {
  const db = getDb();
  const settings = getSettings();
  const sizes = dbFileSizes();
  const dataFileBytes = sizes.main + sizes.wal;
  const rows = db
    .prepare(
      `SELECT region_code AS code, COUNT(*) AS listings,
              SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS active,
              SUM(CASE WHEN status = 'removed' THEN 1 ELSE 0 END) AS removed,
              MAX(last_seen) AS last_seen
       FROM listings GROUP BY region_code`,
    )
    .all();
  const srcRows = db
    .prepare(
      `SELECT region_code AS code, COUNT(*) AS sources,
              SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS active,
              SUM(CASE WHEN status = 'removed' THEN 1 ELSE 0 END) AS removed,
              MAX(last_seen) AS last_seen
       FROM listing_sources GROUP BY region_code`,
    )
    .all();
  const evRows = db
    .prepare('SELECT l.region_code AS code, COUNT(*) AS c FROM events e JOIN listings l ON l.ad_id = e.ad_id GROUP BY l.region_code')
    .all();
  const histRows = db
    .prepare('SELECT l.region_code AS code, COUNT(*) AS c FROM price_history h JOIN listings l ON l.ad_id = h.ad_id GROUP BY l.region_code')
    .all();
  const favRows = db
    .prepare('SELECT l.region_code AS code, COUNT(*) AS c FROM favorites f JOIN listings l ON l.ad_id = f.ad_id GROUP BY l.region_code')
    .all();
  const snapRows = db.prepare('SELECT scope, COUNT(*) AS c FROM market_snapshots GROUP BY scope').all();
  const byCode = new Map(rows.map((r) => [Number(r.code), r]));
  const srcBy = new Map(srcRows.map((r) => [Number(r.code), r]));
  const evBy = new Map(evRows.map((r) => [Number(r.code), Number(r.c)]));
  const histBy = new Map(histRows.map((r) => [Number(r.code), Number(r.c)]));
  const favBy = new Map(favRows.map((r) => [Number(r.code), Number(r.c)]));
  const snapBy = new Map();
  let snapAll = 0;
  for (const s of snapRows) {
    const c = Number(s.c) || 0;
    const scope = String(s.scope || '');
    if (scope === 'all') {
      snapAll += c;
      continue;
    }
    let m = /^rgn:(\d+)$/.exec(scope);
    let code = m ? Number(m[1]) : null;
    if (!m) {
      m = /^ar:(\d+)$/.exec(scope);
      if (m) code = AREA_REGION.get(Number(m[1])) ?? null;
    }
    if (code) snapBy.set(code, (snapBy.get(code) || 0) + c);
  }

  const bytesByGroup = dbPageBytesByGroup(db);
  const trackedGroups = ['listings', 'sources', 'events', 'history', 'favorites', 'snapshots'];
  const trackedBytes = bytesByGroup ? trackedGroups.reduce((a, k) => a + bytesByGroup[k], 0) : 0;
  const totalDbBytes = bytesByGroup ? trackedBytes + bytesByGroup.other : 0;
  // Масштабируем «полезные» байты dbstat до размера файлов: так в оценку попадают и свободные страницы,
  // которые освободит VACUUM после удаления.
  const scale = bytesByGroup && totalDbBytes > 0 ? Math.max(1, dataFileBytes / totalDbBytes) : 1;

  const raw = REGIONS.map((r) => {
    const row = byCode.get(r.code);
    const sr = srcBy.get(r.code);
    const seen = [row?.last_seen, sr?.last_seen].filter(Boolean).sort();
    return {
      code: r.code,
      name: r.name,
      listings: row ? Number(row.listings) : 0,
      active: row ? Number(row.active) : 0,
      removed: row ? Number(row.removed) : 0,
      sources: sr ? Number(sr.sources) : 0,
      sourcesActive: sr ? Number(sr.active) : 0,
      sourcesRemoved: sr ? Number(sr.removed) : 0,
      events: evBy.get(r.code) || 0,
      history: histBy.get(r.code) || 0,
      favorites: favBy.get(r.code) || 0,
      snapshots: snapBy.get(r.code) || 0,
      lastSeen: seen.length ? seen[seen.length - 1] : null,
      current: settings.regions.includes(r.code),
    };
  });
  const totals = {
    listings: raw.reduce((a, r) => a + r.listings, 0),
    sources: raw.reduce((a, r) => a + r.sources, 0),
    events: raw.reduce((a, r) => a + r.events, 0),
    history: raw.reduce((a, r) => a + r.history, 0),
    favorites: raw.reduce((a, r) => a + r.favorites, 0),
    snapshots: raw.reduce((a, r) => a + r.snapshots, 0) + snapAll,
  };
  const share = (part, total) => (total > 0 ? part / total : 0);
  const regions = raw.map((r) => {
    let bytes;
    if (!bytesByGroup) {
      // Без dbstat — грубая оценка по доле объявлений (и привязанных дублей) области в файле базы
      bytes = Math.round(share(r.listings + r.sources, totals.listings + totals.sources) * dataFileBytes);
    } else {
      const regionSnap = r.snapshots + snapAll * share(r.listings, totals.listings);
      const tracked =
        bytesByGroup.listings * share(r.listings, totals.listings) +
        bytesByGroup.sources * share(r.sources, totals.sources) +
        bytesByGroup.events * share(r.events, totals.events) +
        bytesByGroup.history * share(r.history, totals.history) +
        bytesByGroup.favorites * share(r.favorites, totals.favorites) +
        bytesByGroup.snapshots * share(regionSnap, totals.snapshots);
      bytes = Math.round(Math.min(dataFileBytes, tracked * scale));
    }
    return { ...r, bytes };
  });
  return {
    sizes,
    totalListings: totals.listings,
    totalSources: totals.sources,
    regions,
  };
}

/** Удаление из базы данных выбранных областей (объявления, история, события, избранное, снимки рынка) */
function handleDbPurge(body) {
  if (isScanning()) throw new HttpError(409, 'Идёт сканирование — дождитесь его окончания и повторите');
  if (!body || !Array.isArray(body.regions)) throw new HttpError(400, 'Укажите список областей для удаления');
  const raw = [...new Set(body.regions.map(Number))];
  if (!raw.length) throw new HttpError(400, 'Выберите хотя бы одну область');
  if (raw.some((c) => !REGION_NAME[c])) throw new HttpError(400, 'Неизвестная область');
  const codes = raw.sort((a, b) => a - b);

  const db = getDb();
  const sizeBefore = dbFileSizes().total;
  const ph = codes.map(() => '?').join(', ');
  const sub = `SELECT ad_id FROM listings WHERE region_code IN (${ph})`;
  const scopeKeys = [];
  for (const c of codes) {
    scopeKeys.push(`rgn:${c}`);
    for (const a of REGION_AREAS[c] || []) scopeKeys.push(`ar:${a.id}`);
  }
  const snapPh = scopeKeys.map(() => '?').join(', ');

  const deleted = tx(() => {
    const favorites = Number(db.prepare(`DELETE FROM favorites WHERE ad_id IN (${sub})`).run(...codes).changes);
    const history = Number(db.prepare(`DELETE FROM price_history WHERE ad_id IN (${sub})`).run(...codes).changes);
    const events = Number(db.prepare(`DELETE FROM events WHERE ad_id IN (${sub})`).run(...codes).changes);
    const sources = Number(
      db
        .prepare(`DELETE FROM listing_sources WHERE region_code IN (${ph}) OR listing_id IN (${sub})`)
        .run(...codes, ...codes).changes,
    );
    const snapshots = Number(
      db.prepare(`DELETE FROM market_snapshots WHERE scope IN (${snapPh})`).run(...scopeKeys).changes,
    );
    const listings = Number(db.prepare(`DELETE FROM listings WHERE region_code IN (${ph})`).run(...codes).changes);
    return { listings, sources, favorites, history, events, snapshots };
  });

  // Сжимаем файл базы после удаления
  try {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    db.exec('VACUUM');
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  } catch (err) {
    console.error('[purge] не удалось сжать базу:', err?.message || err);
  }
  const sizeAfter = dbFileSizes().total;

  // Если удалили данные отслеживаемой сейчас области — старые снимки «all» больше не актуальны
  const settings = getSettings();
  if (codes.some((c) => settings.regions.includes(c))) setMeta('geo_changed_at', new Date().toISOString());

  return { ok: true, regions: codes, deleted, sizeBefore, sizeAfter };
}

// ---------------------------------------------------------------------------
// HTTP-сервер
// ---------------------------------------------------------------------------

/** Аккуратная остановка сервера (вызывается из /api/desktop/shutdown) */
let shutdownHook = null;

/**
 * Файл с фактическим портом движка в папке данных профиля.
 * Нужен переключателю «Дома ↔ Участки»: лаунчер может занять не базовый порт, а следующий свободный.
 */
function writeRuntimeInfo() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(
      path.join(DATA_DIR, 'runtime.json'),
      JSON.stringify({ profile: PROFILE.key, port: PORT, pid: process.pid, startedAt: new Date().toISOString() }),
      'utf8',
    );
  } catch {
    /* необязательный служебный файл */
  }
}

/** Порт, на котором сейчас работает второй профиль (из его runtime.json, иначе порт по умолчанию) */
function otherProfilePort(other) {
  let port = other.port;
  try {
    const file = path.join(ROOT, other.dataDir, 'runtime.json');
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    const p = Number(j.port);
    if (j.profile === other.key && Number.isInteger(p) && p > 0 && p < 65536) port = p;
  } catch {
    /* файла нет — используем порт по умолчанию */
  }
  return port;
}

let otherStatusCache = { at: 0, data: null };

/** Запущен ли второй трекер (дома / участки) и по какому адресу его открыть */
async function handleOtherStatus() {
  const other = otherProfile(PROFILE);
  const defaultPort = other.port;
  if (otherStatusCache.data && Date.now() - otherStatusCache.at < 1500) return otherStatusCache.data;
  // Сначала пробуем порт из runtime.json второго профиля, затем базовый порт (на случай устаревшего файла)
  const candidates = [...new Set([otherProfilePort(other), other.port])];
  let running = false;
  let port = candidates[0];
  for (const p of candidates) {
    try {
      const res = await fetch(`http://127.0.0.1:${p}/api/state`, { signal: AbortSignal.timeout(1200) });
      if (!res.ok) continue;
      const st = await res.json();
      if (st?.profile?.key === other.key) {
        running = true;
        port = p;
        break;
      }
    } catch {
      /* порт не отвечает — пробуем следующий */
    }
  }
  if (!running) port = other.port;
  const data = {
    running,
    key: other.key,
    title: other.title,
    label: other.switchLabel,
    logo: other.logo,
    exe: other.exeName,
    port,
    defaultPort,
    url: `http://127.0.0.1:${port}/`,
  };
  otherStatusCache = { at: Date.now(), data };
  return data;
}

async function handleApi(req, res, url) {
  const { pathname } = url;
  const q = url.searchParams;
  const method = req.method || 'GET';

  if (method === 'GET' && pathname === '/api/state') return sendJson(res, 200, handleState());
  if (method === 'GET' && pathname === '/api/other-status') return sendJson(res, 200, await handleOtherStatus());
  if (method === 'GET' && pathname === '/api/scan/status') {
    return sendJson(res, 200, {
      scanning: isScanning(),
      progress: scanProgress(),
      lastScan: getLastScan(),
      parseAlerts: getParseAlerts(),
    });
  }
  if (method === 'POST' && pathname === '/api/scan') {
    const r = startScan({ trigger: 'manual' });
    return sendJson(res, 200, r.started ? { started: true } : { started: false, busy: true, message: 'Сканирование уже выполняется' });
  }
  if (method === 'GET' && pathname === '/api/listings') return sendJson(res, 200, handleListListings(q));
  if (method === 'GET' && pathname === '/api/backup/download') return handleBackupDownload(res);
  if (method === 'GET' && pathname === '/api/export.csv') {
    const csv = handleExportListings(q);
    return sendCsv(res, `kufar-tracker-${PROFILE.key}-${new Date().toISOString().slice(0, 10)}.csv`, csv);
  }
  const detailMatch = /^\/api\/listings\/(\d+)$/.exec(pathname);
  if (method === 'GET' && detailMatch) return sendJson(res, 200, handleListingDetail(Number(detailMatch[1])));
  const userMatch = /^\/api\/listings\/(\d+)\/user$/.exec(pathname);
  if ((method === 'POST' || method === 'PUT') && userMatch) {
    const body = await readJsonBody(req);
    return sendJson(res, 200, handleListingUserUpdate(Number(userMatch[1]), body));
  }
  const unlinkMatch = /^\/api\/listings\/(\d+)\/unlink-duplicate$/.exec(pathname);
  if (method === 'POST' && unlinkMatch) {
    const body = await readJsonBody(req);
    return sendJson(res, 200, handleUnlinkDuplicate(Number(unlinkMatch[1]), body));
  }
  if (method === 'GET' && pathname === '/api/events') return sendJson(res, 200, handleEvents(q));
  if (method === 'GET' && pathname === '/api/market/summary') return sendJson(res, 200, handleMarketSummary(q));
  if (method === 'GET' && pathname === '/api/market/series') return sendJson(res, 200, handleMarketSeries(q));

  const favMatch = /^\/api\/favorites\/(\d+)$/.exec(pathname);
  if (favMatch && (method === 'POST' || method === 'DELETE')) {
    const adId = Number(favMatch[1]);
    const exists = getDb().prepare('SELECT 1 AS x FROM listings WHERE ad_id = ?').get(adId);
    if (!exists) throw new HttpError(404, 'Объявление не найдено');
    const fav = method === 'POST' ? toggleFavorite(adId, true) : toggleFavorite(adId, false);
    return sendJson(res, 200, { ad_id: adId, is_favorite: fav });
  }

  if (method === 'GET' && pathname === '/api/settings') return sendJson(res, 200, { settings: getSettings() });
  if (method === 'PUT' && pathname === '/api/settings') {
    const body = await readJsonBody(req);
    const prev = getSettings();
    const validated = validateSettingsPatch(body);
    const saved = saveSettings(validated);
    const geoChanged =
      JSON.stringify(prev.regions) !== JSON.stringify(saved.regions) ||
      JSON.stringify(prev.areas) !== JSON.stringify(saved.areas);
    if (geoChanged) setMeta('geo_changed_at', new Date().toISOString());
    return sendJson(res, 200, { settings: saved });
  }
  if (method === 'POST' && pathname === '/api/test-telegram') {
    const body = await readJsonBody(req);
    return sendJson(res, 200, await handleTestTelegram(body));
  }
  if (method === 'POST' && pathname === '/api/backup/now') {
    const body = await readJsonBody(req);
    return sendJson(res, 200, await runBackup({ manual: true, token: body.token, telegram: body.telegram }));
  }
  if (method === 'GET' && pathname === '/api/db/stats') return sendJson(res, 200, handleDbStats());
  if (method === 'POST' && pathname === '/api/db/purge') {
    const body = await readJsonBody(req);
    return sendJson(res, 200, handleDbPurge(body));
  }
  if (method === 'POST' && pathname === '/api/desktop/shutdown') {
    // Останавливать движок может только приложение-лаунчер (оно знает токен из переменной окружения)
    const expected = process.env.KUFAR_DESKTOP_TOKEN || '';
    if (!expected || req.headers['x-desktop-token'] !== expected) throw new HttpError(403, 'Доступ запрещён');
    sendJson(res, 200, { ok: true });
    if (shutdownHook) setTimeout(shutdownHook, 120);
    return;
  }

  throw new HttpError(404, 'Не найдено');
}

const escHtmlText = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

/** Переключатель профилей «Дома ↔ Участки» в шапке: текущий профиль активен, второй — ссылка */
function profileSwitchHtml() {
  const other = otherProfile(PROFILE);
  const active = `<span class="profile-switch-item active" aria-current="page" title="${escHtmlText(PROFILE.title)}">${PROFILE.logo} ${escHtmlText(PROFILE.switchLabel)}</span>`;
  const link =
    `<a class="profile-switch-item" href="http://127.0.0.1:${other.port}/" data-switch-key="${escHtmlText(other.key)}" title="Перейти в ${escHtmlText(other.title)}">${other.logo} ${escHtmlText(other.switchLabel)}</a>`;
  return `<div class="profile-switch" id="profile-switch" role="navigation" aria-label="Переключить трекер">${active}${link}</div>`;
}

/** Подставляет название, логотип, подпись и переключатель профиля в index.html */
function injectProfileHtml(html) {
  const map = {
    '%PROFILE_TITLE%': escHtmlText(PROFILE.title),
    '%PROFILE_BRAND%': escHtmlText(PROFILE.brandName),
    '%PROFILE_SUB%': escHtmlText(PROFILE.brandSub),
    '%PROFILE_LOGO_ENC%': encodeURIComponent(PROFILE.logo),
    '%PROFILE_LOGO%': PROFILE.logo,
    '%PROFILE_SWITCH%': profileSwitchHtml(),
  };
  return html.replace(/%PROFILE_(?:TITLE|BRAND|SUB|LOGO_ENC|LOGO|SWITCH)%/g, (m) => map[m] ?? m);
}

function serveStatic(req, res, url) {
  let rel = decodeURIComponent(url.pathname);
  if (rel === '/') rel = '/index.html';
  const filePath = path.resolve(PUBLIC_DIR, '.' + rel);
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Не найдено');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    if (ext === '.html') {
      res.end(Buffer.from(injectProfileHtml(data.toString('utf8')), 'utf8'));
    } else {
      res.end(data);
    }
  });
}

export function createAppServer() {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    try {
      if (url.pathname.startsWith('/api/')) {
        await handleApi(req, res, url);
      } else {
        serveStatic(req, res, url);
      }
    } catch (err) {
      if (res.headersSent) {
        res.end();
        return;
      }
      if (err instanceof HttpError) {
        sendJson(res, err.status, { error: err.message });
      } else {
        console.error('[server]', err);
        sendJson(res, 500, { error: 'Внутренняя ошибка сервера: ' + (err?.message || err) });
      }
    }
  });
}

export function startServer() {
  const server = createAppServer();

  // Планировщик: проверяем раз в 15 секунд, не пора ли сканировать
  let schedulerTimer = null;
  let stopping = false;
  const tick = () => {
    if (stopping) return;
    try {
      maybeStartScheduledScan();
    } catch (err) {
      console.error('[scheduler]', err?.message || err);
    }
    // Ежедневный архив базы в облако (не во время сканирования)
    if (!isScanning()) {
      maybeRunDailyBackup().catch((err) => console.error('[backup]', err?.message || err));
    }
    schedulerTimer = setTimeout(tick, 15000);
    if (typeof schedulerTimer.unref === 'function') schedulerTimer.unref();
  };

  let exited = false;
  const finishShutdown = () => {
    if (exited) return;
    exited = true;
    if (schedulerTimer) clearTimeout(schedulerTimer);
    closeDb();
    process.exit(0);
  };
  shutdownHook = () => {
    if (stopping) return;
    stopping = true;
    if (schedulerTimer) clearTimeout(schedulerTimer);
    try {
      server.close(finishShutdown);
    } catch {
      /* ignore */
    }
    // Если открытые соединения не дают серверу закрыться — всё равно завершаемся
    const force = setTimeout(finishShutdown, 1500);
    if (typeof force.unref === 'function') force.unref();
  };

  server.listen(PORT, HOST, () => {
    writeRuntimeInfo();
    const settings = getSettings();
    console.log(`\n  ${PROFILE.logo} ${PROFILE.title} запущен: http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`);
    console.log(`  📁 База данных: ${DB_PATH}`);
    console.log(
      `  ⏱  Автосканирование каждые ${settings.scanIntervalMin} мин; география: ${geographyLabel(settings)}`,
    );
    console.log('  Остановить: Ctrl+C\n');
    setTimeout(tick, 1200);
  });

  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`Порт ${PORT} уже занят. Возможно, приложение уже запущено: http://localhost:${PORT}`);
    } else {
      console.error('Ошибка сервера:', err.message);
    }
    process.exitCode = 1;
  });

  return server;
}
