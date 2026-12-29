import { API_URL, HOUSES_CATEGORY, IMAGE_BASE, REGION_BY_NAME, PROFILE } from './config.js';

const HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'application/json, text/plain, */*',
  'Accept-Language': 'ru-RU,ru;q=0.9,en;q=0.8',
  Origin: 'https://re.kufar.by',
  Referer: 'https://re.kufar.by/',
};

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Одна страница поиска Kufar.
 * rgn: код области (1..7) или null — вся страна;
 * ar: id города/района внутри области (параметр «Город / Район» на Kufar) или null.
 */
export async function fetchPage({ rgn = null, ar = null, cursor = null, size = 200, sort = 'lst.d' } = {}) {
  const params = new URLSearchParams({
    cat: HOUSES_CATEGORY,
    typ: 'sell',
    size: String(size),
    sort,
  });
  if (rgn) params.set('rgn', String(rgn));
  if (ar) params.set('ar', String(ar));
  if (cursor) params.set('cursor', cursor);
  const url = `${API_URL}?${params.toString()}`;

  let lastErr = null;
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(30000) });
      if (res.status === 429 || res.status >= 500) {
        throw new Error(`Kufar API временно недоступен (HTTP ${res.status})`);
      }
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        const err = new Error(`Kufar API HTTP ${res.status}: ${text.slice(0, 200)}`);
        err.fatal = true;
        throw err;
      }
      return await res.json();
    } catch (err) {
      lastErr = err;
      if (err.fatal || attempt === 4) break;
      await sleep(1000 * 2 ** (attempt - 1));
    }
  }
  throw lastErr;
}

/**
 * Полный обход всех объявлений в области (или в одном городе/районе области) с курсорной пагинацией.
 * onPage({ rgn, ar, page, added, fetched, total }) вызывается после каждой страницы.
 */
export async function fetchScopeAds({ rgn = null, ar = null } = {}, onPage = null) {
  const collected = [];
  const seen = new Set();
  let cursor = null;
  let pages = 0;
  let totalReported = null;

  for (let guard = 0; guard < 300; guard++) {
    const json = await fetchPage({ rgn, ar, cursor });
    pages++;
    if (totalReported === null) totalReported = Number.isFinite(json.total) ? json.total : null;

    let added = 0;
    for (const ad of json.ads || []) {
      const id = Number(ad.ad_id);
      if (!Number.isFinite(id) || seen.has(id)) continue;
      seen.add(id);
      collected.push(ad);
      added++;
    }
    if (onPage) onPage({ rgn, ar, page: pages, added, fetched: collected.length, total: totalReported });

    const next = (json.pagination?.pages || []).find((p) => p.label === 'next' && p.token);
    if (!next) break;
    cursor = next.token;
    await sleep(260);
  }

  return { ads: collected, pages, totalReported };
}

/** Совместимость: обход целой области */
export async function fetchRegionAds(rgn = null, onPage = null) {
  return fetchScopeAds({ rgn, ar: null }, onPage);
}

const toInt = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n) : null;
};

// Kufar отдаёт цены в копейках/центах (price_usd: "10500000" = 105 000.00 $) — переводим в доллары/рубли
const toMoney = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return Math.round(n) / 100;
};

/** Преобразует сырое объявление Kufar в плоскую структуру для БД */
export function normalizeAd(ad, rgnCode = null) {
  const pm = new Map();
  for (const p of ad.ad_parameters || []) pm.set(p.p, p);

  const raw = (p) => {
    const x = pm.get(p);
    return x ? x.v : null;
  };
  const label = (p) => {
    const x = pm.get(p);
    if (!x) return null;
    return x.vl !== '' && x.vl !== null && x.vl !== undefined ? x.vl : x.v;
  };
  const num = (p) => {
    const v = raw(p);
    if (v === null || v === undefined || v === '') return null;
    const n = Number(Array.isArray(v) ? v[0] : v);
    return Number.isFinite(n) ? n : null;
  };

  const account = new Map();
  for (const p of ad.account_parameters || []) account.set(p.p, p);

  const coords = raw('coordinates');
  const regionName = label('region') ? String(label('region')) : '';
  const imagePath = ad.images && ad.images[0] && ad.images[0].path ? ad.images[0].path : null;

  const params = [];
  for (const p of ad.ad_parameters || []) {
    if (p.p === 'coordinates' || p.p === 'address_tags_yandex') continue; // служебные, не показываем
    const display = p.vl !== '' && p.vl !== null && p.vl !== undefined ? p.vl : p.v;
    params.push({ p: p.p, pl: p.pl || p.p, v: display });
  }

  const adId = Number(ad.ad_id);
  const yearBuilt = num('year_built');
  const areaCodeRaw = toInt(raw('area'));
  const areaCode = areaCodeRaw && areaCodeRaw > 0 ? areaCodeRaw : null;
  const hasType = raw('house_type_for_sell') !== null && raw('house_type_for_sell') !== undefined;
  const houseType = label('house_type_for_sell')
    ? String(label('house_type_for_sell'))
    : PROFILE.hasHouseTypes
      ? ''
      : PROFILE.defaultHouseType;
  const houseTypeCode = hasType
    ? String(raw('house_type_for_sell'))
    : PROFILE.hasHouseTypes
      ? ''
      : PROFILE.defaultHouseTypeCode;

  return {
    ad_id: adId,
    subject: String(ad.subject || '').trim(),
    url: ad.ad_link || `https://re.kufar.by/vi/${adId}`,
    category: String(ad.category || ''),
    house_type: houseType,
    house_type_code: houseTypeCode,
    price_byn: toMoney(ad.price_byn),
    price_usd: toMoney(ad.price_usd),
    currency: String(ad.currency || ''),
    region: regionName,
    region_code: rgnCode ?? REGION_BY_NAME[regionName] ?? null,
    area_code: areaCode,
    district: label('area') ? String(label('area')) : '',
    address: account.get('address')?.v ? String(account.get('address').v) : '',
    rooms: PROFILE.hasHouseTypes && raw('rooms') !== null && raw('rooms') !== undefined ? String(raw('rooms')) : '',
    size_m2: PROFILE.hasHouseTypes ? num('size') : null,
    plot_sotki: num('size_area'),
    year_built: PROFILE.hasHouseTypes && yearBuilt !== null ? Math.round(yearBuilt) : null,
    walls: PROFILE.hasHouseTypes && label('wall_material') ? String(label('wall_material')) : '',
    lat: Array.isArray(coords) ? Number(coords[1]) || null : null,
    lon: Array.isArray(coords) ? Number(coords[0]) || null : null,
    image_url: imagePath ? IMAGE_BASE + imagePath : null,
    body_short: ad.body_short || '',
    seller: account.get('name')?.v ? String(account.get('name').v) : '',
    company_ad: ad.company_ad ? 1 : 0,
    list_time: ad.list_time || null,
    params_json: JSON.stringify(params),
  };
}
