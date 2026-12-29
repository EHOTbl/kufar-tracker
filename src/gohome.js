import { HOUSE_TYPE_NAME, PROFILE, REGION_NAME } from './config.js';
import { areasForRegion } from './locations.js';
import {
  normGeo,
  translitRu,
  cityAreaCode,
  districtAreaCode,
  findAreaByNames,
  regionCodeFromOblastName,
} from './geo.js';
import { getDb } from './db.js';

/**
 * GoHome.by — публичные HTML-страницы выдачи загородной недвижимости:
 *   /houses/<категория>[/<город или район>][/page/<смещение>]
 * Категории: dom (дома), kottedzh (коттеджи), dacha (дачи), dom-v-derevne (дома в деревне),
 * uchastok (участки). На странице 50 карточек div.w-object-list-item[data-object-id];
 * следующая страница — /page/50, /page/100 и так далее (смещение, а не номер страницы).
 * Слаги городов/районов берём из /sitemap/houses; координаты есть только на странице
 * объявления (/ads/view/<id>, скрытые поля map_latitude / map_longitude), поэтому для
 * новых карточек догружаем их отдельно (с ограничением на число запросов за скан).
 */
export const GOHOME_BASE = 'https://gohome.by';

export const GOHOME_AD_ID_BASE = 5_000_000_000;
export const gohomeAdId = (code) => GOHOME_AD_ID_BASE + Number(code);
export const isGohomeAdId = (id) => {
  const n = Number(id);
  return n >= GOHOME_AD_ID_BASE && n < 6_000_000_000;
};

export const GOHOME_REGION_SLUG = {
  1: 'brestskaya-oblast',
  2: 'gomelskaya-oblast',
  3: 'grodnenskaya-oblast',
  4: 'mogilevskaya-oblast',
  5: 'minskaya-oblast',
  6: 'vitebskaya-oblast',
  7: 'minsk',
};

export const GOHOME_CATEGORY_LABEL = {
  dom: 'дома',
  kottedzh: 'коттеджи',
  dacha: 'дачи',
  'dom-v-derevne': 'дома в деревне',
  uchastok: 'участки',
};

export const GOHOME_PAGE_SIZE = 50;

const HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'ru-RU,ru;q=0.9,en;q=0.8',
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const round2 = (v) => (v == null || !Number.isFinite(Number(v)) ? null : Math.round(Number(v) * 100) / 100);
const toPositive = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
};

// ---------------------------------------------------------------------------
// Разбор HTML
// ---------------------------------------------------------------------------

function decodeOnce(s) {
  return String(s ?? '')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/&nbsp;|&#160;/g, ' ')
    .replace(/&quot;|&#34;/g, '"')
    .replace(/&#x27;|&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function decodeHtml(s) {
  return decodeOnce(decodeOnce(s));
}

function stripHtml(s) {
  return decodeHtml(
    String(s ?? '')
      .replace(/<br\s*\/?>/gi, ' ')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/[\s\u00a0]+/g, ' ')
    .trim();
}

const truncateSubject = (s) => {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > 160 ? `${t.slice(0, 157).trimEnd()}…` : t;
};

const fmtDateRu = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return String(iso);
  return d.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric' });
};

/** «24.12.2026» → ISO (полдень по Минску, чтобы дата не съезжала при показе) */
function ruDateToIso(s) {
  const m = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(String(s || '').trim());
  if (!m) return null;
  const iso = `${m[3]}-${m[2]}-${m[1]}T12:00:00+03:00`;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

/** «430 000 руб» / «144 718 $» / «у.е.» → { amount, currency } */
export function parseGohomePrice(text) {
  const raw = decodeHtml(text).replace(/<[^>]+>/g, ' ');
  const cleaned = raw.replace(/[\s\u00a0\u202f]/g, '');
  const num = /(\d+(?:[.,]\d+)?)/.exec(cleaned);
  if (!num || !raw.trim()) return { amount: null, currency: null };
  const amount = Number(num[1].replace(',', '.'));
  if (!Number.isFinite(amount) || amount <= 0) return { amount: null, currency: null };
  const t = raw.toLowerCase();
  let currency = null;
  if (/€|eur/.test(t)) currency = 'EUR';
  else if (/\$|у\.?\s*е\.?|usd/.test(t)) currency = 'USD';
  else if (/руб|byn|р\./.test(t)) currency = 'BYN';
  return { amount, currency };
}

/**
 * Разбирает HTML страницы выдачи GoHome.by в массив карточек.
 * Карточка без id или цены пропускается.
 */
export function parseGohomeList(html) {
  const h = String(html || '');
  const cards = [];
  const re = /<div class="w-object-list-item color[^"]*"\s+data-object-id="(\d+)">/g;
  const starts = [];
  let m;
  while ((m = re.exec(h))) starts.push({ id: Number(m[1]), at: m.index });
  for (let k = 0; k < starts.length; k++) {
    const { id, at } = starts[k];
    const chunk = h.slice(at, k + 1 < starts.length ? starts[k + 1].at : h.length);

    const altMatch = /<img\b[^>]*\balt="([^"]*Купить[^"]*)"/i.exec(chunk);
    const altRaw = altMatch ? stripHtml(altMatch[1]) : '';
    const altTitle = altRaw
      .replace(/^Купить\s+/i, '')
      .replace(/\.?\s*Фото\s*\d+.*$/i, '')
      .replace(/^дачу(?=[,\s]|$)/i, 'дача')
      .trim();

    const nameMatch = /<a href="\/ads\/view\/\d+" class="name__link"[^>]*>([\s\S]*?)<\/a>/i.exec(chunk);
    const name = nameMatch ? stripHtml(nameMatch[1]) : '';

    const sqMatch = /<div class="w-square-area">([\s\S]*?)<\/div>/i.exec(chunk);
    const squareHtml = sqMatch ? sqMatch[1] : '';
    const squareText = stripHtml(squareHtml);

    const addrMatch =
      /<div class="w-adress[\s\S]*?<div class="col-sm-auto col-12">([\s\S]*?)<\/div>/i.exec(chunk);
    const address = addrMatch ? stripHtml(addrMatch[1]) : '';

    const descMatch = /<div class="description">([\s\S]*?)<\/div>/i.exec(chunk);
    const description = descMatch ? stripHtml(descMatch[1]) : '';

    const updatedMatch = /Дата обновления:<\/span>\s*(\d{2}\.\d{2}\.\d{4})/.exec(chunk);
    const updated = updatedMatch ? updatedMatch[1] : '';

    const priceMatch = /<div class="price primary">\s*([\s\S]*?)<\/div>/i.exec(chunk);
    const priceText = priceMatch ? stripHtml(priceMatch[1]) : '';
    const price = parseGohomePrice(priceText);

    const phoneMatch = /class="phone__link">\s*([^<]+)</i.exec(chunk) || /href="tel:([^"]+)"/i.exec(chunk);
    const phone = phoneMatch ? decodeHtml(phoneMatch[1]).trim() : '';

    const imgMatch = /<img\b[^>]*\bsrc="(\/thumbs\/[^"]+)"/i.exec(chunk);
    const image = imgMatch ? `${GOHOME_BASE}${decodeHtml(imgMatch[1])}` : null;

    if (!price.amount && !altTitle && !name) continue;
    cards.push({
      id,
      url: `${GOHOME_BASE}/ads/view/${id}`,
      title: altTitle || name,
      name,
      squareHtml,
      squareText,
      address,
      description,
      updated,
      priceText,
      price: price.amount,
      currency: price.currency,
      phone,
      image,
    });
  }
  return cards;
}

/** Разбирает детальные поля страницы объявления (координаты карты) */
export function parseGohomeDetail(html) {
  const h = String(html || '');
  const latM = /id="map_latitude"\s+value="([^"]*)"/i.exec(h);
  const lonM = /id="map_longitude"\s+value="([^"]*)"/i.exec(h);
  const lat = latM ? Number(latM[1]) : null;
  const lon = lonM ? Number(lonM[1]) : null;
  return {
    lat: Number.isFinite(lat) && lat !== 0 ? lat : null,
    lon: Number.isFinite(lon) && lon !== 0 ? lon : null,
  };
}

// ---------------------------------------------------------------------------
// География
// ---------------------------------------------------------------------------

/** Транслитерация для слагов GoHome.by (й→y, в отличие от domovita.by) */
export function translitGohome(name) {
  return String(name || '')
    .toLowerCase()
    .replace(/\s*-\s*/g, '-')
    .split('')
    .map((ch) => {
      if (ch === 'й') return 'y';
      if (ch === 'ё') return 'e';
      return translitRu(ch);
    })
    .join('')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// GoHome.by использует смешанную транслитерацию (bobruisk, borovljany, pleshhenicy, oktyabrskij),
// поэтому для каждого названия перебираем варианты написания и ищем подходящий слаг в sitemap
const TRANSLIT_ALT = {
  а: ['a'], б: ['b'], в: ['v'], г: ['g'], д: ['d'],
  е: ['e', 'ye', 'ie'], ё: ['e', 'yo'], ж: ['zh'], з: ['z'], и: ['i'],
  й: ['y', 'i', 'j'], к: ['k'], л: ['l'], м: ['m'], н: ['n'], о: ['o'], п: ['p'],
  р: ['r'], с: ['s'], т: ['t'], у: ['u'], ф: ['f'], х: ['h', 'kh'],
  ц: ['c', 'ts'], ч: ['ch'], ш: ['sh'], щ: ['sch', 'shch', 'shh', 'sshch'],
  ъ: [''], ы: ['y', 'i'], ь: [''], э: ['e'], ю: ['yu', 'ju', 'iu'], я: ['ya', 'ja', 'ia'],
};

/** Варианты латинского написания русского названия (не больше 128 комбинаций) */
export function translitGohomeVariants(name) {
  const base = String(name || '')
    .toLowerCase()
    .replace(/\s*-\s*/g, '-')
    .trim();
  let out = [''];
  for (const ch of base) {
    const alts = ch in TRANSLIT_ALT ? TRANSLIT_ALT[ch] : /[a-z0-9-]/.test(ch) ? [ch] : [''];
    const next = [];
    for (const prefix of out) for (const a of alts) next.push(prefix + a);
    out = next.slice(0, 128);
  }
  return [...new Set(out.map((s) => s.replace(/-+/g, '-').replace(/^-|-$/g, '')))].filter(Boolean);
}

/** Поиск слага в множестве слагов категории: точное совпадение, затем «основа + суффикс» */
function matchSlug(set, stem, suffix) {
  if (!stem) return null;
  const full = `${stem}${suffix}`;
  if (set.has(full)) return full;
  const variants = [`${stem}-1${suffix}`, `${stem}${suffix}-1`];
  for (const v of variants) if (set.has(v)) return v;
  const re = new RegExp(`^${escapeRe(stem)}-\\d+${escapeRe(suffix)}$`);
  const hits = [...set].filter((s) => re.test(s));
  return hits.length === 1 ? hits[0] : null;
}

/** Слаг GoHome.by для города/района Kufar (или null, если своей страницы у него нет) */
export function resolveGohomeAreaSlug(scopeSet, area) {
  if (!area || !area.name || area.kind === 'other' || !scopeSet) return null;
  const name = String(area.name).trim();
  const isDistrict = area.kind === 'district';
  const base = isDistrict ? name.replace(/\s+(район|р-н)$/i, '').trim() : name;
  const suffix = isDistrict ? '-rajon' : '';
  const variants = translitGohomeVariants(base);
  // сначала проверяем «основной» вариант (й→y), потом остальные
  const first = translitGohome(base);
  const ordered = [first, ...variants.filter((v) => v !== first)];
  for (const stem of ordered) {
    const hit = matchSlug(scopeSet, stem, suffix);
    if (hit) return hit;
  }
  return null;
}

/** Разбор пути GoHome.by: /houses/<category>[/<slug>][/page/<offset>] */
export function analyzeGohomePath(href) {
  let path = String(href || '');
  try {
    if (/^https?:\/\//i.test(path)) path = new URL(path).pathname;
  } catch {
    /* оставляем как есть */
  }
  path = path.split(/[?#]/)[0].replace(/\/+$/, '');
  const m = /^\/houses\/([a-z0-9-]+)(?:\/([a-z0-9-]+))?(?:\/page\/\d+)?$/i.exec(path);
  if (!m) return null;
  const category = m[1].toLowerCase();
  const second = m[2] ? m[2].toLowerCase() : null;
  const slug = second && second !== 'page' ? second : null;
  return { category, slug, path };
}

// ---------------------------------------------------------------------------
// Загрузка
// ---------------------------------------------------------------------------

async function fetchGohomeHtml(url) {
  let lastErr = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, { headers: HEADERS, redirect: 'follow', signal: AbortSignal.timeout(30000) });
      if (res.status === 429 || res.status >= 500) throw new Error(`GoHome.by временно недоступен (HTTP ${res.status})`);
      if (!res.ok) {
        const err = new Error(`GoHome.by HTTP ${res.status}: ${url}`);
        err.status = res.status;
        err.fatal = res.status === 404 || res.status === 403 || res.status === 410;
        throw err;
      }
      return { html: await res.text(), finalUrl: res.url || url, status: res.status };
    } catch (err) {
      lastErr = err;
      if (err.fatal || attempt === 3) break;
      await sleep(900 * 2 ** (attempt - 1));
    }
  }
  throw lastErr;
}

function scopeUrl(category, slug, offset) {
  const base = slug ? `${GOHOME_BASE}/houses/${category}/${slug}` : `${GOHOME_BASE}/houses/${category}`;
  return offset > 0 ? `${base}/page/${offset}` : base;
}

/** Загружает выдачу категории (город/район/область) постранично */
export async function fetchGohomeScope({ category, slug = null, onPage = null, maxPages = 250 } = {}) {
  const collected = [];
  const seen = new Set();
  let pages = 0;
  let complete = false;
  let finalUrl = null;

  for (let page = 1; page <= maxPages; page++) {
    const offset = (page - 1) * GOHOME_PAGE_SIZE;
    const res = await fetchGohomeHtml(scopeUrl(category, slug, offset));
    if (page === 1) finalUrl = res.finalUrl;
    const cards = parseGohomeList(res.html);
    pages = page;
    let added = 0;
    for (const card of cards) {
      if (!card.id || seen.has(card.id)) continue;
      seen.add(card.id);
      collected.push({ ...card, category });
      added++;
    }
    if (onPage) onPage({ page, added, fetched: collected.length });
    if (cards.length < GOHOME_PAGE_SIZE) {
      complete = true;
      break;
    }
    if (added === 0) break; // сервер вернул ту же страницу — полноту не подтверждаем
    await sleep(200);
  }
  return { items: collected, pages, complete, finalUrl };
}

// ---------------------------------------------------------------------------
// Карта: id → координаты (только для карточек, у которых их ещё нет в базе)
// ---------------------------------------------------------------------------

const DETAIL_MAX_PER_TASK = 90;
const DETAIL_CONCURRENCY = 3;

async function enrichCoords(cards) {
  if (!cards.length) return;
  let latById = new Map();
  let lidById = new Map();
  try {
    const db = getDb();
    latById = new Map(
      db
        .prepare("SELECT source_id, lat FROM listings WHERE source = 'gohome' AND lat IS NOT NULL")
        .all()
        .map((r) => [Number(r.source_id), Number(r.lat)]),
    );
    lidById = new Map(
      db
        .prepare("SELECT source_id, lat FROM listing_sources WHERE source = 'gohome' AND lat IS NOT NULL")
        .all()
        .map((r) => [Number(r.source_id), Number(r.lat)]),
    );
  } catch {
    /* без базы просто загрузим координаты для первых карточек */
  }
  const need = cards.filter((c) => !latById.has(c.id) && !lidById.has(c.id)).slice(0, DETAIL_MAX_PER_TASK);
  if (!need.length) return;
  let idx = 0;
  const worker = async () => {
    while (idx < need.length) {
      const card = need[idx++];
      try {
        const res = await fetchGohomeHtml(card.url);
        const coords = parseGohomeDetail(res.html);
        card.lat = coords.lat;
        card.lon = coords.lon;
      } catch {
        /* без координат карточка всё равно сохранится */
      }
      await sleep(90);
    }
  };
  await Promise.all(Array.from({ length: Math.min(DETAIL_CONCURRENCY, need.length) }, () => worker()));
}

/** География карточки GoHome.by в кодах Kufar */
export function mapGohomeGeo(card, { region = null, areaId = null } = {}) {
  const full = `${card?.address || ''} ${card?.name || ''}`;
  const norm = normGeo(full);
  let regionCode = regionCodeFromOblastName(full) || (region != null ? Number(region) : null);
  if (/(?:^|[,\s])(?:г\.\s*)?минск(?:[,\s]|$)/i.test(full) && !/область/.test(norm)) regionCode = 7;
  if (!regionCode) return { region_code: null, area_code: null };

  // Прямая страница города/района: география известна из задачи
  if (areaId != null && region != null && Number(region) === regionCode) {
    return { region_code: regionCode, area_code: Number(areaId) };
  }

  const cityM = /(?:^|[,\s])г\.\s*([А-ЯЁ][а-яё-]+(?:\s+[А-ЯЁ][а-яё-]+)?)/u.exec(card?.address || card?.name || '');
  const cityToken = cityM ? cityM[1].trim() : '';
  const distM = /([А-ЯЁ][а-яё-]+(?:ский|цкий))\s+(?:р-н|район)/iu.exec(full);
  const districtToken = distM ? distM[0] : '';

  if (regionCode === 7) {
    // Минск: районы города в адресе обычно не пишут — ищем название района в тексте
    const hit = areasForRegion(7).find((a) => new RegExp(`(^|[^а-яё])${escapeRe(a.name.toLowerCase())}([^а-яё]|$)`, 'i').test(norm));
    return { region_code: 7, area_code: hit ? hit.id : null };
  }
  const fromCity = cityAreaCode(regionCode, cityToken);
  if (fromCity != null) return { region_code: regionCode, area_code: fromCity };
  const fromDist = districtAreaCode(regionCode, districtToken);
  if (fromDist != null) return { region_code: regionCode, area_code: fromDist };
  return { region_code: regionCode, area_code: findAreaByNames(regionCode, { cityName: cityToken }) ?? null };
}

// ---------------------------------------------------------------------------
// Нормализация
// ---------------------------------------------------------------------------

function houseTypeFor(category, title) {
  if (!PROFILE.hasHouseTypes) return { code: PROFILE.defaultHouseTypeCode, name: PROFILE.defaultHouseType };
  const t = String(title || '').toLowerCase();
  if (/таунхаус/.test(t)) return { code: '25', name: HOUSE_TYPE_NAME['25'] || '' };
  if (/полдома|пол\s+дома|часть\s+дома/.test(t)) return { code: '15', name: HOUSE_TYPE_NAME['15'] || '' };
  if (/дач/.test(t) || category === 'dacha') return { code: '10', name: HOUSE_TYPE_NAME['10'] || '' };
  if (/коттедж/.test(t) || category === 'kottedzh') return { code: '5', name: HOUSE_TYPE_NAME['5'] || '' };
  if (/участ/.test(t) || category === 'uchastok') return { code: '1', name: HOUSE_TYPE_NAME['1'] || '' };
  return { code: '1', name: HOUSE_TYPE_NAME['1'] || '' };
}

/** Карточка GoHome.by → структура listings */
export function normalizeGohome(card, geo = {}, { rate = null } = {}) {
  const id = Number(card?.id) || null;
  const category = card?.category || (PROFILE.hasHouseTypes ? 'dom' : 'uchastok');
  const ht = houseTypeFor(category, card?.title || '');
  const regionCode = geo?.region_code != null ? Number(geo.region_code) : null;
  const areaCode = geo?.area_code != null ? Number(geo.area_code) : null;
  const regionName = regionCode ? REGION_NAME[regionCode] || '' : '';
  const areaRow = areaCode != null ? areasForRegion(regionCode).find((a) => a.id === areaCode) : null;

  // Цена: рубли пересчитываем в USD по курсу НБРБ, доллары — в рубли
  let currency = card?.currency || 'BYN';
  let priceNative = toPositive(card?.price);
  let priceByn = null;
  let priceUsd = null;
  if (priceNative != null) {
    priceNative = round2(priceNative);
    if (currency === 'USD') {
      priceUsd = priceNative;
      priceByn = rate > 0 ? round2(priceNative * rate) : null;
    } else if (currency === 'EUR') {
      priceByn = rate > 0 ? round2(priceNative * rate) : null;
    } else {
      currency = 'BYN';
      priceByn = priceNative;
      priceUsd = rate > 0 ? round2(priceNative / rate) : null;
    }
  } else {
    currency = currency || 'BYN';
  }

  const square = String(card?.squareText || '');
  const sizeM = /(\d+(?:[.,]\d+)?)(?:\s*\/\s*\d+(?:[.,]\d+)?)*\s*м\s*2\b/i.exec(square);
  const sizeRaw = sizeM ? Number(sizeM[1].replace(',', '.')) : null;
  const plotM = /(\d+(?:[.,]\d+)?)\s*сот/i.exec(square);
  const plotSotki = plotM ? toPositive(plotM[1].replace(',', '.')) : null;
  const roomsM = /(\d+)-комнатная/i.exec(square);
  const rooms = PROFILE.hasHouseTypes && roomsM ? String(roomsM[1]) : '';
  const yearM = /(\d{4})\s*г\./.exec(square);
  const yearNum = yearM ? Number(yearM[1]) : null;
  const yearBuilt = PROFILE.hasHouseTypes && yearNum >= 1800 && yearNum <= 2100 ? yearNum : null;
  const floorsM = /(\d+)\s*эт\./.exec(square);
  const sizeM2 = PROFILE.hasHouseTypes ? toPositive(sizeRaw) : null;

  // Адрес: «Могилевская область, г. Могилев, ул. Соловьиная, д. 16А»
  const fullAddr = String(card?.address || '').trim();
  const parts = fullAddr.split(',').map((s) => s.trim()).filter(Boolean);
  if (parts.length && /(область|минск)$/i.test(parts[0]) && /(область|минск)/i.test(parts[0])) parts.shift();
  else if (parts.length && /^(?:г\.\s*)?минск$/i.test(parts[0])) parts.shift();
  const address = parts.join(', ') || String(card?.name || '').trim();
  const district = areaRow ? areaRow.name : '';
  const cityM = /(?:^|[,\s])г\.\s*([А-ЯЁ][а-яё-]+)/u.exec(fullAddr);
  const cityName = cityM ? cityM[1].trim() : '';

  const seller = String(card?.phone || '').trim();
  const updatedIso = ruDateToIso(card?.updated);
  const title = String(card?.title || '').trim();
  const subject = truncateSubject(title || `${ht.name}${address ? `, ${address}` : ''}`);
  const description = String(card?.description || '').trim();

  const params = [];
  if (ht.name) params.push({ p: 'gohome_type', pl: 'Тип объекта', v: ht.name });
  if (sizeM2 != null) params.push({ p: 'gohome_area_total', pl: 'Общая площадь, м²', v: sizeM2 });
  if (plotSotki != null) params.push({ p: 'gohome_area_land', pl: 'Площадь участка, соток', v: plotSotki });
  if (rooms) params.push({ p: 'gohome_rooms', pl: 'Комнат', v: rooms });
  if (PROFILE.hasHouseTypes && floorsM) params.push({ p: 'gohome_levels', pl: 'Этажей', v: Number(floorsM[1]) });
  if (yearBuilt != null) params.push({ p: 'gohome_year', pl: 'Год постройки', v: yearBuilt });
  if (cityName) params.push({ p: 'gohome_town', pl: 'Населённый пункт', v: cityName });
  if (seller) params.push({ p: 'gohome_phone', pl: 'Телефон', v: seller });
  if (updatedIso) params.push({ p: 'gohome_updated', pl: 'Обновлено на GoHome.by', v: fmtDateRu(updatedIso) });

  return {
    ad_id: gohomeAdId(id),
    code: id,
    source: 'gohome',
    source_id: id,
    subject,
    url: String(card?.url || `${GOHOME_BASE}/ads/view/${id}`).trim(),
    category,
    house_type: ht.name,
    house_type_code: ht.code,
    price_native: priceNative,
    price_byn: priceByn,
    price_usd: priceUsd,
    currency,
    region: regionName,
    region_code: regionCode,
    area_code: areaCode,
    district,
    address,
    rooms,
    size_m2: sizeM2,
    plot_sotki: plotSotki,
    year_built: yearBuilt,
    walls: '',
    lat: card?.lat ?? null,
    lon: card?.lon ?? null,
    image_url: card?.image ? String(card.image) : null,
    body_short: description.slice(0, 4000),
    seller,
    company_ad: 0,
    list_time: updatedIso,
    params_json: JSON.stringify(params),
  };
}

// ---------------------------------------------------------------------------
// Sitemap городов/районов
// ---------------------------------------------------------------------------

let sitemapCache = { sets: null, ts: 0 };
let sitemapForTests = undefined;
const SITEMAP_TTL_MS = 12 * 60 * 60 * 1000;

/** Разбирает /sitemap/houses: { dom: Set(слаги), kottedzh: Set(...), ... } */
export function parseGohomeSitemap(html) {
  const sets = {};
  const h = String(html || '');
  const re = /href="\/houses\/([a-z0-9-]+)\/([a-z0-9-]+)"/gi;
  let m;
  while ((m = re.exec(h))) {
    const cat = m[1].toLowerCase();
    const slug = m[2].toLowerCase();
    if (!sets[cat]) sets[cat] = new Set();
    sets[cat].add(slug);
  }
  return sets;
}

export async function loadGohomeSitemap({ force = false } = {}) {
  if (sitemapForTests !== undefined) return sitemapForTests;
  if (!force && sitemapCache.sets && Date.now() - sitemapCache.ts < SITEMAP_TTL_MS) return sitemapCache.sets;
  try {
    const res = await fetchGohomeHtml(`${GOHOME_BASE}/sitemap/houses`);
    const sets = parseGohomeSitemap(res.html);
    if (Object.keys(sets).length) {
      sitemapCache = { sets, ts: Date.now() };
      return sets;
    }
  } catch (err) {
    console.warn('[gohome] sitemap:', err?.message || String(err));
  }
  return null;
}

/** Только для офлайн-тестов: зафиксировать набор слагов без сети */
export function setGohomeSitemapForTests(sets) {
  sitemapForTests = sets || null;
}

export function resetGohomeSitemapCache() {
  sitemapCache = { sets: null, ts: 0 };
}

// ---------------------------------------------------------------------------
// Задачи сканирования
// ---------------------------------------------------------------------------

function categoriesForProfile() {
  return PROFILE.hasHouseTypes ? ['dom', 'kottedzh', 'dacha', 'dom-v-derevne'] : ['uchastok'];
}

function makeGohomeTask({ region, slug, category, areaId = null, coverage, title }) {
  const categoryLabel = GOHOME_CATEGORY_LABEL[category] || 'объявления';
  return {
    source: 'gohome',
    key: `gohome:${category}:${slug}`,
    title: title || `GoHome.by · ${REGION_NAME[region] || ''} · ${categoryLabel}`,
    region,
    slug,
    category,
    areaId,
    coverage: coverage || [{ region, area: areaId, category }],
    run: async ({ onPage } = {}) => {
      const res = await fetchGohomeScope({ category, slug, onPage });
      const fp = analyzeGohomePath(res.finalUrl);
      const sameScope = !!fp && fp.category === category && (fp.slug || null) === (slug || null);
      const redirected = !sameScope;
      const cards = res.items.filter((c) => {
        if (PROFILE.hasHouseTypes) return !/^участ/i.test(c.title || '');
        return /участ/i.test(c.title || '') || category === 'uchastok';
      });
      await enrichCoords(cards);
      const items = [];
      for (const raw of cards) {
        const geo = mapGohomeGeo(raw, { region, areaId });
        items.push({ raw, geo });
      }
      const complete = res.complete && !redirected;
      return {
        items,
        complete,
        coverage: complete ? coverage || [{ region, area: areaId, category }] : null,
        totalReported: null,
        truncated: !res.complete,
        redirected,
      };
    },
  };
}

/**
 * Задачи сканирования GoHome.by по географии из настроек.
 * Для выбранных городов/районов — их страницы (если есть в sitemap для всех выбранных
 * в области), иначе — страница области целиком с фильтром по географии при сохранении.
 */
export async function buildGohomeTasks(settings) {
  const tasks = [];
  const warnings = [];
  const sets = await loadGohomeSitemap();
  const cats = categoriesForProfile();
  const regions = [...new Set((settings.regions || []).map(Number))]
    .filter((r) => REGION_NAME[r])
    .sort((a, b) => a - b);

  const addOblastTasks = (region, oblastSlug) => {
    for (const cat of cats) {
      if (sets && !sets[cat]?.has(oblastSlug)) continue;
      tasks.push(
        makeGohomeTask({
          region,
          slug: oblastSlug,
          category: cat,
          areaId: null,
          coverage: [{ region, area: null, category: cat }],
          title: `GoHome.by · ${REGION_NAME[region]} · ${GOHOME_CATEGORY_LABEL[cat]}`,
        }),
      );
    }
  };

  for (const region of regions) {
    const oblastSlug = GOHOME_REGION_SLUG[region];
    if (!oblastSlug) continue;

    if (region === 7) {
      for (const cat of cats) {
        if (sets && !sets[cat]?.has('minsk')) continue;
        tasks.push(
          makeGohomeTask({
            region,
            slug: 'minsk',
            category: cat,
            areaId: null,
            coverage: [{ region: 7, area: null, category: cat }],
            title: `GoHome.by · Минск · ${GOHOME_CATEGORY_LABEL[cat]}`,
          }),
        );
      }
      continue;
    }

    const areas = (settings.areas || [])
      .map(Number)
      .filter((id) => areasForRegion(region).some((a) => a.id === id))
      .sort((a, b) => a - b)
      .map((id) => areasForRegion(region).find((a) => a.id === id))
      .filter(Boolean);

    if (!sets || !areas.length) {
      addOblastTasks(region, oblastSlug);
      continue;
    }

    for (const cat of cats) {
      const perArea = areas.map((a) => ({ area: a, slug: resolveGohomeAreaSlug(sets[cat], a) }));
      if (perArea.every((x) => x.slug)) {
        for (const { area, slug } of perArea) {
          tasks.push(
            makeGohomeTask({
              region,
              slug,
              category: cat,
              areaId: area.id,
              coverage: [{ region, area: area.id, category: cat }],
              title: `GoHome.by · ${area.name} · ${GOHOME_CATEGORY_LABEL[cat]}`,
            }),
          );
        }
      } else if (sets[cat]?.has(oblastSlug)) {
        tasks.push(
          makeGohomeTask({
            region,
            slug: oblastSlug,
            category: cat,
            areaId: null,
            coverage: [{ region, area: null, category: cat }],
            title: `GoHome.by · ${REGION_NAME[region]} · ${GOHOME_CATEGORY_LABEL[cat]}`,
          }),
        );
      } else {
        warnings.push(
          `GoHome.by: не найдены страницы для выбранных городов/районов (${REGION_NAME[region]}, ${GOHOME_CATEGORY_LABEL[cat]})`,
        );
      }
    }
  }
  if (warnings.length) tasks.warnings = warnings;
  return tasks;
}
