import { getDb, tx, getSettings, getMeta, setMeta, getLastScan } from './db.js';
import { PROFILE } from './config.js';
import { plotRangeOf } from './profiles.js';
import { fetchScopeAds, normalizeAd } from './kufar.js';
import { buildSnapshot } from './stats.js';
import { notifyTelegram, sendTelegram, escHtml, formatEventsMessage } from './notify.js';
import { matchesSettingsFilters } from './filters.js';
import { REGION_NAME, selectedAreasOfRegion } from './locations.js';
import {
  fetchRealtScope,
  buildRealtFetchGroups,
  normalizeRealt,
  mapRealtGeo,
  makeKufarIndexItem,
  makeExternalIndexItem,
  matchExternalItems,
  findKufarDuplicate,
  findRealtDuplicate,
  findExternalDuplicate,
  matchMeta,
} from './realt.js';
import { buildIrrTasks, normalizeIrr, irrKindAllowed } from './irr.js';
import { buildDomovitaTasks, normalizeDomovitaHouse, normalizeDomovitaHtml } from './domovita.js';
import { buildGohomeTasks, normalizeGohome } from './gohome.js';
import { buildRealtyTasks, normalizeRealty } from './realty.js';
import { geoInSettings } from './geo.js';
import { getUsdRate } from './rates.js';

// Подписи внешних площадок (для событий, уведомлений и прогресса)
const SOURCE_LABEL = { realt: 'Realt.by', irr: 'IRR.BY', domovita: 'Domovita.by', gohome: 'GoHome.by', realty: 'Realty.by' };
const EXTERNAL_SOURCES = ['realt', 'irr', 'domovita', 'gohome', 'realty'];

const REGION_CONCURRENCY = 2;
const LOCK_STALE_MS = 20 * 60 * 1000;

/**
 * Во что превращается география из настроек:
 *   область без выбранных городов/районов → один запрос по всей области (rgn);
 *   область с выбранными городами/районами → отдельный запрос по каждому (rgn + ar).
 */
export function buildScanTargets(settings) {
  const targets = [];
  const regions = [...new Set(settings.regions || [])].sort((a, b) => a - b);
  for (const rgn of regions) {
    const areas = selectedAreasOfRegion(settings, rgn);
    if (areas.length) {
      for (const a of areas) {
        targets.push({ rgn, ar: a.id, scope: `ar:${a.id}`, label: a.name, regionName: REGION_NAME[rgn] });
      }
    } else {
      targets.push({ rgn, ar: null, scope: `rgn:${rgn}`, label: REGION_NAME[rgn], regionName: REGION_NAME[rgn] });
    }
  }
  return targets;
}

/** Относится ли объявление к просканированной в этом запуске географии */
function inScanTargets(row, targetsByRegion) {
  const list = targetsByRegion.get(Number(row.region_code));
  if (!list) return false;
  if (list.includes(null)) return true; // сканировалась вся область
  return row.area_code != null && list.includes(Number(row.area_code));
}

let activeScan = null;

export function isScanning() {
  return !!activeScan;
}

export function scanProgress() {
  return activeScan ? { ...activeScan.progress } : null;
}

const fmtUsd = (n) => (n === null || n === undefined ? '—' : `${Math.round(n).toLocaleString('ru-RU')} $`);
const fmtByn = (n) => (n === null || n === undefined ? '—' : `${Math.round(n).toLocaleString('ru-RU')} Br`);
const fmtEur = (n) => (n === null || n === undefined ? '—' : `${Math.round(n).toLocaleString('ru-RU')} €`);
const fmtNativeMoney = (n, currency) => {
  if (n === null || n === undefined) return '—';
  const c = String(currency || '').toUpperCase();
  if (c === 'USD') return fmtUsd(n);
  if (c === 'EUR') return fmtEur(n);
  if (c === 'BYR' || c === 'BYN') return fmtByn(n);
  return `${Math.round(n).toLocaleString('ru-RU')}`;
};
const fmtPct = (oldV, newV) => {
  if (!oldV || newV === null || newV === undefined || oldV === newV) return '';
  const pct = ((newV - oldV) / oldV) * 100;
  return ` (${pct > 0 ? '+' : '−'}${Math.abs(pct).toFixed(1)}%)`;
};

const dirOf = (oldV, newV) => {
  if (oldV == null || newV == null || !(oldV > 0) || oldV === newV) return null;
  return newV > oldV ? 'price_up' : 'price_down';
};

function isMeaningfulPriceChange(unit, oldV, newV, minUsd = 100, minByn = 300) {
  if (oldV == null || newV == null) return false;
  const delta = Math.abs(Number(newV) - Number(oldV));
  if (!Number.isFinite(delta) || delta <= 0) return false;
  const u = String(unit || '').toUpperCase();
  const usdThr = Number.isFinite(Number(minUsd)) && Number(minUsd) >= 0 ? Number(minUsd) : 100;
  const bynThr = Number.isFinite(Number(minByn)) && Number(minByn) >= 0 ? Number(minByn) : 300;
  if (u === 'USD') return delta >= usdThr;
  if (u === 'BYN' || u === 'BYR') return delta >= bynThr;
  if (u === 'EUR') return delta >= usdThr;
  // unknown currency: require at least $100-equivalent-ish fallback
  return delta >= usdThr;
}

/**
 * Валюта, в которой продавец указал цену: Kufar отдаёт и «родную» цену, и пересчёт в другую валюту
 * по курсу на момент запроса. У USD-объявлений от курса меняется price_byn, у BYR-объявлений — price_usd,
 * поэтому сравнивать цену нужно только в валюте объявления, иначе колебания курса выглядят как изменение цены.
 */
function nativeCurrency(currency) {
  const c = String(currency || '').toUpperCase();
  if (c === 'BYR' || c === 'BYN') return 'byn';
  if (c === 'USD') return 'usd';
  return null; // EUR и прочее: исходной цены в этой валюте Kufar в ответе не присылает
}

/**
 * Определяет реальное изменение цены объявления Kufar.
 * Возвращает { dir: 'price_up'|'price_down', unit: 'usd'|'byn', oldV, newV } или null,
 * если цена в валюте продавца не менялась (например, изменился только курс пересчёта).
 */
export function detectPriceChange(ex, n, minUsd = 100, minByn = 300) {
  const usd = dirOf(ex.price_usd, n.price_usd);
  const byn = dirOf(ex.price_byn, n.price_byn);
  const cur = nativeCurrency(n.currency);
  const sameCurrency = String(ex.currency || '').toUpperCase() === String(n.currency || '').toUpperCase();

  if (sameCurrency && cur === 'usd') {
    return (usd && isMeaningfulPriceChange('USD', ex.price_usd, n.price_usd, minUsd, minByn)) ? { dir: usd, unit: 'usd', oldV: ex.price_usd, newV: n.price_usd } : null;
  }
  if (sameCurrency && cur === 'byn') {
    return (byn && isMeaningfulPriceChange('BYN', ex.price_byn, n.price_byn, minUsd, minByn)) ? { dir: byn, unit: 'byn', oldV: ex.price_byn, newV: n.price_byn } : null;
  }
  // EUR или смена валюты: родной цены в ответе Kufar нет — засчитываем изменение, только если
  // пересчёты в USD и BYN изменились в одну и ту же сторону (иначе это разница курсов).
  if (usd && usd === byn && isMeaningfulPriceChange('USD', ex.price_usd, n.price_usd, minUsd, minByn)) return { dir: usd, unit: 'usd', oldV: ex.price_usd, newV: n.price_usd };
  return null;
}

/**
 * Изменение цены объявления внешней площадки (Realt.by, irr.by, domovita.by) — в родной валюте
 * продавца (USD, BYN, EUR). Возвращает { dir, currency, oldNative, newNative, oldUsd, newUsd, oldByn, newByn } или null.
 */
export function detectRealtPriceChange(ex, n, minUsd = 100, minByn = 300) {
  const oldCur = String(ex.currency || '').toUpperCase();
  const newCur = String(n.currency || '').toUpperCase();
  const oldNative = ex.price_native != null ? Number(ex.price_native) : null;
  const newNative = n.price_native != null ? Number(n.price_native) : null;
  if (oldCur && oldCur === newCur && oldNative > 0 && newNative > 0) {
    if (oldNative === newNative) return null;
    if (!isMeaningfulPriceChange(newCur, oldNative, newNative, minUsd, minByn)) return null;
    return {
      dir: newNative > oldNative ? 'price_up' : 'price_down',
      currency: newCur,
      oldNative,
      newNative,
      oldUsd: ex.price_usd,
      newUsd: n.price_usd,
      oldByn: ex.price_byn,
      newByn: n.price_byn,
    };
  }
  // Смена валюты: цены на площадках пересчитываются по курсу, поэтому изменение засчитываем,
  // только если пересчёты в USD и BYN изменились в одну сторону. Показываем сумму в долларах.
  const usd = dirOf(ex.price_usd, n.price_usd);
  const byn = dirOf(ex.price_byn, n.price_byn);
  if (usd && usd === byn && isMeaningfulPriceChange('USD', ex.price_usd, n.price_usd, minUsd, minByn)) {
    return {
      dir: usd,
      currency: 'USD',
      oldNative: ex.price_usd,
      newNative: n.price_usd,
      oldUsd: ex.price_usd,
      newUsd: n.price_usd,
      oldByn: ex.price_byn,
      newByn: n.price_byn,
    };
  }
  return null;
}

function buildPriceMessage(change) {
  const verb = change.dir === 'price_up' ? 'Цена повышена' : 'Цена снижена';
  if (change.unit === 'byn') {
    return `${verb}: ${fmtByn(change.oldV)} → ${fmtByn(change.newV)}${fmtPct(change.oldV, change.newV)}`;
  }
  return `${verb}: ${fmtUsd(change.oldV)} → ${fmtUsd(change.newV)}${fmtPct(change.oldV, change.newV)}`;
}

function buildSourcePriceMessage(change, source) {
  const verb = change.dir === 'price_up' ? 'повышена' : 'снижена';
  const label = SOURCE_LABEL[source] || source;
  return `На ${label} цена ${verb}: ${fmtNativeMoney(change.oldNative, change.currency)} → ${fmtNativeMoney(change.newNative, change.currency)}${fmtPct(change.oldNative, change.newNative)}`;
}

const priceLabel = (row) =>
  row.price_native != null && Number(row.price_native) > 0 ? fmtNativeMoney(row.price_native, row.currency) : fmtUsd(row.price_usd);

/** Родная цена из строки БД (если price_native не заполнена — по валюте объявления) */
const nativeOfRow = (row) => {
  if (row.price_native != null) return Number(row.price_native);
  const c = String(row.currency || '').toUpperCase();
  if (c === 'USD') return row.price_usd;
  if (c === 'BYR' || c === 'BYN') return row.price_byn;
  return null;
};

function normKufarAd(ad, rgnCode) {
  const n = normalizeAd(ad, rgnCode);
  n.source = 'kufar';
  n.source_id = n.ad_id;
  const cur = String(n.currency || '').toUpperCase();
  n.price_native = cur === 'USD' ? n.price_usd : cur === 'BYR' || cur === 'BYN' ? n.price_byn : null;
  return n;
}

// ---------------------------------------------------------------------------
// Списки колонок для вставки/обновления (единый порядок значений в массивах ниже)
// ---------------------------------------------------------------------------

const LISTING_INSERT_COLS = [
  'ad_id', 'source', 'source_id', 'initial_price_native', 'initial_price_byn', 'initial_price_usd',
  'first_seen', 'last_seen', 'status', 'last_change_at', 'changes_count',
  'subject', 'url', 'category', 'house_type', 'house_type_code',
  'price_native', 'price_byn', 'price_usd', 'currency', 'region', 'region_code', 'area_code',
  'district', 'address', 'rooms', 'size_m2', 'plot_sotki', 'year_built', 'walls', 'lat', 'lon',
  'image_url', 'body_short', 'seller', 'company_ad', 'list_time', 'params_json',
];
const listingInsertVals = (n, now) => [
  n.ad_id, n.source || 'kufar', n.source_id ?? n.ad_id, n.price_native ?? null, n.price_byn ?? null, n.price_usd ?? null,
  now, now, 'active', null, 0,
  n.subject, n.url, n.category, n.house_type, n.house_type_code,
  n.price_native ?? null, n.price_byn ?? null, n.price_usd ?? null, n.currency, n.region, n.region_code, n.area_code ?? null,
  n.district, n.address, n.rooms, n.size_m2 ?? null, n.plot_sotki ?? null, n.year_built ?? null, n.walls || '', n.lat ?? null,
  n.lon ?? null,
  n.image_url ?? null, n.body_short || '', n.seller || '', n.company_ad ? 1 : 0, n.list_time ?? null, n.params_json || '[]',
];

const LISTING_UPDATE_COLS = [
  'subject', 'url', 'category', 'house_type', 'house_type_code',
  'price_native', 'price_byn', 'price_usd', 'currency', 'region', 'region_code', 'area_code',
  'district', 'address', 'rooms', 'size_m2', 'plot_sotki', 'year_built', 'walls', 'lat', 'lon',
  'image_url', 'body_short', 'seller', 'company_ad', 'list_time', 'params_json', 'last_seen',
];
const listingUpdateVals = (n, now) => [
  n.subject, n.url, n.category, n.house_type, n.house_type_code,
  n.price_native ?? null, n.price_byn ?? null, n.price_usd ?? null, n.currency, n.region, n.region_code, n.area_code ?? null,
  n.district, n.address, n.rooms, n.size_m2 ?? null, n.plot_sotki ?? null, n.year_built ?? null, n.walls || '', n.lat ?? null,
  n.lon ?? null,
  n.image_url ?? null, n.body_short || '', n.seller || '', n.company_ad ? 1 : 0, n.list_time ?? null, n.params_json || '[]', now,
];

const LINK_COLS = [
  'listing_id', 'source', 'source_id', 'url', 'subject', 'category', 'house_type', 'house_type_code',
  'price_native', 'currency', 'initial_price_native', 'price_byn', 'price_usd', 'initial_price_byn', 'initial_price_usd',
  'region', 'region_code', 'area_code', 'district', 'address', 'size_m2', 'plot_sotki', 'year_built', 'lat', 'lon',
  'image_url', 'body_short', 'seller', 'company_ad', 'list_time', 'first_seen', 'last_seen', 'removed_at', 'status',
  'last_change_at', 'changes_count', 'params_json', 'match_score', 'match_dist', 'match_meta',
];
const LINK_UPDATE_COLS = [
  'url', 'subject', 'category', 'house_type', 'house_type_code',
  'price_native', 'currency', 'price_byn', 'price_usd',
  'region', 'region_code', 'area_code', 'district', 'address', 'size_m2', 'plot_sotki', 'year_built', 'lat', 'lon',
  'image_url', 'body_short', 'seller', 'company_ad', 'list_time', 'params_json', 'last_seen',
];
const linkValsFromNorm = (n, listingId, match, now) => [
  listingId, n.source || 'realt', n.source_id, n.url, n.subject, n.category, n.house_type, n.house_type_code,
  n.price_native ?? null, n.currency, n.price_native ?? null, n.price_byn ?? null, n.price_usd ?? null,
  n.price_byn ?? null, n.price_usd ?? null,
  n.region, n.region_code, n.area_code ?? null, n.district, n.address, n.size_m2 ?? null, n.plot_sotki ?? null,
  n.year_built ?? null, n.lat ?? null, n.lon ?? null,
  n.image_url ?? null, n.body_short || '', n.seller || '', n.company_ad ? 1 : 0, n.list_time ?? null,
  now, now, null, 'active', null, 0, n.params_json || '[]',
  match?.score ?? null, match?.dist ?? null, matchMeta(match),
];
const linkValsFromRow = (row, listingId, match) => [
  listingId, row.source || 'realt', row.source_id, row.url, row.subject, row.category, row.house_type, row.house_type_code,
  row.price_native ?? null, row.currency, row.initial_price_native ?? null, row.price_byn ?? null, row.price_usd ?? null,
  row.initial_price_byn ?? null, row.initial_price_usd ?? null,
  row.region, row.region_code, row.area_code ?? null, row.district, row.address, row.size_m2 ?? null, row.plot_sotki ?? null,
  row.year_built ?? null, row.lat ?? null, row.lon ?? null,
  row.image_url ?? null, row.body_short || '', row.seller || '', row.company_ad ? 1 : 0, row.list_time ?? null,
  row.first_seen, row.last_seen, row.removed_at ?? null, row.status, row.last_change_at ?? null, row.changes_count || 0,
  row.params_json || '[]', match?.score ?? null, match?.dist ?? null, matchMeta(match),
];
const linkUpdateVals = (n, now) => [
  n.url, n.subject, n.category, n.house_type, n.house_type_code,
  n.price_native ?? null, n.currency, n.price_byn ?? null, n.price_usd ?? null,
  n.region, n.region_code, n.area_code ?? null, n.district, n.address, n.size_m2 ?? null, n.plot_sotki ?? null,
  n.year_built ?? null, n.lat ?? null, n.lon ?? null,
  n.image_url ?? null, n.body_short || '', n.seller || '', n.company_ad ? 1 : 0, n.list_time ?? null, n.params_json || '[]', now,
];

const sqlPlaceholders = (arr) => arr.map(() => '?').join(', ');

/** Запускает скан в фоне и сразу возвращает управление */
export function startScan({ trigger = 'manual' } = {}) {
  if (activeScan) return { started: false, busy: true };
  const progress = {
    running: true,
    trigger,
    startedAt: new Date().toISOString(),
    phase: 'fetch',
    regionsTotal: 0,
    regionsDone: 0,
    pages: 0,
    fetched: 0,
    currentRegion: null,
    currentScope: null,
  };
  const record = { progress, promise: null };
  activeScan = record;
  record.promise = doScan(progress, trigger)
    .catch((err) => ({ ok: false, error: err?.message || String(err) }))
    .finally(() => {
      progress.running = false;
      if (activeScan === record) activeScan = null;
    });
  return { started: true };
}

/** Запускает скан и ждёт его завершения (используется CLI) */
export async function runScan(opts = {}) {
  const r = startScan(opts);
  if (!r.started) return { ok: false, busy: true, error: 'Сканирование уже выполняется' };
  return activeScan.promise;
}

/** Проверяет, не пора ли запустить плановое сканирование */
export function maybeStartScheduledScan() {
  if (activeScan) return false;
  const settings = getSettings();
  const last = getLastScan();
  const dueMs = settings.scanIntervalMin * 60 * 1000;
  if (!last || Date.now() - Date.parse(last.started_at) >= dueMs) {
    const r = startScan({ trigger: 'auto' });
    return r.started;
  }
  return false;
}

/**
 * Задачи внешних площадок по настройкам: каждая задача загружает один раздел выдачи
 * (область/город/район + категория) и возвращает { items: [{ raw, geo }], complete, coverage, totalReported }.
 *   coverage — какие области/города этот раздел покрывает целиком (только для полной выдачи,
 *   без редиректа на чужой раздел); по нему решается, можно ли снимать с продажи пропавшие объявления.
 */
async function buildExternalTasks(settings) {
  const tasks = [];
  const warnings = [];
  const failedSources = [];

  if (settings.scanRealt) {
    for (const group of buildRealtFetchGroups(settings)) {
      for (const category of PROFILE.realtCategories) {
        tasks.push({
          source: 'realt',
          key: `realt:${group.uuid}:${category}`,
          region: group.selectedRegions[0] ?? null,
          title: `Realt.by · ${PROFILE.realtCategoryLabels[category] || 'объявления'}`,
          run: async ({ onPage } = {}) => {
            const res = await fetchRealtScope({ regionSlug: group.regionSlug, category, onPage });
            const items = res.objects.map((obj) => ({ raw: obj, geo: mapRealtGeo(obj, group.naturalRegions) }));
            return {
              items,
              complete: true,
              coverage: group.naturalRegions.map((rgn) => ({ region: rgn, area: null, category })),
              totalReported: res.totalReported,
            };
          },
        });
      }
    }
  }

  if (settings.scanIrr) {
    try {
      const irrTasks = await buildIrrTasks(settings);
      if (Array.isArray(irrTasks.warnings)) warnings.push(...irrTasks.warnings);
      tasks.push(...irrTasks);
    } catch (err) {
      warnings.push(err?.message || String(err));
      failedSources.push({ source: 'irr', error: err?.message || String(err) });
    }
  }

  if (settings.scanDomovita) {
    try {
      const dvTasks = await buildDomovitaTasks(settings);
      if (Array.isArray(dvTasks.warnings)) warnings.push(...dvTasks.warnings);
      tasks.push(...dvTasks);
    } catch (err) {
      warnings.push(err?.message || String(err));
      failedSources.push({ source: 'domovita', error: err?.message || String(err) });
    }
  }

  if (settings.scanGohome) {
    try {
      const ghTasks = await buildGohomeTasks(settings);
      if (Array.isArray(ghTasks.warnings)) warnings.push(...ghTasks.warnings);
      tasks.push(...ghTasks);
    } catch (err) {
      warnings.push(err?.message || String(err));
      failedSources.push({ source: 'gohome', error: err?.message || String(err) });
    }
  }

  if (settings.scanRealty) {
    try {
      const rtTasks = await buildRealtyTasks(settings);
      if (Array.isArray(rtTasks.warnings)) warnings.push(...rtTasks.warnings);
      tasks.push(...rtTasks);
    } catch (err) {
      warnings.push(err?.message || String(err));
      failedSources.push({ source: 'realty', error: err?.message || String(err) });
    }
  }

  return { tasks, warnings, failedSources };
}

/** Приведение объекта внешней площадки к структуре listings */
function normalizeExternal(source, raw, geo, usdRate) {
  if (source === 'realt') return normalizeRealt(raw, geo);
  if (source === 'irr') {
    if (!irrKindAllowed(raw)) return null;
    return normalizeIrr(raw, geo, { rate: usdRate });
  }
  if (source === 'domovita') {
    return raw && raw.kind === 'house'
      ? normalizeDomovitaHouse(raw, geo, { rate: usdRate })
      : normalizeDomovitaHtml(raw, geo, { rate: usdRate });
  }
  if (source === 'gohome') return normalizeGohome(raw, geo, { rate: usdRate });
  if (source === 'realty') return normalizeRealty(raw, geo, { rate: usdRate });
  return null;
}

// ---------------------------------------------------------------------------
// Контроль поломки парсеров: сравниваем число объявлений каждой площадки с прошлым сканом
// ---------------------------------------------------------------------------

const HEALTH_SOURCES = [
  { key: 'kufar', label: 'Kufar', enabled: () => true, canFail: false },
  { key: 'realt', label: 'Realt.by', enabled: (s) => s.scanRealt !== false, canFail: true },
  { key: 'irr', label: 'IRR.BY', enabled: (s) => s.scanIrr !== false, canFail: true },
  { key: 'domovita', label: 'Domovita.by', enabled: (s) => s.scanDomovita !== false, canFail: true },
  { key: 'gohome', label: 'GoHome.by', enabled: (s) => s.scanGohome !== false, canFail: true },
  { key: 'realty', label: 'Realty.by', enabled: (s) => s.scanRealty !== false, canFail: true },
];

// Если площадка раньше отдавала много объявлений, а теперь меньше 20% от этого числа — тревога
const ALERT_DROP_RATIO = 0.2;
const ALERT_MIN_PREV = 10;

function healthGeoKey(settings) {
  const regions = [...(settings.regions || [])].sort((a, b) => a - b);
  const areas = [...(settings.areas || [])].sort((a, b) => a - b);
  return JSON.stringify([regions, areas]);
}

/**
 * Сравнивает число полученных объявлений каждой площадки с прошлым сканом и возвращает
 * { alerts, newAlerts }. Тревога создаётся, если площадка внезапно вернула 0 или сильно меньше
 * объявлений (похоже, изменился сайт) либо не ответила совсем. После смены географии сравнение
 * не делается — просто запоминается новый ориентир.
 */
export function checkSourceHealth({ settings, counts, tasks, ok, errors, now }) {
  let prev = {};
  try {
    prev = JSON.parse(getMeta('source_health') || '{}') || {};
  } catch {
    prev = {};
  }
  let prevAlerts = [];
  try {
    const a = JSON.parse(getMeta('parse_alerts') || '[]');
    prevAlerts = Array.isArray(a) ? a : [];
  } catch {
    prevAlerts = [];
  }

  const geoKey = healthGeoKey(settings);
  const sameGeo = prev.geoKey === geoKey;
  const alerts = [];
  const nextCounts = sameGeo ? { ...(prev.counts || {}) } : {};
  const enabledKeys = new Set();

  for (const src of HEALTH_SOURCES) {
    if (!src.enabled(settings)) continue;
    enabledKeys.add(src.key);
    const prevCount =
      sameGeo && prev.counts && prev.counts[src.key] != null ? Number(prev.counts[src.key]) : null;
    const totalTasks = Number(tasks[src.key] || 0);
    const okTasks = Number(ok[src.key] || 0);
    const failedAll = src.canFail && totalTasks > 0 && okTasks === 0;
    const nowCount = Number(counts[src.key] || 0);

    if (failedAll) {
      alerts.push({
        key: `${src.key}:error`,
        source: src.key,
        kind: 'error',
        ts: now,
        message: `Площадка ${src.label}: не удалось загрузить объявления (${errors[src.key] || 'ошибка сети или сайта'}). Если сайт открывается в браузере — возможно, он изменился и парсер нужно обновить.`,
      });
      // Прошлое число объявлений оставляем как ориентир для следующего скана
      if (prevCount != null) nextCounts[src.key] = prevCount;
      continue;
    }

    if (sameGeo && prevCount != null && prevCount >= ALERT_MIN_PREV && nowCount < prevCount * ALERT_DROP_RATIO) {
      alerts.push({
        key: `${src.key}:drop`,
        source: src.key,
        kind: 'drop',
        ts: now,
        prevCount,
        nowCount,
        message: `Площадка ${src.label}: объявлений было ${prevCount}, стало ${nowCount}. Возможно, изменился сайт и парсер нужно обновить.`,
      });
    }
    nextCounts[src.key] = nowCount;
  }

  for (const key of Object.keys(nextCounts)) if (!enabledKeys.has(key)) delete nextCounts[key];

  setMeta('source_health', JSON.stringify({ geoKey, counts: nextCounts, updatedAt: now }));
  setMeta('parse_alerts', JSON.stringify(alerts));
  const prevKeys = new Set(prevAlerts.map((a) => a.key));
  const newAlerts = alerts.filter((a) => !prevKeys.has(a.key));
  return { alerts, newAlerts };
}

async function doScan(progress, trigger) {
  const db = getDb();
  const settings = getSettings();
  const startedAt = new Date().toISOString();
  const startedMs = Date.now();

  // Межпроцессная блокировка (сервер + ручной запуск из консоли)
  const lockRaw = getMeta('scan_lock');
  if (lockRaw) {
    try {
      const lock = JSON.parse(lockRaw);
      if (lock.ts && Date.now() - Date.parse(lock.ts) < LOCK_STALE_MS) {
        if (trigger !== 'cli') {
          return { ok: false, error: 'Сканирование уже выполняется другим процессом' };
        }
        // CLI ждёт освобождения блокировки до 60 секунд
        for (let i = 0; i < 60; i++) {
          await new Promise((r) => setTimeout(r, 1000));
          const again = getMeta('scan_lock');
          if (!again || Date.now() - Date.parse(JSON.parse(again).ts) >= LOCK_STALE_MS) break;
        }
      }
    } catch {
      /* повреждённый lock игнорируем */
    }
  }
  setMeta('scan_lock', JSON.stringify({ ts: new Date().toISOString(), pid: process.pid, trigger }));

  let runId = null;
  try {
    const targets = buildScanTargets(settings);
    const { tasks: sourceTasks, warnings: taskWarnings, failedSources = [] } = await buildExternalTasks(settings);
    progress.regionsTotal = targets.length + sourceTasks.length;

    // 1. Загрузка объявлений Kufar по выбранным областям / городам / районам
    const queue = [...targets];
    const results = new Map();
    let fetchError = null;

    async function worker() {
      while (queue.length && !fetchError) {
        const t = queue.shift();
        progress.currentRegion = t.rgn;
        progress.currentScope = t.label;
        try {
          const res = await fetchScopeAds({ rgn: t.rgn, ar: t.ar }, ({ added }) => {
            progress.pages++;
            progress.fetched += added;
            progress.currentRegion = t.rgn;
            progress.currentScope = t.label;
          });
          results.set(t.scope, res);
        } catch (err) {
          fetchError = err;
        } finally {
          progress.regionsDone++;
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(REGION_CONCURRENCY, Math.max(1, targets.length)) }, () => worker()));
    if (fetchError) throw fetchError;

    // 1b. Загрузка внешних площадок (Realt.by, irr.by, domovita.by). Ошибка одной площадки
    //     не должна срывать сканирование Kufar — просто пропускаем её задачи с предупреждением.
    const fetched = [];
    const warnings = [...taskWarnings];
    const sourceFetchedAny = { realt: false, irr: false, domovita: false, gohome: false, realty: false };
    for (const task of sourceTasks) {
      progress.currentRegion = task.region ?? null;
      progress.currentScope = task.title;
      try {
        const res = await task.run({
          onPage: ({ added }) => {
            progress.pages++;
            progress.fetched += added;
          },
        });
        fetched.push({ task, ok: true, ...res });
        sourceFetchedAny[task.source] = true;
        if (res.truncated) {
          warnings.push(`${task.title}: выдача неполная (больше объявлений, чем на первой странице) — снятие с продажи для этого раздела пропущено`);
        }
      } catch (err) {
        const message = err?.message || String(err);
        fetched.push({ task, ok: false, items: [], error: message });
        warnings.push(message);
        console.warn(`[${task.source}]`, message);
      } finally {
        progress.regionsDone++;
      }
    }

    // Курс USD НБРБ нужен irr.by и domovita.by: цены там часто только в BYN/USD без «родной» валюты
    let usdRate = null;
    if (sourceFetchedAny.irr || sourceFetchedAny.domovita || sourceFetchedAny.gohome || sourceFetchedAny.realty) {
      try {
        usdRate = await getUsdRate();
      } catch (err) {
        warnings.push(err?.message || String(err));
      }
    }

    progress.phase = 'saving';
    const now = new Date().toISOString();

    // Контроль поломки парсеров: считаем, сколько объявлений отдала каждая площадка
    const healthCounts = {
      kufar: [...results.values()].reduce((n, r) => n + ((r.ads && r.ads.length) || 0), 0),
      realt: 0,
      irr: 0,
      domovita: 0,
      gohome: 0,
      realty: 0,
    };
    const healthTasks = { kufar: 1, realt: 0, irr: 0, domovita: 0, gohome: 0, realty: 0 };
    const healthOk = { kufar: 1, realt: 0, irr: 0, domovita: 0, gohome: 0, realty: 0 };
    const sourceErrors = {};
    for (const task of sourceTasks) healthTasks[task.source] = (healthTasks[task.source] || 0) + 1;
    for (const fr of fetched) {
      if (fr.ok) {
        healthOk[fr.task.source] = (healthOk[fr.task.source] || 0) + 1;
        healthCounts[fr.task.source] = (healthCounts[fr.task.source] || 0) + ((fr.items && fr.items.length) || 0);
      } else if (!sourceErrors[fr.task.source]) {
        sourceErrors[fr.task.source] = fr.error || 'ошибка загрузки';
      }
    }
    for (const f of failedSources) {
      healthTasks[f.source] = Math.max(1, healthTasks[f.source] || 0);
      healthOk[f.source] = 0;
      if (!sourceErrors[f.source]) sourceErrors[f.source] = f.error || 'ошибка загрузки';
    }
    const { alerts, newAlerts } = checkSourceHealth({
      settings, counts: healthCounts, tasks: healthTasks, ok: healthOk, errors: sourceErrors, now,
    });

    let totalReported = 0;
    const targetsByRegion = new Map();
    for (const t of targets) {
      if (!targetsByRegion.has(t.rgn)) targetsByRegion.set(t.rgn, []);
      targetsByRegion.get(t.rgn).push(t.ar);
    }
    // Первый успешный скан внешней площадки наполняет базу без событий «новое» (чтобы не было спама)
    const firstScanBySource = {};
    const sourceFetchedItems = { realt: 0, irr: 0, domovita: 0, gohome: 0, realty: 0 };
    for (const fr of fetched) {
      if (fr.ok) sourceFetchedItems[fr.task.source] = (sourceFetchedItems[fr.task.source] || 0) + ((fr.items && fr.items.length) || 0);
    }
    for (const s of EXTERNAL_SOURCES) {
      firstScanBySource[s] = !!sourceFetchedAny[s] && getMeta(`${s}_initialized`) !== '1';
    }

    // 2. Сохранение и вычисление изменений
    const outcome = tx((d) => {
      const stats = {
        new: 0, changed: 0, removed: 0, reappeared: 0, unchanged: 0, merged: 0,
        externalLinked: 0, externalMerged: 0,
        realtLinked: 0, realtInitial: 0, realtNew: 0, realtRemoved: 0, realtUnlinkedRemoved: 0, realtExternalLinked: 0,
        irrLinked: 0, irrInitial: 0, irrNew: 0, irrRemoved: 0, irrUnlinkedRemoved: 0, irrExternalLinked: 0,
        domovitaLinked: 0, domovitaInitial: 0, domovitaNew: 0, domovitaRemoved: 0, domovitaUnlinkedRemoved: 0, domovitaExternalLinked: 0,
        gohomeLinked: 0, gohomeInitial: 0, gohomeNew: 0, gohomeRemoved: 0, gohomeUnlinkedRemoved: 0, gohomeExternalLinked: 0,
        realtyLinked: 0, realtyInitial: 0, realtyNew: 0, realtyRemoved: 0, realtyUnlinkedRemoved: 0, realtyExternalLinked: 0,
      };
      const events = [];
      const seenKufarIds = new Set();
      const seenBySource = { realt: new Set(), irr: new Set(), domovita: new Set(), gohome: new Set(), realty: new Set() };

      const dismissedRows = d.prepare('SELECT source_a, source_id_a, source_b, source_id_b FROM duplicate_dismissals').all();
      const dismissedSet = new Set(dismissedRows.map((r) => `${r.source_a}:${r.source_id_a}|${r.source_b}:${r.source_id_b}`));
      const isDismissedPair = (sa, ia, sb, ib) => {
        const a = { s: String(sa || ''), i: Number(ia) };
        const b = { s: String(sb || ''), i: Number(ib) };
        if (!a.s || !b.s || !Number.isFinite(a.i) || !Number.isFinite(b.i)) return false;
        const swap = a.s > b.s || (a.s === b.s && a.i > b.i);
        const left = swap ? b : a;
        const right = swap ? a : b;
        return dismissedSet.has(`${left.s}:${left.i}|${right.s}:${right.i}`);
      };

      const insertListingStmt = d.prepare(
        `INSERT INTO listings (${LISTING_INSERT_COLS.join(', ')}) VALUES (${sqlPlaceholders(LISTING_INSERT_COLS)})`,
      );
      const updateListingStmt = d.prepare(
        `UPDATE listings SET ${LISTING_UPDATE_COLS.map((c) => `${c} = ?`).join(', ')}, status = 'active', removed_at = NULL,
           last_change_at = COALESCE(?, last_change_at), changes_count = changes_count + ? WHERE ad_id = ?`,
      );
      const insertLinkStmt = d.prepare(
        `INSERT INTO listing_sources (${LINK_COLS.join(', ')}) VALUES (${sqlPlaceholders(LINK_COLS)})
         ON CONFLICT(source, source_id) DO UPDATE SET
           listing_id = excluded.listing_id, status = excluded.status, removed_at = excluded.removed_at,
           last_seen = excluded.last_seen, url = excluded.url, subject = excluded.subject,
           match_score = excluded.match_score, match_dist = excluded.match_dist, match_meta = excluded.match_meta`,
      );
      const updateLinkStmt = d.prepare(
        `UPDATE listing_sources SET ${LINK_UPDATE_COLS.map((c) => `${c} = ?`).join(', ')}, status = 'active', removed_at = NULL,
           last_change_at = COALESCE(?, last_change_at), changes_count = changes_count + ? WHERE id = ?`,
      );
      const existingKufarStmt = d.prepare(
        `SELECT ad_id, price_usd, price_byn, price_native, currency, status FROM listings WHERE source = 'kufar' AND source_id = ?`,
      );
      const existingBySourceStmt = d.prepare(
        `SELECT ad_id, price_usd, price_byn, price_native, currency, status FROM listings WHERE source = ? AND source_id = ?`,
      );
      const linkBySourceStmt = d.prepare('SELECT * FROM listing_sources WHERE source = ? AND source_id = ?');
      const primaryStmt = d.prepare(
        `SELECT ad_id, subject, house_type, house_type_code, size_m2, plot_sotki, district, region, region_code, area_code, url
         FROM listings WHERE ad_id = ?`,
      );
      const historyStmt = d.prepare(
        'INSERT INTO price_history (ad_id, ts, price_byn, price_usd, source, source_id) VALUES (?, ?, ?, ?, ?, ?)',
      );
      const eventStmt = d.prepare(
        `INSERT INTO events (ts, type, ad_id, old_price_usd, new_price_usd, old_price_byn, new_price_byn, message,
                             source, source_id, currency, old_price_native, new_price_native)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );

      const pushEvent = (ev) => {
        const source = ev.source || 'kufar';
        const sourceId = ev.source_id ?? ev.ad_id;
        const r = eventStmt.run(
          now, ev.type, ev.ad_id,
          ev.oldUsd ?? null, ev.newUsd ?? null, ev.oldByn ?? null, ev.newByn ?? null, ev.message || '',
          source, sourceId, ev.currency || '', ev.oldNative ?? null, ev.newNative ?? null,
        );
        const filterRow = d
          .prepare(
            'SELECT company_ad, currency, price_native, initial_price_native, price_usd, initial_price_usd FROM listings WHERE ad_id = ?',
          )
          .get(ev.ad_id);
        events.push({
          id: Number(r.lastInsertRowid),
          type: ev.type,
          ad_id: ev.ad_id,
          source,
          source_id: sourceId,
          company_ad: filterRow?.company_ad ? 1 : 0,
          price_native: ev.newNative ?? ev.oldNative ?? filterRow?.price_native ?? null,
          initial_price_native: filterRow?.initial_price_native ?? null,
          initial_price_usd: filterRow?.initial_price_usd ?? null,
          subject: ev.listing?.subject || '',
          house_type_code: ev.listing?.house_type_code || '',
          house_type: ev.listing?.house_type || '',
          size_m2: ev.listing?.size_m2 ?? null,
          plot_sotki: ev.listing?.plot_sotki ?? null,
          district: ev.listing?.district || '',
          region: ev.listing?.region || '',
          region_code: ev.listing?.region_code ?? null,
          area_code: ev.listing?.area_code ?? null,
          currency: ev.currency || '',
          old_price_native: ev.oldNative ?? null,
          new_price_native: ev.newNative ?? null,
          price_usd: ev.newUsd ?? ev.oldUsd ?? null, // для фильтрации уведомлений
          size: ev.listing?.size_m2 ?? null,
          old_price_usd: ev.oldUsd ?? null,
          new_price_usd: ev.newUsd ?? null,
          old_price_byn: ev.oldByn ?? null,
          new_price_byn: ev.newByn ?? null,
          message: ev.message || '',
          url: ev.url || (source === 'kufar' ? `https://re.kufar.by/vi/${ev.ad_id}` : ''),
        });
      };

      // --- перенос первичной карточки внешней площадки в дубли к основной карточке (Kufar или внешней) ---
      const mergePrimary = (extRow, targetListingId, match) => {
        if (!extRow || extRow.ad_id === targetListingId) return;
        // события, история и избранное переходят на основную карточку
        d.prepare('UPDATE events SET ad_id = ? WHERE ad_id = ?').run(targetListingId, extRow.ad_id);
        d.prepare('UPDATE price_history SET ad_id = ? WHERE ad_id = ?').run(targetListingId, extRow.ad_id);
        d.prepare(
          `INSERT INTO favorites (ad_id, note, created_at) SELECT ?, note, created_at FROM favorites WHERE ad_id = ?
           ON CONFLICT(ad_id) DO NOTHING`,
        ).run(targetListingId, extRow.ad_id);
        d.prepare('DELETE FROM favorites WHERE ad_id = ?').run(extRow.ad_id);
        // уже привязанные к этой карточке дубли теперь относятся к новой основной карточке
        d.prepare('UPDATE listing_sources SET listing_id = ? WHERE listing_id = ?').run(targetListingId, extRow.ad_id);
        // сама карточка площадки становится привязанным дублем
        insertLinkStmt.run(...linkValsFromRow(extRow, targetListingId, match));
        d.prepare('DELETE FROM listings WHERE ad_id = ?').run(extRow.ad_id);
        // история изменений цены карточки площадки теперь принадлежит основной карточке
        if (extRow.changes_count > 0 || extRow.last_change_at) {
          d.prepare(
            'UPDATE listings SET changes_count = changes_count + ?, last_change_at = COALESCE(?, last_change_at) WHERE ad_id = ?',
          ).run(extRow.changes_count || 0, extRow.last_change_at || null, targetListingId);
        }
      };

      // ---- 2a. Kufar ----
      const kufarIndex = [];
      const kufarIndexById = new Map();
      for (const r of d
        .prepare("SELECT ad_id, subject, body_short, lat, lon, size_m2, plot_sotki, region_code, area_code FROM listings WHERE source = 'kufar' AND status = 'active'")
        .all()) {
        const item = makeKufarIndexItem(r);
        if (item) {
          kufarIndex.push(item);
          kufarIndexById.set(r.ad_id, item);
        }
      }
      // Внешние карточки: активные первичные и активные привязанные дубли — для поиска дублей
      // между внешними площадками (Realt.by ↔ IRR.BY ↔ Domovita.by).
      const externalIndex = [];
      const upsertExternalItem = (row, listingId) => {
        const item = makeExternalIndexItem(row, listingId);
        if (!item) return;
        const src = row.source || '';
        const sid = Number(row.source_id);
        const idx = externalIndex.findIndex((it) => (it.k?.source || '') === src && Number(it.k?.source_id) === sid);
        if (idx >= 0) externalIndex[idx] = item;
        else externalIndex.push(item);
      };
      // Для обратного поиска (новое Kufar → дубль на внешней площадке): все первичные внешние
      // карточки (как и раньше, включая снятые) + активные дубли внешних групп.
      const kufarMatchIndex = [];
      for (const r of d.prepare("SELECT * FROM listings WHERE source <> 'kufar'").all()) {
        const item = makeExternalIndexItem(r, r.ad_id);
        if (!item) continue;
        if (r.status === 'active') externalIndex.push(item);
        kufarMatchIndex.push(item);
      }
      for (const r of d
        .prepare(
          `SELECT ls.*, l.source AS primary_source, l.status AS primary_status
           FROM listing_sources ls JOIN listings l ON l.ad_id = ls.listing_id
           WHERE ls.status = 'active'`,
        )
        .all()) {
        const item = makeExternalIndexItem(r, r.listing_id);
        if (!item) continue;
        if (r.primary_status === 'active') externalIndex.push(item);
        if (r.primary_status === 'active' && r.primary_source !== 'kufar') kufarMatchIndex.push(item);
      }
      const repointExternalIndex = (fromListingId, toListingId) => {
        for (const it of externalIndex) {
          if (Number(it.listingId) === Number(fromListingId)) it.listingId = Number(toListingId);
        }
      };
      const dropFromKufarMatchIndex = (listingId) => {
        for (let i = kufarMatchIndex.length - 1; i >= 0; i--) {
          if (Number(kufarMatchIndex[i].listingId) === Number(listingId)) kufarMatchIndex.splice(i, 1);
        }
      };

      for (const t of targets) {
        const res = results.get(t.scope);
        if (!res) continue;
        totalReported += res.totalReported || 0;
        for (const ad of res.ads) {
          const n = normKufarAd(ad, t.rgn);
          if (!n.ad_id) continue;
          seenKufarIds.add(n.ad_id);
          const ex = existingKufarStmt.get(n.ad_id);

          if (!ex) {
            insertListingStmt.run(...listingInsertVals(n, now));
            historyStmt.run(n.ad_id, now, n.price_byn, n.price_usd, 'kufar', n.source_id);
            // Новое объявление Kufar может оказаться тем же объектом, что уже отслеживается с внешней площадки
            // (в т.ч. группой внешних дублей): тогда карточка становится Kufar-основной, а вся группа
            // переносится в дубли к ней.
            const extDup = kufarMatchIndex.length ? findRealtDuplicate(n, kufarMatchIndex) : null;
            let mergedInto = false;
            if (extDup && !isDismissedPair('kufar', n.source_id, extDup.k?.source, extDup.k?.source_id)) {
              const dupListingId = extDup.listingId ?? extDup.k?.ad_id;
              const primaryRow = dupListingId != null ? d.prepare('SELECT * FROM listings WHERE ad_id = ?').get(dupListingId) : null;
              if (primaryRow && (primaryRow.source || 'kufar') !== 'kufar') {
                mergePrimary(primaryRow, n.ad_id, extDup);
                repointExternalIndex(primaryRow.ad_id, n.ad_id);
                dropFromKufarMatchIndex(primaryRow.ad_id);
                stats.merged++;
                mergedInto = true;
              } else if (dupListingId != null) {
                // группа уже привязана к Kufar — не даём ей цепляться к другим новым Kufar-объявлениям
                dropFromKufarMatchIndex(dupListingId);
              }
            }
            if (!mergedInto) {
              pushEvent({
                type: 'new', ad_id: n.ad_id, listing: n, source: 'kufar', source_id: n.source_id,
                currency: n.currency, newUsd: n.price_usd, newByn: n.price_byn, newNative: n.price_native,
                message: `Новое объявление: ${n.subject} — ${fmtUsd(n.price_usd)}`,
                url: n.url,
              });
              stats.new++;
            }
            const item = makeKufarIndexItem(n);
            if (item) {
              kufarIndex.push(item);
              kufarIndexById.set(n.ad_id, item);
            }
            continue;
          }

          // --- Изменения цены Kufar (только в валюте продавца, без колебаний курса) ---
          let changeAt = null;
          let changesAdd = 0;
          const priceChanged = ex.price_usd !== n.price_usd || ex.price_byn !== n.price_byn;
          const change = priceChanged ? detectPriceChange(ex, n, settings?.priceChangeMinUsd ?? 100, settings?.priceChangeMinByn ?? 300) : null;
          if (change) {
            changeAt = now;
            changesAdd = 1;
            historyStmt.run(n.ad_id, now, n.price_byn, n.price_usd, 'kufar', n.source_id);
            pushEvent({
              type: change.dir, ad_id: n.ad_id, listing: n, source: 'kufar', source_id: n.source_id,
              currency: change.unit === 'usd' ? 'USD' : 'BYR',
              oldUsd: ex.price_usd, newUsd: n.price_usd, oldByn: ex.price_byn, newByn: n.price_byn,
              oldNative: change.oldV, newNative: change.newV,
              message: buildPriceMessage(change),
              url: n.url,
            });
            stats.changed++;
          } else if (priceChanged && ex.price_usd == null && n.price_usd != null) {
            // раньше цены не было — просто фиксируем точку
            historyStmt.run(n.ad_id, now, n.price_byn, n.price_usd, 'kufar', n.source_id);
          }

          // --- Вернулось в продажу ---
          if (ex.status === 'removed') {
            const prevUsd = ex.price_usd ?? null;
            const prevByn = ex.price_byn ?? null;
            const prevNative = ex.price_native ?? null;
            const prevCur = ex.currency || n.currency || '';
            const prevLabel = prevNative != null ? fmtNativeMoney(prevNative, prevCur) : fmtUsd(prevUsd);
            const same = Number(prevUsd) > 0 && Number(n.price_usd) > 0 ? Math.abs(Number(n.price_usd) - Number(prevUsd)) <= 0.01 : prevNative === n.price_native;
            pushEvent({
              type: 'reappeared', ad_id: n.ad_id, listing: n, source: 'kufar', source_id: n.source_id,
              currency: n.currency || prevCur,
              oldUsd: prevUsd, newUsd: n.price_usd, oldByn: prevByn, newByn: n.price_byn,
              oldNative: prevNative, newNative: n.price_native,
              message: same
                ? `Снова в продаже: ${n.subject} — ${fmtUsd(n.price_usd)} (цена прежняя)`
                : `Снова в продаже: ${n.subject} — было ${prevLabel}, стало ${priceLabel(n)}`,
              url: n.url,
            });
            d.prepare(
              `UPDATE listings
               SET prev_removed_at = COALESCE(removed_at, prev_removed_at),
                   prev_removed_price_usd = ?, prev_removed_price_byn = ?,
                   prev_removed_price_native = ?, prev_removed_currency = ?
               WHERE ad_id = ?`,
            ).run(prevUsd, prevByn, prevNative, prevCur, n.ad_id);
            stats.reappeared++;
          }

          updateListingStmt.run(
            ...listingUpdateVals(n, now),
            changeAt, changesAdd, n.ad_id,
          );
          if (!priceChanged && ex.status !== 'removed') stats.unchanged++;

          // освежаем запись в индексе (актуальные координаты/описание/цена не важны для сопоставления)
          const item = makeKufarIndexItem(n);
          if (item) {
            const old = kufarIndexById.get(n.ad_id);
            if (old) Object.assign(old, item);
            else {
              kufarIndex.push(item);
              kufarIndexById.set(n.ad_id, item);
            }
          }
        }
      }

      // Kufar-объявления, которые в этом скане сняты в просканированной географии, не должны
      // цеплять к себе новые дубли внешних площадок
      for (let i = kufarIndex.length - 1; i >= 0; i--) {
        const item = kufarIndex[i];
        const row = item.k;
        if (seenKufarIds.has(row.ad_id)) continue;
        if (inScanTargets(row, targetsByRegion)) {
          kufarIndex.splice(i, 1);
          kufarIndexById.delete(row.ad_id);
        }
      }

      // ---- 2b. Внешние площадки: Realt.by, irr.by, domovita.by ----
      for (const fr of fetched) {
        if (!fr.ok) continue;
        const source = fr.task.source;
        const label = SOURCE_LABEL[source] || source;
        const firstScan = firstScanBySource[source];
        // Тихий первый скан — только если выдача большая (чтобы не было спама сотнями событий).
        // Небольшую первую выдачу (например, GoHome по одному городу) показываем как новые.
        const quietFirstScan = firstScan && (sourceFetchedItems[source] || 0) > 30;
        for (const item of fr.items || []) {
          const { raw, geo } = item;
          const n = normalizeExternal(source, raw, geo, usdRate);
          if (!n || !n.source_id) continue;
          // id из выдачи запоминаем до фильтра по географии: иначе старые карточки других городов
          // этой области выглядели бы «пропавшими» и снимались бы с продажи
          seenBySource[source].add(Number(n.source_id));
          if (!geoInSettings(geo, settings)) continue;

          // 1) Объявление уже привязано дублем к основной карточке (Kufar или внешней)
          const link = linkBySourceStmt.get(source, n.source_id);
          if (link) {
            let changeAt = null;
            let changesAdd = 0;
            const priceChanged = link.price_native !== n.price_native || String(link.currency || '').toUpperCase() !== String(n.currency || '').toUpperCase();
            const change = priceChanged ? detectRealtPriceChange(link, n, settings?.priceChangeMinUsd ?? 100, settings?.priceChangeMinByn ?? 300) : null;
            if (change) {
              changeAt = now;
              changesAdd = 1;
              historyStmt.run(link.listing_id, now, n.price_byn, n.price_usd, source, n.source_id);
              // изменение цены на дубле — это изменение и основной карточки (попадает в фильтр «изменившие цену»)
              d.prepare('UPDATE listings SET last_change_at = ?, changes_count = changes_count + 1 WHERE ad_id = ?').run(
                now,
                link.listing_id,
              );
              const primary = primaryStmt.get(link.listing_id);
              pushEvent({
                type: change.dir, ad_id: link.listing_id, listing: primary || n, source, source_id: n.source_id,
                currency: change.currency, oldUsd: change.oldUsd, newUsd: change.newUsd, oldByn: change.oldByn, newByn: change.newByn,
                oldNative: change.oldNative, newNative: change.newNative,
                message: buildSourcePriceMessage(change, source),
                url: n.url,
              });
              stats.changed++;
            } else if (priceChanged && link.price_usd == null && n.price_usd != null) {
              historyStmt.run(link.listing_id, now, n.price_byn, n.price_usd, source, n.source_id);
            }
            if (link.status === 'removed') {
              const prevUsd = link.price_usd ?? null;
              const prevByn = link.price_byn ?? null;
              const prevNative = link.price_native ?? null;
              const prevCur = link.currency || n.currency || '';
              const prevLabel = prevNative != null ? fmtNativeMoney(prevNative, prevCur) : fmtUsd(prevUsd);
              const same = Number(prevUsd) > 0 && Number(n.price_usd) > 0 ? Math.abs(Number(n.price_usd) - Number(prevUsd)) <= 0.01 : prevNative === n.price_native;
              const primary = primaryStmt.get(link.listing_id);
              pushEvent({
                type: 'reappeared', ad_id: link.listing_id, listing: primary || n, source, source_id: n.source_id,
                currency: n.currency || prevCur,
                oldUsd: prevUsd, newUsd: n.price_usd, oldByn: prevByn, newByn: n.price_byn,
                oldNative: prevNative, newNative: n.price_native,
                message: same
                  ? `Снова в продаже на ${label}: ${n.subject} — ${priceLabel(n)} (цена прежняя)`
                  : `Снова в продаже на ${label}: ${n.subject} — было ${prevLabel}, стало ${priceLabel(n)}`,
                url: n.url,
              });
              d.prepare(
                `UPDATE listing_sources
                 SET prev_removed_at = COALESCE(removed_at, prev_removed_at),
                     prev_removed_price_usd = ?, prev_removed_price_byn = ?,
                     prev_removed_price_native = ?, prev_removed_currency = ?
                 WHERE id = ?`,
              ).run(prevUsd, prevByn, prevNative, prevCur, link.id);
              stats.reappeared++;
            }
            updateLinkStmt.run(...linkUpdateVals(n, now), changeAt, changesAdd, link.id);
            upsertExternalItem(n, link.listing_id);
            continue;
          }

          // 2) Первичная карточка площадки уже в listings
          const ex = existingBySourceStmt.get(source, n.source_id);
          if (ex) {
            let changeAt = null;
            let changesAdd = 0;
            const priceChanged = ex.price_native !== n.price_native || String(ex.currency || '').toUpperCase() !== String(n.currency || '').toUpperCase();
            const change = priceChanged ? detectRealtPriceChange(ex, n, settings?.priceChangeMinUsd ?? 100, settings?.priceChangeMinByn ?? 300) : null;
            if (change) {
              changeAt = now;
              changesAdd = 1;
              historyStmt.run(ex.ad_id, now, n.price_byn, n.price_usd, source, n.source_id);
              pushEvent({
                type: change.dir, ad_id: ex.ad_id, listing: n, source, source_id: n.source_id,
                currency: change.currency, oldUsd: change.oldUsd, newUsd: change.newUsd, oldByn: change.oldByn, newByn: change.newByn,
                oldNative: change.oldNative, newNative: change.newNative,
                message: buildSourcePriceMessage(change, source),
                url: n.url,
              });
              stats.changed++;
            } else if (priceChanged && ex.price_usd == null && n.price_usd != null) {
              historyStmt.run(ex.ad_id, now, n.price_byn, n.price_usd, source, n.source_id);
            }
            if (ex.status === 'removed') {
              const prevUsd = ex.price_usd ?? null;
              const prevByn = ex.price_byn ?? null;
              const prevNative = ex.price_native ?? null;
              const prevCur = ex.currency || n.currency || '';
              const prevLabel = prevNative != null ? fmtNativeMoney(prevNative, prevCur) : fmtUsd(prevUsd);
              const same = Number(prevUsd) > 0 && Number(n.price_usd) > 0 ? Math.abs(Number(n.price_usd) - Number(prevUsd)) <= 0.01 : prevNative === n.price_native;
              pushEvent({
                type: 'reappeared', ad_id: ex.ad_id, listing: n, source, source_id: n.source_id,
                currency: n.currency || prevCur,
                oldUsd: prevUsd, newUsd: n.price_usd, oldByn: prevByn, newByn: n.price_byn,
                oldNative: prevNative, newNative: n.price_native,
                message: same
                  ? `Снова в продаже на ${label}: ${n.subject} — ${priceLabel(n)} (цена прежняя)`
                  : `Снова в продаже на ${label}: ${n.subject} — было ${prevLabel}, стало ${priceLabel(n)}`,
                url: n.url,
              });
              d.prepare(
                `UPDATE listings
                 SET prev_removed_at = COALESCE(removed_at, prev_removed_at),
                     prev_removed_price_usd = ?, prev_removed_price_byn = ?,
                     prev_removed_price_native = ?, prev_removed_currency = ?
                 WHERE ad_id = ?`,
              ).run(prevUsd, prevByn, prevNative, prevCur, ex.ad_id);
              stats.reappeared++;
            }
            updateListingStmt.run(...listingUpdateVals(n, now), changeAt, changesAdd, ex.ad_id);
            upsertExternalItem(n, ex.ad_id);
            if (!priceChanged && ex.status !== 'removed') stats.unchanged++;
            continue;
          }

          // 3) Новое для трекера объявление внешней площадки
          const dup = kufarIndex.length ? findKufarDuplicate(n, kufarIndex) : null;
          if (dup && !isDismissedPair(n.source, n.source_id, 'kufar', dup.k.source_id ?? dup.k.ad_id)) {
            insertLinkStmt.run(...linkValsFromNorm(n, dup.k.ad_id, dup, now));
            historyStmt.run(dup.k.ad_id, now, n.price_byn, n.price_usd, source, n.source_id);
            stats[`${source}Linked`]++;
            upsertExternalItem(n, dup.k.ad_id);
            continue;
          }
          // 3a) Дубль на другой внешней площадке (Realt.by ↔ IRR.BY ↔ Domovita.by) без Kufar:
          //     привязываем к той же основной карточке, что и найденный дубль (обычно первичная внешняя).
          const extDup = externalIndex.length ? findExternalDuplicate(n, externalIndex) : null;
          if (extDup && extDup.listingId != null && !isDismissedPair(n.source, n.source_id, extDup.k?.source, extDup.k?.source_id) && d.prepare('SELECT 1 AS x FROM listings WHERE ad_id = ?').get(extDup.listingId)) {
            insertLinkStmt.run(...linkValsFromNorm(n, extDup.listingId, extDup, now));
            historyStmt.run(extDup.listingId, now, n.price_byn, n.price_usd, source, n.source_id);
            stats.externalLinked++;
            stats[`${source}ExternalLinked`]++;
            upsertExternalItem(n, extDup.listingId);
            continue;
          }
          insertListingStmt.run(...listingInsertVals(n, now));
          historyStmt.run(n.ad_id, now, n.price_byn, n.price_usd, source, n.source_id);
          upsertExternalItem(n, n.ad_id);
          if (quietFirstScan) {
            // большой первый скан площадки — просто наполняем базу, без событий «новое»
            stats[`${source}Initial`]++;
          } else {
            pushEvent({
              type: 'new', ad_id: n.ad_id, listing: n, source, source_id: n.source_id,
              currency: n.currency, newUsd: n.price_usd, newByn: n.price_byn, newNative: n.price_native,
              message: `Новое объявление на ${label}: ${n.subject} — ${priceLabel(n)}`,
              url: n.url,
            });
            stats.new++;
            stats[`${source}New`]++;
          }
        }
      }
      for (const s of EXTERNAL_SOURCES) {
        if (!sourceFetchedAny[s]) continue;
        d.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(
          `${s}_initialized`,
          '1',
        );
      }

      // 3. Снятые объявления: были активны в просканированной географии, но не встретились в выдаче.
      //    Объявления из других городов/районов, которые в этом запуске не сканировались, не трогаем.
      //    Для внешних площадок снимаем только там, где выдача загрузилась полностью (coverage)
      //    и без редиректа на чужой раздел; неполные выдачи (irr.by > 60 карточек) coverage не дают.
      const coverage = [];
      for (const fr of fetched) {
        if (!fr.ok || !Array.isArray(fr.coverage)) continue;
        for (const c of fr.coverage) {
          coverage.push({
            source: fr.task.source,
            region: Number(c.region),
            area: c.area == null ? null : Number(c.area),
            category: c.category == null ? null : String(c.category),
          });
        }
      }
      const sourceCovers = (source, row) => {
        const region = Number(row.region_code);
        const area = row.area_code == null ? null : Number(row.area_code);
        const category = row.category == null ? null : String(row.category);
        return coverage.some(
          (c) =>
            c.source === source &&
            c.region === region &&
            (c.category == null || category == null || c.category === category) &&
            (c.area == null || c.area === area),
        );
      };

      const activeRows = d
        .prepare(
          `SELECT ad_id, source, source_id, category, subject, house_type, house_type_code, size_m2, plot_sotki,
                  district, region, region_code, area_code, price_usd, price_byn, price_native, currency, url
           FROM listings WHERE status = ?`,
        )
        .all('active');
      const markRemoved = d.prepare(
        `UPDATE listings
         SET status = 'removed', removed_at = ?, last_change_at = ?,
             prev_removed_at = ?, prev_removed_price_usd = ?, prev_removed_price_byn = ?,
             prev_removed_price_native = ?, prev_removed_currency = ?
         WHERE ad_id = ?`,
      );
      for (const l of activeRows) {
        const source = l.source || 'kufar';
        if (source === 'kufar') {
          if (!inScanTargets(l, targetsByRegion)) continue;
          if (seenKufarIds.has(l.ad_id)) continue;
          markRemoved.run(now, now, now, l.price_usd ?? null, l.price_byn ?? null, nativeOfRow(l), l.currency || '', l.ad_id);
          pushEvent({
            type: 'removed', ad_id: l.ad_id, listing: l, source: 'kufar', source_id: l.ad_id,
            currency: l.currency, oldUsd: l.price_usd, oldByn: l.price_byn, oldNative: nativeOfRow(l),
            message: `Снято / продано: ${l.subject} (последняя цена ${fmtUsd(l.price_usd)})`,
            url: l.url,
          });
          stats.removed++;
          continue;
        }
        if (!seenBySource[source]) continue;
        if (!sourceCovers(source, l)) continue; // выдача площадки не загрузилась полностью — не трогаем
        if (seenBySource[source].has(Number(l.source_id))) continue;
        markRemoved.run(now, now, now, l.price_usd ?? null, l.price_byn ?? null, nativeOfRow(l), l.currency || '', l.ad_id);
        pushEvent({
          type: 'removed', ad_id: l.ad_id, listing: l, source, source_id: l.source_id,
          currency: l.currency, oldUsd: l.price_usd, oldByn: l.price_byn, oldNative: nativeOfRow(l),
          message: `Снято / продано на ${SOURCE_LABEL[source] || source}: ${l.subject} (последняя цена ${priceLabel(l)})`,
          url: l.url,
        });
        stats.removed++;
        stats[`${source}Removed`]++;
      }

      // Снятые с продажи дубли внешних площадок (сама карточка Kufar при этом остаётся в продаже)
      const activeLinks = d.prepare("SELECT * FROM listing_sources WHERE status = 'active'").all();
      const markLinkRemoved = d.prepare(
        `UPDATE listing_sources
         SET status = 'removed', removed_at = ?, last_change_at = ?,
             prev_removed_at = ?, prev_removed_price_usd = ?, prev_removed_price_byn = ?,
             prev_removed_price_native = ?, prev_removed_currency = ?
         WHERE id = ?`,
      );
      for (const s of activeLinks) {
        const source = s.source || '';
        if (!seenBySource[source]) continue;
        if (!sourceCovers(source, s)) continue;
        if (seenBySource[source].has(Number(s.source_id))) continue;
        markLinkRemoved.run(now, now, now, s.price_usd ?? null, s.price_byn ?? null, s.price_native ?? null, s.currency || '', s.id);
        stats[`${source}UnlinkedRemoved`]++;
      }

      // 3b. Консолидация дублей между внешними площадками: если один объект уже есть в базе
      //     несколькими отдельными основными карточками (Realt.by / IRR.BY / Domovita.by),
      //     объединяем их в одну группу. Проход идемпотентен: уже связанные карточки пропускаются,
      //     дубли внутри одной площадки не объединяются.
      {
        const clusterItems = [];
        for (const r of d.prepare("SELECT * FROM listings WHERE source <> 'kufar' AND status = 'active'").all()) {
          const item = makeExternalIndexItem(r, r.ad_id);
          if (item) clusterItems.push(item);
        }
        for (const r of d
          .prepare(
            `SELECT ls.* FROM listing_sources ls JOIN listings l ON l.ad_id = ls.listing_id
             WHERE ls.status = 'active' AND l.status = 'active'`,
          )
          .all()) {
          const item = makeExternalIndexItem(r, r.listing_id);
          if (item) clusterItems.push(item);
        }
        if (clusterItems.length > 1) {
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
              if (Number(a.listingId) === Number(b.listingId)) continue; // уже одна группа
              const sa = a.k?.source || '';
              const sb = b.k?.source || '';
              if (!sa || !sb || sa === sb) continue;
              if (isDismissedPair(sa, a.k?.source_id, sb, b.k?.source_id)) continue; // только между разными площадками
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
          const getPrimaryRow = d.prepare('SELECT * FROM listings WHERE ad_id = ?');
          for (const items of clusters.values()) {
            const groupIds = [...new Set(items.map((it) => Number(it.listingId)).filter((x) => Number.isFinite(x) && x > 0))];
            if (groupIds.length < 2) continue;
            const candidates = groupIds
              .map((id) => getPrimaryRow.get(id))
              .filter((r) => r && r.status === 'active');
            if (candidates.length < 2) continue;
            // Основная карточка: Kufar важнее; среди внешних — раньше появившаяся в трекере.
            candidates.sort((x, y) => {
              const xk = (x.source || 'kufar') === 'kufar' ? 0 : 1;
              const yk = (y.source || 'kufar') === 'kufar' ? 0 : 1;
              if (xk !== yk) return xk - yk;
              const fs = String(x.first_seen || '').localeCompare(String(y.first_seen || ''));
              if (fs !== 0) return fs;
              return Number(x.ad_id) - Number(y.ad_id);
            });
            const canonical = candidates[0];
            for (const other of candidates.slice(1)) {
              if ((other.source || 'kufar') === 'kufar') continue; // карточки Kufar между собой не сливаем
              const otherId = Number(other.ad_id);
              let match = null;
              for (const [key, m] of edges) {
                const [ga, gb] = key.split('|').map(Number);
                const partner = ga === otherId ? gb : gb === otherId ? ga : null;
                if (partner != null && groupIds.includes(partner)) {
                  match = m;
                  break;
                }
              }
              mergePrimary(other, canonical.ad_id, match);
              stats.externalMerged++;
            }
          }
        }
      }

      // 4. Снимки рынка (только по уникальным объектам: listings, без привязанных дублей)
      const allActive = d
        .prepare("SELECT region_code, area_code, house_type_code, price_usd, price_byn, size_m2, plot_sotki FROM listings WHERE status = 'active'")
        .all();
      const snapshotStmt = d.prepare(
        `INSERT INTO market_snapshots (ts, scope, house_type, active_count, median_usd, avg_usd, p25_usd, p75_usd, median_usd_m2, avg_usd_m2, median_byn)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const saveSnapshot = (scope, type, list) => {
        const s = buildSnapshot(list, now, scope, type);
        snapshotStmt.run(
          s.ts, s.scope, s.house_type, s.active_count, s.median_usd, s.avg_usd, s.p25_usd, s.p75_usd,
          s.median_usd_m2, s.avg_usd_m2, s.median_byn,
        );
      };
      const inScope = allActive.filter((r) => inScanTargets(r, targetsByRegion));
      const groupsFor = (list) => {
        const map = new Map([['', list]]);
        const byPlot = PROFILE.breakdown === 'plotRanges';
        for (const r of list) {
          let t;
          if (byPlot) {
            // Участки: разбивка снимков по диапазонам площади участка (код диапазона)
            const range = plotRangeOf(r.plot_sotki, PROFILE);
            t = range ? range.code : '';
          } else {
            t = r.house_type_code || '';
          }
          if (!t) continue;
          if (!map.has(t)) map.set(t, []);
          map.get(t).push(r);
        }
        return map;
      };
      for (const [type, list] of groupsFor(inScope)) saveSnapshot('all', type, list);
      for (const t of targets) {
        const list = inScope.filter((r) =>
          t.ar == null ? r.region_code === t.rgn : r.region_code === t.rgn && r.area_code === t.ar,
        );
        for (const [type, sub] of groupsFor(list)) saveSnapshot(t.scope, type, sub);
      }

      // 5. Запись о скане
      const r = d
        .prepare(
          `INSERT INTO scan_runs (started_at, finished_at, ok, pages, fetched, total_reported, new_count, changed_count, removed_count, trigger, error, duration_ms)
           VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
        )
        .run(
          startedAt, now, progress.pages, progress.fetched, totalReported || null, stats.new,
          stats.changed + stats.reappeared, stats.removed, trigger, Date.now() - startedMs,
        );
      runId = Number(r.lastInsertRowid);

      d.prepare('DELETE FROM scan_runs WHERE id NOT IN (SELECT id FROM scan_runs ORDER BY id DESC LIMIT 200)').run();
      return { stats, events };
    });

    // 6. Уведомления в Telegram (после коммита)
    const { stats, events } = outcome;
    if (newAlerts.length && settings.telegramToken && settings.telegramChatId) {
      try {
        const text =
          `⚠️ <b>${escHtml(PROFILE.tgTitle)}</b>: проверка площадок\n\n` +
          newAlerts.map((a) => `• ${escHtml(a.message)}`).join('\n');
        await sendTelegram(settings.telegramToken, settings.telegramChatId, text);
      } catch {
        /* ошибка отправки предупреждения не должна ломать скан */
      }
    }
    try {
      const toNotify = events.filter((e) => {
        if (!settings.notify[e.type]) return false;
        return matchesSettingsFilters(
          {
            house_type_code: e.house_type_code,
            region_code: e.region_code,
            area_code: e.area_code,
            price_usd: e.type === 'price_up' ? e.new_price_usd : (e.new_price_usd ?? e.old_price_usd),
            size_m2: e.size_m2,
            plot_sotki: e.plot_sotki,
            company_ad: e.company_ad,
            currency: e.currency,
            price_native: e.price_native,
            initial_price_native: e.initial_price_native,
            initial_price_usd: e.initial_price_usd,
          },
          settings,
        );
      });
      if (toNotify.length && settings.telegramToken && settings.telegramChatId) {
        await notifyTelegram(settings, formatEventsMessage(toNotify, new Date()));
      }
    } finally {
      db.prepare('UPDATE events SET notified = 1 WHERE notified = 0').run();
    }

    progress.phase = 'done';
    return {
      ok: true,
      runId,
      durationMs: Date.now() - startedMs,
      pages: progress.pages,
      fetched: progress.fetched,
      totalReported,
      warnings,
      alerts,
      ...stats,
    };
  } catch (err) {
    const message = err?.message || String(err);
    try {
      db.prepare(
        `INSERT INTO scan_runs (started_at, finished_at, ok, pages, fetched, total_reported, trigger, error, duration_ms)
         VALUES (?, ?, 0, ?, ?, NULL, ?, ?, ?)`,
      ).run(startedAt, new Date().toISOString(), progress.pages, progress.fetched, trigger, message, Date.now() - startedMs);
    } catch {
      /* ignore */
    }
    return { ok: false, error: message };
  } finally {
    setMeta('scan_lock', null);
  }
}
