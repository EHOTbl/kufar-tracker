import { REGION_NAME, areasForRegion } from './locations.js';
import { HOUSE_TYPE_NAME, PROFILE } from './config.js';

/**
 * Realt.by: публичные HTML-страницы выдачи, JSON лежит в <script id="__NEXT_DATA__">.
 * Внутренний GraphQL (/bff/graphql) не используем — он запрещён в robots.txt.
 */
export const REALT_BASE = 'https://realt.by';

// UUID области в фильтре addressV2. Минск и Минская область на Realt.by отдаются одним
// набором (UUID 499f06b8…): город Минск отличается по townName, остальное — Минская область.
export const REALT_REGIONS = {
  1: { uuid: '499ef96d-7b00-11eb-8943-0cc47adabd66', regionSlug: 'brest-region', naturalRegions: [1] },
  2: { uuid: '499f02f0-7b00-11eb-8943-0cc47adabd66', regionSlug: 'gomel-region', naturalRegions: [2] },
  3: { uuid: '499f04f0-7b00-11eb-8943-0cc47adabd66', regionSlug: 'grodno-region', naturalRegions: [3] },
  4: { uuid: '499f085c-7b00-11eb-8943-0cc47adabd66', regionSlug: 'mogilev-region', naturalRegions: [4] },
  5: { uuid: '499f06b8-7b00-11eb-8943-0cc47adabd66', regionSlug: '', naturalRegions: [5, 7] },
  6: { uuid: '499eff50-7b00-11eb-8943-0cc47adabd66', regionSlug: 'vitebsk-region', naturalRegions: [6] },
  7: { uuid: '499f06b8-7b00-11eb-8943-0cc47adabd66', regionSlug: '', naturalRegions: [5, 7] },
};

// objectType Realt.by → код вида объекта Kufar (как в HOUSE_TYPES)
export const REALT_OBJECT_TYPE = { ...PROFILE.realtObjectType };

export const REALT_CATEGORY_TAIL = { ...PROFILE.realtCategoryTail };

export const REALT_OBJECT_URL_TAIL = { ...PROFILE.realtObjectUrlTail };

const DEFAULT_REALT_CATEGORY = PROFILE.realtCategories[0];

export const PRICE_DIFF_ABS_USD = 50;
export const PRICE_DIFF_PCT = 0.5;

// Первичные карточки Realt.by хранятся в listings с ad_id из отдельного диапазона,
// чтобы никогда не пересечься с числовыми id Kufar (они сейчас ~1,1 млрд).
export const REALT_AD_ID_BASE = 2_000_000_000;
export const realtAdId = (code) => REALT_AD_ID_BASE + Number(code);
// Следующий диапазон (3_000_000_000+) занят irr.by, поэтому верхняя граница важна
export const isRealtAdId = (id) => {
  const n = Number(id);
  return n >= REALT_AD_ID_BASE && n < 3_000_000_000;
};

const HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'ru-RU,ru;q=0.9,en;q=0.8',
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Вытаскивает объекты выдачи из HTML страницы Realt.by.
 * Возвращает null, если страница не похожа на страницу с __NEXT_DATA__.
 */
export function parseRealtNextData(html) {
  const m = /<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/.exec(String(html || ''));
  if (!m) return null;
  let data;
  try {
    data = JSON.parse(m[1]);
  } catch {
    return null;
  }
  const p = data?.props?.pageProps;
  if (!p || !Array.isArray(p.objects)) return null;
  const total = Number(p.totalCount);
  const pageSize = Number(p.pagination?.pageSize);
  return {
    objects: p.objects,
    totalCount: Number.isFinite(total) ? total : null,
    pageSize: Number.isFinite(pageSize) && pageSize > 0 ? pageSize : 30,
  };
}

function realSearchUrl({ regionSlug = '', category = DEFAULT_REALT_CATEGORY, page = 1 } = {}) {
  const tail = REALT_CATEGORY_TAIL[category] || REALT_CATEGORY_TAIL[DEFAULT_REALT_CATEGORY];
  const base = regionSlug ? `${REALT_BASE}/${regionSlug}/sale/${tail}/` : `${REALT_BASE}/sale/${tail}/`;
  return page > 1 ? `${base}?page=${page}` : base;
}

/** Одна страница выдачи Realt.by (с ретраями) */
export async function fetchRealtPage({ regionSlug = '', category = DEFAULT_REALT_CATEGORY, page = 1 } = {}) {
  const url = realSearchUrl({ regionSlug, category, page });
  let lastErr = null;
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const res = await fetch(url, { headers: HEADERS, redirect: 'follow', signal: AbortSignal.timeout(30000) });
      if (res.status === 429 || res.status >= 500) {
        throw new Error(`Realt.by временно недоступен (HTTP ${res.status})`);
      }
      if (!res.ok) {
        const err = new Error(`Realt.by HTTP ${res.status}: ${url}`);
        err.fatal = true;
        throw err;
      }
      const html = await res.text();
      const parsed = parseRealtNextData(html);
      if (!parsed) {
        const err = new Error('Realt.by: не удалось разобрать страницу выдачи (нет __NEXT_DATA__)');
        err.fatal = true;
        throw err;
      }
      return parsed;
    } catch (err) {
      lastErr = err;
      if (err.fatal || attempt === 4) break;
      await sleep(1000 * 2 ** (attempt - 1));
    }
  }
  throw lastErr;
}

/**
 * Полный обход категории (дома/коттеджи или дачи) в области.
 * onPage({ page, added, fetched, total }) вызывается после каждой страницы.
 */
export async function fetchRealtScope({ regionSlug = '', category = DEFAULT_REALT_CATEGORY, onPage = null } = {}) {
  const collected = [];
  const seen = new Set();
  let page = 0;
  let totalReported = null;

  for (let guard = 0; guard < 300; guard++) {
    page++;
    const res = await fetchRealtPage({ regionSlug, category, page });
    if (totalReported == null) totalReported = res.totalCount;
    let added = 0;
    for (const obj of res.objects) {
      const code = Number(obj?.code);
      if (!Number.isFinite(code) || seen.has(code)) continue;
      seen.add(code);
      collected.push(obj);
      added++;
    }
    if (onPage) onPage({ page, added, fetched: collected.length, total: totalReported });
    // Пустая страница, страница из одних повторов (сервер проигнорировал page) или всё собрано
    if (!res.objects.length || added === 0) break;
    if (totalReported != null && collected.length >= totalReported) break;
    await sleep(250);
  }

  return { objects: collected, pages: page, totalReported };
}

/** География из настроек → группы запросов к Realt.by (области с общим UUID объединяются) */
export function buildRealtFetchGroups(settings) {
  const regions = [...new Set(settings.regions || [])].map(Number).sort((a, b) => a - b).filter((c) => REALT_REGIONS[c]);
  const groups = new Map();
  for (const rgn of regions) {
    const info = REALT_REGIONS[rgn];
    if (!groups.has(info.uuid)) {
      const areasByRegion = new Map();
      for (const r of info.naturalRegions) {
        const selected = new Set(
          (settings.areas || [])
            .map(Number)
            .filter((id) => areasForRegion(r).some((a) => a.id === id)),
        );
        areasByRegion.set(r, { selected, all: areasForRegion(r).map((a) => a.id) });
      }
      groups.set(info.uuid, {
        uuid: info.uuid,
        regionSlug: info.regionSlug,
        naturalRegions: [...info.naturalRegions],
        selectedRegions: [],
        areasByRegion,
      });
    }
    groups.get(info.uuid).selectedRegions.push(rgn);
  }
  return [...groups.values()];
}

const normText = (s) =>
  String(s || '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/\s*-\s*/g, '-')
    .replace(/\s+/g, ' ')
    .trim();

/** Код города/района Kufar для объекта Realt.by (по названию города и района) */
export function mapRealtAreaCode(regionCode, obj) {
  const region = Number(regionCode);
  const areas = areasForRegion(region);
  if (!areas.length) return null;

  const town = normText(obj?.townName);
  if (town) {
    const city = areas.find((a) => a.kind === 'city' && normText(a.name) === town);
    if (city) return city.id;
  }

  const districtRaw = normText(obj?.stateDistrictName);
  if (districtRaw) {
    const stripRayon = (name) => normText(name).replace(/\s+район$/, '');
    const district = areas.find((a) => a.kind === 'district' && stripRayon(a.name) === districtRaw);
    if (district) return district.id;
  }

  // Минск: в Kufar районы города, на Realt.by район у объекта может не приходить
  if (region === 7) return null;

  const other = areas.find((a) => a.kind === 'other');
  return other ? other.id : null;
}

/** Определяет область и код города/района Kufar для объекта Realt.by */
export function mapRealtGeo(obj, naturalRegions) {
  const regions = (Array.isArray(naturalRegions) ? naturalRegions : [naturalRegions]).map(Number);
  let regionCode;
  if (regions.includes(5) && regions.includes(7)) {
    regionCode = normText(obj?.townName) === 'минск' ? 7 : 5;
  } else {
    regionCode = regions[0];
  }
  return { region_code: regionCode, area_code: mapRealtAreaCode(regionCode, obj) };
}

/** Подходит ли объект Realt.by под выбранную в настройках географию (области + города/районы) */
export function realtGeoInTargets(geo, group) {
  if (!group.selectedRegions.includes(geo.region_code)) return false;
  const info = group.areasByRegion.get(geo.region_code);
  if (info && info.selected.size) return geo.area_code != null && info.selected.has(geo.area_code);
  return true;
}

const toNum = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const toPositive = (v) => {
  const n = toNum(v);
  return n !== null && n > 0 ? n : null;
};

function realCurrency(code) {
  const c = Number(code);
  if (c === 840) return 'USD';
  if (c === 933) return 'BYR';
  if (c === 978) return 'EUR';
  if (c === 112) return 'BYR'; // старый код BYR — родную цену берём из priceRates['933']
  return '';
}

function realObjectUrl(regionCode, category, code) {
  const info = REALT_REGIONS[Number(regionCode)];
  const prefix = info && info.regionSlug ? `/${info.regionSlug}` : '';
  const tail = REALT_OBJECT_URL_TAIL[Number(category)] || REALT_OBJECT_URL_TAIL[DEFAULT_REALT_CATEGORY];
  return `${REALT_BASE}${prefix}/${tail}/object/${code}/`;
}

function fmtIsoDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return String(iso);
  return d.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric' });
}

/**
 * Преобразует объект Realt.by в плоскую структуру, совместимую с объявлениями Kufar/БД.
 * geo: { region_code, area_code } — результат mapRealtGeo.
 */
export function normalizeRealt(obj, geo = {}) {
  const code = Number(obj?.code);
  const regionCode = Number(geo.region_code ?? obj?.regionCode ?? null) || null;
  const areaCode = geo.area_code != null ? Number(geo.area_code) : null;
  const rawCategory = Number(obj?.category);
  const category = PROFILE.realtCategories.includes(rawCategory) ? rawCategory : DEFAULT_REALT_CATEGORY;
  const curNum = Number(obj?.priceCurrency);
  let currency = realCurrency(curNum);
  let priceNative = toPositive(obj?.price);
  const rates = obj?.priceRates || {};
  let priceUsd = toPositive(rates['840']);
  let priceByn = toPositive(rates['933']);
  if (curNum === 112) {
    // Старый BYR: price может быть в старых рублях, родную цену берём из пересчёта в BYN
    priceNative = priceByn ?? priceNative;
    currency = 'BYR';
  }
  if (priceUsd == null && currency === 'USD') priceUsd = priceNative;
  if (priceByn == null && currency === 'BYR') priceByn = priceNative;
  if (!currency) currency = priceUsd != null && priceByn != null ? '' : priceNative != null ? 'USD' : '';

  const objectType = Number(obj?.objectType);
  const houseTypeCode = PROFILE.hasHouseTypes
    ? REALT_OBJECT_TYPE[objectType] || (category === 13 ? '10' : '1')
    : PROFILE.defaultHouseTypeCode;
  const houseType = PROFILE.hasHouseTypes ? HOUSE_TYPE_NAME[houseTypeCode] || '' : PROFILE.defaultHouseType;

  const title = String(obj?.title || '').replace(/\s+/g, ' ').trim();
  const headline = String(obj?.headline || '').replace(/\s+/g, ' ').trim();
  const fallbackSubject = [houseType || (category === 13 ? 'Дача' : 'Дом'), obj?.townName || ''].filter(Boolean).join(', ');
  let subject = title || headline || fallbackSubject;
  if (subject.length > 160) subject = `${subject.slice(0, 157).trimEnd()}…`;

  const regionName = REGION_NAME[regionCode] || String(obj?.stateRegionName || '').replace(/Могилевская/g, 'Могилёвская');
  const address = String(
    obj?.address || [obj?.townName, obj?.streetName].filter(Boolean).join(' '),
  )
    .replace(/\s+/g, ' ')
    .trim();
  // Район для карточки: как в Kufar — «Могилевский район», а не просто «Могилевский»
  const areaRow = areaCode != null ? areasForRegion(regionCode).find((a) => a.id === areaCode) : null;
  const areaName = areaRow
    ? areaRow.name
    : String(obj?.stateDistrictName || obj?.townName || '').trim();
  const loc = Array.isArray(obj?.location) && obj.location.length >= 2 ? obj.location : null;
  const images = Array.isArray(obj?.images) ? obj.images.filter(Boolean) : [];
  const description = String(obj?.description || '').trim();

  const params = [];
  if (houseType) params.push({ p: 'realt_object_type', pl: 'Тип объекта', v: houseType });
  if (PROFILE.hasHouseTypes && obj?.areaTotal != null) params.push({ p: 'realt_area_total', pl: 'Общая площадь, м²', v: obj.areaTotal });
  if (obj?.areaLand != null) params.push({ p: 'realt_area_land', pl: 'Площадь участка, соток', v: obj.areaLand });
  if (PROFILE.hasHouseTypes && obj?.rooms != null) params.push({ p: 'realt_rooms', pl: 'Комнат', v: obj.rooms });
  if (PROFILE.hasHouseTypes && obj?.levels != null) params.push({ p: 'realt_levels', pl: 'Этажей', v: obj.levels });
  if (PROFILE.hasHouseTypes && obj?.buildingYear != null) params.push({ p: 'realt_year', pl: 'Год постройки', v: obj.buildingYear });
  if (obj?.stateDistrictName) params.push({ p: 'realt_district', pl: 'Район', v: obj.stateDistrictName });
  if (obj?.townName) params.push({ p: 'realt_town', pl: 'Населённый пункт', v: obj.townName });
  if (obj?.agencyName) params.push({ p: 'realt_agency', pl: 'Агентство', v: obj.agencyName });
  if (obj?.contactName) params.push({ p: 'realt_contact', pl: 'Контактное лицо', v: String(obj.contactName).trim() });
  if (obj?.updatedAt) params.push({ p: 'realt_updated', pl: 'Обновлено на Realt.by', v: fmtIsoDate(obj.updatedAt) });

  const seller = String(obj?.agencyName || obj?.companyName || obj?.contactName || '').trim();
  const companyAd = obj?.agencyName || obj?.companyName ? 1 : 0;

  return {
    ad_id: realtAdId(code),
    code,
    source: 'realt',
    source_id: code,
    subject,
    url: realObjectUrl(regionCode, category, code),
    category: String(category),
    house_type: houseType,
    house_type_code: houseTypeCode,
    price_native: priceNative,
    price_byn: priceByn,
    price_usd: priceUsd,
    currency,
    region: regionName,
    region_code: regionCode,
    area_code: areaCode,
    district: areaName,
    address,
    rooms: PROFILE.hasHouseTypes && obj?.rooms != null ? String(obj.rooms) : '',
    size_m2: PROFILE.hasHouseTypes ? toPositive(obj?.areaTotal) : null,
    plot_sotki: toPositive(obj?.areaLand),
    year_built: PROFILE.hasHouseTypes && toPositive(obj?.buildingYear) != null ? Math.round(Number(obj.buildingYear)) : null,
    walls: '',
    lat: loc ? Number(loc[1]) || null : null,
    lon: loc ? Number(loc[0]) || null : null,
    image_url: images.length ? String(images[0]) : null,
    body_short: description.slice(0, 4000),
    seller,
    company_ad: companyAd,
    list_time: obj?.createdAt || null,
    params_json: JSON.stringify(params),
  };
}

// ---------------------------------------------------------------------------
// Сопоставление дублей Realt.by ↔ Kufar
// ---------------------------------------------------------------------------

const matchWords = (s) =>
  String(s || '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[^a-zа-я0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);

function shingles4(text) {
  const w = matchWords(text);
  const set = new Set();
  for (let i = 0; i + 4 <= w.length; i++) set.add(w.slice(i, i + 4).join(' '));
  return set;
}

function haversine(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const toR = Math.PI / 180;
  const dLat = (lat2 - lat1) * toR;
  const dLon = (lon2 - lon1) * toR;
  const a =
    Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * toR) * Math.cos(lat2 * toR) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

const nearValue = (a, b, tol) => {
  if (a == null || b == null) return null;
  const x = Number(a);
  const y = Number(b);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return Math.abs(x - y) <= Math.max(tol.abs, tol.rel * Math.max(Math.abs(x), Math.abs(y)));
};

const realtMatchText = (row) =>
  ` ${matchWords(`${row.body_short || ''} ${row.subject || ''} ${row.address || ''}`).join(' ')} `;

/** Элемент индекса для стороны Kufar (шинглы короткого описания Kufar) */
export function makeKufarIndexItem(row) {
  if (!row || row.lat == null || row.lon == null) return null;
  const lat = Number(row.lat);
  const lon = Number(row.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const sh = shingles4(row.body_short || '');
  return { k: row, lat, lon, sh, shCount: sh.size };
}

/** Элемент индекса для стороны Realt.by (полный текст описания, заголовок, адрес) */
export function makeRealtIndexItem(row) {
  if (!row || row.lat == null || row.lon == null) return null;
  const lat = Number(row.lat);
  const lon = Number(row.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  return { k: row, lat, lon, text: realtMatchText(row) };
}

/** Готовит индекс объявлений Kufar для быстрого поиска дублей */
export function buildKufarMatchIndex(rows) {
  const out = [];
  for (const r of rows || []) {
    const item = makeKufarIndexItem(r);
    if (item) out.push(item);
  }
  return out;
}

/** Готовит индекс первичных объявлений Realt.by (для обратного поиска: новое Kufar → Realt) */
export function buildRealtMatchIndex(rows) {
  const out = [];
  for (const r of rows || []) {
    const item = makeRealtIndexItem(r);
    if (item) out.push(item);
  }
  return out;
}

// Минимальная доля совпавших шинглов, которая считается текстовым сигналом.
// Всё, что ниже, — «описания не совпали» (как будто текста нет): тогда дубль
// определяется по координатам, площади и участку.
const EXTERNAL_MIN_CONTAIN = 0.35;

/**
 * Элемент индекса внешней карточки (Realt.by / IRR.BY / Domovita.by) для поиска дублей
 * между внешними площадками: хранит и шинглы описания, и полный текст (описание + заголовок + адрес).
 * listingId — id основной карточки группы (для первичной карточки это её ad_id, для дубля — listing_id).
 */
export function makeExternalIndexItem(row, listingId = null) {
  if (!row || row.lat == null || row.lon == null) return null;
  const lat = Number(row.lat);
  const lon = Number(row.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const bodyShort = row.body_short || '';
  const sh = shingles4(bodyShort);
  const fullText = realtMatchText(row);
  // ??? ????????/?????? ???????? (Domovita ????? ???? 1-2 ?????) ?????????? ?????? ??????? ??????.
  // ??? ??????? ? ????????????? ?????? ?????? ?????? ??? fallback (? IRR ???????? ????? ?? ???????? ? Realt).
  const fullSh = shingles4(fullText);
  const lid = listingId ?? row.ad_id ?? row.listing_id ?? null;
  return {
    k: row,
    listingId: lid == null || !Number.isFinite(Number(lid)) ? null : Number(lid),
    lat,
    lon,
    sh,
    shCount: sh.size,
    fullSh,
    fullShCount: fullSh.size,
    text: fullText,
  };
}

/** Готовит индекс внешних карточек для поиска дублей между площадками */
export function buildExternalMatchIndex(rows, listingIdOf = null) {
  const out = [];
  for (const r of rows || []) {
    const lid = typeof listingIdOf === 'function' ? listingIdOf(r) : null;
    const item = makeExternalIndexItem(r, lid);
    if (item) out.push(item);
  }
  return out;
}

/**
 * Сравнивает две внешние карточки (элементы makeExternalIndexItem) как дубль.
 * Возвращает { score, dist, contain, sizeOk, landOk } или null.
 * Текстовое совпадение ищется в обе стороны (шинглы любой из карточек в тексте другой);
 * слабое совпадение (< 35%) считается отсутствием текста, чтобы не мешать фолбэку
 * по координатам + площади + участку (у Domovita часто 1–2 слова описания, у Realt — пустое).
 */
export function matchExternalItems(a, b) {
  if (!a || !b) return null;
  const cfg = PROFILE.duplicate;
  const dt = haversine(a.lat, a.lon, b.lat, b.lon);
  if (dt > cfg.maxDist) return null;
  const sizeOk = cfg.sizeTol ? nearValue(a.k.size_m2, b.k.size_m2, cfg.sizeTol) : null;
  const landOk = nearValue(a.k.plot_sotki, b.k.plot_sotki, cfg.landTol);
  if (cfg.mode === 'land' && landOk === false) return null;
  if (cfg.mode !== 'land' && sizeOk === false) return null;
  const variants = [
    containment(a.sh, a.shCount, b.text),
    containment(b.sh, b.shCount, a.text),
    containment(a.fullSh, a.fullShCount, b.text),
    containment(b.fullSh, b.fullShCount, a.text),
  ].filter((v) => v != null);
  const best = variants.length ? Math.max(...variants) : -1;
  const contain = best >= EXTERNAL_MIN_CONTAIN ? best : null;
  const score = scorePair(dt, sizeOk, landOk, contain);
  if (score == null) return null;
  return { score, dist: dt, contain, sizeOk: sizeOk === true, landOk: landOk === true };
}

/**
 * Ищет дубль внешнего объявления среди других внешних карточек (только с другой площадки:
 * дубли внутри одной площадки не объединяем). Возвращает
 * { k, listingId, score, dist, contain, sizeOk, landOk } или null.
 */
export function findExternalDuplicate(candidate, externalIndex) {
  const cItem = makeExternalIndexItem(candidate);
  if (!cItem) return null;
  const cSrc = candidate.source || '';
  let best = null;
  for (const item of externalIndex || []) {
    if (item === cItem) continue;
    const itemSrc = item.k?.source || '';
    if (!cSrc || !itemSrc || itemSrc === cSrc) continue;
    const m = matchExternalItems(cItem, item);
    if (m && (!best || m.score > best.score)) {
      best = { k: item.k, listingId: item.listingId ?? null, ...m };
    }
  }
  return best;
}

function scorePair(dist, sizeOk, landOk, contain) {
  const cfg = PROFILE.duplicate;
  if (dist > cfg.maxDist) return null;
  if (cfg.mode === 'land') {
    // ???????: ??? ?????????? ??????? ???? (size_m2), ??????? ??????? ? ????????
    if (landOk === false) return null;
    let score = Math.max(0, (cfg.maxDist - dist) / cfg.maxDist) * 0.35;
    if (contain != null) score += contain;
    if (landOk === true) score += 0.25;
    const strong =
      (contain != null && contain >= 0.6 && dist <= cfg.maxDist) ||
      (contain != null && contain >= 0.35 && dist <= 40 && landOk === true) ||
      (contain != null && contain >= 0.5 && dist <= 50) ||
      (contain == null && dist <= 25 && landOk !== false);
    return strong ? score : null;
  }
  if (sizeOk === false) return null;
  let score = Math.max(0, (cfg.maxDist - dist) / cfg.maxDist) * 0.3;
  if (contain != null) score += contain;
  if (sizeOk === true) score += 0.3;
  if (landOk === true) score += 0.2;
  const strong =
    (contain != null && contain >= 0.6 && dist <= 120) ||
    (contain != null && contain >= 0.35 && dist <= 40 && sizeOk === true) ||
    (contain != null && contain >= 0.5 && dist <= 50) ||
    (contain != null && contain >= EXTERNAL_MIN_CONTAIN && dist <= 15 && sizeOk !== false && landOk !== false) ||
    (contain == null && dist <= 25 && sizeOk === true && landOk === true) ||
    (contain == null && dist <= 15 && sizeOk !== false && landOk !== false);
  return strong ? score : null;
}

function containment(shingles, shCount, text) {
  if (shCount < 3) return null;
  let hit = 0;
  for (const s of shingles) if (text.includes(` ${s} `)) hit++;
  return hit / shCount;
}

/**
 * Ищет лучшее объявление Kufar-дубль для нормализованного Realt-объявления.
 * Эвристика проверена на реальных данных: координаты (до 200 м), площадь, участок,
 * совпадение описания (4-словные шинглы body_short Kufar в тексте Realt).
 * Возвращает { k, score, dist, contain, sizeOk, landOk } или null.
 */
export function findKufarDuplicate(realt, index) {
  if (!realt || realt.lat == null || realt.lon == null) return null;
  const rLat = Number(realt.lat);
  const rLon = Number(realt.lon);
  if (!Number.isFinite(rLat) || !Number.isFinite(rLon)) return null;
  const cfg = PROFILE.duplicate;
  const rtext = realtMatchText(realt);
  let best = null;
  for (const item of index || []) {
    const dt = haversine(rLat, rLon, item.lat, item.lon);
    if (dt > cfg.maxDist) continue;
    const sizeOk = cfg.sizeTol ? nearValue(realt.size_m2, item.k.size_m2, cfg.sizeTol) : null;
    const landOk = nearValue(realt.plot_sotki, item.k.plot_sotki, cfg.landTol);
    const contain = containment(item.sh, item.shCount, rtext);
    const score = scorePair(dt, sizeOk, landOk, contain);
    if (score != null && (!best || score > best.score)) {
      best = { k: item.k, score, dist: dt, contain, sizeOk: sizeOk === true, landOk: landOk === true };
    }
  }
  return best;
}

/**
 * Обратный поиск: для нового объявления Kufar ищет дубль среди первичных карточек Realt.by.
 * Возвращает { k, score, dist, contain, sizeOk, landOk } или null.
 */
export function findRealtDuplicate(kufar, realtIndex) {
  if (!kufar || kufar.lat == null || kufar.lon == null) return null;
  const kLat = Number(kufar.lat);
  const kLon = Number(kufar.lon);
  if (!Number.isFinite(kLat) || !Number.isFinite(kLon)) return null;
  const cfg = PROFILE.duplicate;
  const sh = shingles4(kufar.body_short || '');
  const shCount = sh.size;
  let best = null;
  for (const item of realtIndex || []) {
    const dt = haversine(kLat, kLon, item.lat, item.lon);
    if (dt > cfg.maxDist) continue;
    const sizeOk = cfg.sizeTol ? nearValue(kufar.size_m2, item.k.size_m2, cfg.sizeTol) : null;
    const landOk = nearValue(kufar.plot_sotki, item.k.plot_sotki, cfg.landTol);
    const contain = containment(sh, shCount, item.text);
    const score = scorePair(dt, sizeOk, landOk, contain);
    if (score != null && (!best || score > best.score)) {
      best = { k: item.k, listingId: item.listingId ?? null, score, dist: dt, contain, sizeOk: sizeOk === true, landOk: landOk === true };
    }
  }
  return best;
}

/** Короткое описание совпадения для хранения в listing_sources.match_meta */
export function matchMeta(match) {
  if (!match) return '';
  const bits = [`расстояние ${Math.round(match.dist)} м`];
  if (match.contain != null) bits.push(`описание ${Math.round(match.contain * 100)}%`);
  if (match.sizeOk) bits.push('площадь совпадает');
  if (match.landOk) bits.push(PROFILE.hasHouseTypes ? 'участок совпадает' : 'площадь участка совпадает');
  return bits.join(', ');
}

/**
 * Сравнение цен двух площадок в долларовом эквиваленте.
 * Цены считаются разными, если разница больше 50 $ ИЛИ больше 0,5%.
 * diff = other - base: <0 — на второй площадке дешевле, >0 — дороже.
 */
export function priceDifference(baseUsd, otherUsd) {
  const b = Number(baseUsd);
  const o = Number(otherUsd);
  if (!(b > 0) || !(o > 0)) {
    return { price_diff_usd: null, price_diff_pct: null, price_differs: false, price_direction: null };
  }
  const diff = o - b;
  const pct = Math.abs(diff) / b * 100;
  return {
    price_diff_usd: diff,
    price_diff_pct: pct,
    price_differs: Math.abs(diff) > PRICE_DIFF_ABS_USD || pct > PRICE_DIFF_PCT,
    price_direction: diff < 0 ? 'cheaper' : diff > 0 ? 'more_expensive' : 'same',
  };
}
