import { HOUSE_TYPE_NAME, PROFILE, REGION_NAME } from './config.js';
import { areasForRegion } from './locations.js';
import {
  normGeo,
  cityAreaCode,
  districtAreaCode,
  findAreaByNames,
  regionCodeFromOblastName,
  regionCodeFromDomovitaSlug,
  translitRu,
} from './geo.js';

/**
 * Domovita.by — публичные страницы выдачи:
 *  - дома (`/<scope>/houses/sale`): Next.js, данные в __NEXT_DATA__.props.pageProps.listingCardsFromSSR
 *    ({ totalCount, items }), пагинация `?page=N` (разрешена robots.txt);
 *  - дачи (`/<scope>/dacha/sale`) и участки (`/<scope>/area/sale`): обычный HTML, карточки
 *    `div.found_item` с JSON-LD (Place / SingleFamilyResidence), пагинация по <link rel="next">.
 * Слаги городов/районов берём из sitemap-towns.xml (транслит не всегда совпадает: klimovichi-1 и т.п.);
 * если sitemap недоступен — сканируем область целиком и фильтруем по географии при сохранении.
 */
export const DOMOVITA_BASE = 'https://domovita.by';

export const DOMOVITA_AD_ID_BASE = 4_000_000_000;
export const domovitaAdId = (code) => DOMOVITA_AD_ID_BASE + Number(code);
export const isDomovitaAdId = (id) => {
  const n = Number(id);
  return n >= DOMOVITA_AD_ID_BASE && n < 5_000_000_000;
};

export const DOMOVITA_REGION_SLUG = {
  1: 'brestskaya-oblast',
  2: 'gomelskaya-oblast',
  3: 'grodnenskaya-oblast',
  4: 'mogilevskaya-oblast',
  5: 'minskaya-oblast',
  6: 'vitebskaya-oblast',
  7: 'minsk',
};

export const DOMOVITA_CATEGORY_LABEL = { houses: 'дома', dacha: 'дачи', area: 'участки' };

const DOMOVITA_SCOPE_RE = /^\/([a-z0-9-]+)\/(houses|dacha|area)\/sale(?:\/|$)/i;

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
// Разбор HTML/JSON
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
  return decodeHtml(String(s ?? '').replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function parseMoneyText(raw) {
  const cleaned = decodeHtml(raw)
    .replace(/[\s\u00a0\u202f]/g, '')
    .replace(',', '.');
  const m = /(\d+(?:\.\d+)?)/.exec(cleaned);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function moneyCurrency(text) {
  const t = decodeHtml(text).toLowerCase();
  if (/€|eur/.test(t)) return 'EUR';
  if (/\$|usd/.test(t)) return 'USD';
  if (/р\.|руб|byn/.test(t)) return 'BYN';
  return null;
}

function fmtDateRu(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return String(iso);
  return d.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric' });
}

/** «2026-10-06 11:59:22» (время Беларуси) → ISO */
function minskDateTimeToIso(s) {
  if (!s) return null;
  const str = String(s).trim();
  const iso = `${str.replace(' ', 'T')}${/[zZ]|[+-]\d\d:?\d\d$/.test(str) ? '' : '+03:00'}`;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

/**
 * Разбор Next.js-данных страницы домов domovita.by.
 * Возвращает { items, totalCount, currency, city } или null.
 */
export function parseDomovitaNextData(html) {
  const m = /<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/i.exec(String(html || ''));
  if (!m) return null;
  let data;
  try {
    data = JSON.parse(m[1]);
  } catch {
    return null;
  }
  const p = data?.props?.pageProps;
  const lc = p?.listingCardsFromSSR;
  if (!lc || !Array.isArray(lc.items)) return null;
  const total = Number(lc.totalCount);
  return {
    items: lc.items,
    totalCount: Number.isFinite(total) ? total : null,
    currency: p?.currency || 'BYN',
    city: p?.city || null,
  };
}

/**
 * HTML-карточки участков/дач (div.found_item) с JSON-LD, ценой, гео-подписью.
 */
export function parseDomovitaHtmlCards(html) {
  const src = String(html || '');
  const startRe = /<div\b[^>]*class="[^"]*\bfound_item\b[^"]*"[^>]*>/gi;
  const starts = [...src.matchAll(startRe)];
  const cards = [];
  for (let i = 0; i < starts.length; i++) {
    const start = starts[i].index;
    const end = i + 1 < starts.length ? starts[i + 1].index : src.length;
    const tag = starts[i][0];
    const block = src.slice(start, end);
    const dataKey = (/data-key="(\d+)"/i.exec(tag) || [])[1];
    const objectType = (/data-object-type="([^"]+)"/i.exec(tag) || [])[1] || '';

    const ldList = [];
    for (const sm of block.matchAll(/<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi)) {
      try {
        const data = JSON.parse(sm[1]);
        const arr = Array.isArray(data) ? data : [data];
        for (const d of arr) if (d && typeof d === 'object') ldList.push(d);
      } catch {
        /* пропускаем битый JSON-LD */
      }
    }
    const ld = ldList.find((d) => d.url || d['@id'] || d.branchCode) || ldList[0] || {};
    const id = Number(dataKey || ld.branchCode) || null;
    if (!id) continue;

    const titleLink =
      /<a\b[^>]*class="[^"]*title--listing[^"]*"[^>]*>([\s\S]*?)<\/a>/i.exec(block) ||
      /<a\b[^>]*class="[^"]*link-object[^"]*"[^>]*>([\s\S]*?)<\/a>/i.exec(block);
    const linkTag = titleLink ? titleLink[0] : '';
    const href =
      decodeHtml((/href="([^"]+)"/i.exec(linkTag) || [])[1] || '') ||
      String(ld.url || ld['@id'] || '').trim();
    const title =
      stripHtml((/<a\b[^>]*class="[^"]*title--listing[^"]*"[^>]*>([\s\S]*?)<\/a>/i.exec(block) || [])[1] || '') ||
      decodeHtml(String(ld.name || '')).replace(/\s+/g, ' ').trim();

    // Цены: основная в шапке карточки, пересчёты в выпадающем списке, «≈ N $» под ценой
    let priceMain = null;
    let priceMainCur = null;
    for (const pm of block.matchAll(
      /class="[^"]*\bprice\b[^"]*\bdropdown-toggle\b[^"]*"[^>]*>\s*([^<]+)</gi,
    )) {
      const text = pm[1].trim();
      const v = parseMoneyText(text);
      if (v != null) {
        priceMain = v;
        priceMainCur = moneyCurrency(text);
        break;
      }
    }
    let dropdownUsd = null;
    let dropdownByn = null;
    for (const dm of block.matchAll(/class="[^"]*\bprice\b[^"]*\bmb-2\b[^"]*"[^>]*>\s*([^<]+)</gi)) {
      const text = dm[1].trim();
      const v = parseMoneyText(text);
      if (v == null) continue;
      const cur = moneyCurrency(text);
      if (cur === 'USD' && dropdownUsd == null) dropdownUsd = v;
      if (cur === 'BYN' && dropdownByn == null) dropdownByn = v;
    }
    const usdLineText = (/class="[^"]*\bprice-usd\b[^"]*"[^>]*>\s*([^<]+)</i.exec(block) || [])[1] || '';
    const priceUsdApprox = parseMoneyText(usdLineText) ?? dropdownUsd;
    const oldPriceText = (/class="[^"]*\bold-price\b[^"]*"[^>]*>\s*([^<]+)</i.exec(block) || [])[1] || '';

    let priceByn = null;
    let priceUsd = null;
    let currency = priceMainCur || 'BYN';
    if (priceMain != null) {
      if (currency === 'BYN') priceByn = priceMain;
      else if (currency === 'USD') priceUsd = priceMain;
    }
    if (priceByn == null && dropdownByn != null && currency !== 'USD') priceByn = dropdownByn;
    if (priceUsd == null && priceUsdApprox != null) priceUsd = priceUsdApprox;

    const geoLine = stripHtml((/<div class="gr mb-5 fs-12">([\s\S]*?)<\/div>/i.exec(block) || [])[1] || '');
    const updatedText = (/Обновлено:\s*(\d{2}\.\d{2}\.\d{4})/.exec(block) || [])[1] || '';
    let updatedIso = null;
    const um = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(updatedText);
    if (um) updatedIso = `${um[3]}-${um[2]}-${um[1]}`;

    const descBlock = (() => {
      const tb = /<div class="text-block">([\s\S]*?)<\/div>/i.exec(block);
      if (!tb) return '';
      const p = /<p[^>]*>([\s\S]*?)<\/p>/i.exec(tb[1]);
      return stripHtml(p ? p[1] : tb[1]);
    })();
    const ldDesc = ld.description ? stripHtml(ld.description) : '';
    const description = ldDesc || descBlock;

    // Доп. параметры дачи: «64 / 48м2», «1996г.»
    const extraSpans = [];
    for (const em of block.matchAll(/<div class="autopaddings mb-5">([\s\S]*?)<\/div>/gi)) {
      const t = stripHtml(em[1]);
      if (t) extraSpans.push(t);
    }
    const extraText = extraSpans.join(' ');
    let floorSize = toPositive(ld.floorSize);
    if (floorSize == null) {
      const fm = /(\d+(?:[.,]\d+)?)\s*\/\s*\d+(?:[.,]\d+)?\s*м/i.exec(extraText);
      if (fm) floorSize = toPositive(fm[1].replace(',', '.'));
    }
    let yearBuilt = null;
    const ym = /(\d{4})\s*г\.?/.exec(extraText);
    if (ym) {
      const y = Number(ym[1]);
      if (y >= 1800 && y <= 2100) yearBuilt = y;
    }
    let plotSotki = null;
    const sm = /(\d+(?:[.,]\d+)?)\s*-?\s*сот(?:ок|ки|ка|ку)?(?![а-яё])/i.exec(title);
    if (sm) plotSotki = toPositive(sm[1].replace(',', '.'));
    if (plotSotki == null) {
      const sm2 = /(\d+(?:[.,]\d+)?)\s*-?\s*сот(?:ок|ки|ка|ку)?(?![а-яё])/i.exec(description);
      if (sm2) plotSotki = toPositive(sm2[1].replace(',', '.'));
    }

    const lat = Number(ld?.geo?.latitude);
    const lon = Number(ld?.geo?.longitude);
    const img =
      (ld?.image && typeof ld.image === 'object' ? ld.image.url || ld.image.thumbnail : ld?.image) ||
      ((/<img\b[^>]*src="(https:\/\/s\.domovita\.by\/[^"]+)"/i.exec(block) || [])[1] || '');

    cards.push({
      id,
      objectType,
      url: href,
      title,
      ld,
      priceMain,
      priceMainCur: currency,
      priceByn,
      priceUsd,
      priceUsdApprox,
      oldPriceByn: parseMoneyText(oldPriceText),
      updatedIso,
      geoLine,
      description,
      areaM2: floorSize,
      plotSotki,
      yearBuilt,
      lat: Number.isFinite(lat) && lat !== 0 ? lat : null,
      lon: Number.isFinite(lon) && lon !== 0 ? lon : null,
      image: img ? String(img) : null,
      phone: String(ld.telephone || '').trim(),
    });
  }
  return cards;
}

/** Разбор страницы участков/дач: карточки, «Найдено N предложений», есть ли следующая страница */
export function parseDomovitaHtmlPage(html) {
  const src = String(html || '');
  const cards = parseDomovitaHtmlCards(src);
  const foundM = /Найдено\s+([\d\s\u00a0]+)\s+(?:предложени|объект)/i.exec(stripHtml(src));
  const foundReported = foundM ? Number(foundM[1].replace(/\D/g, '')) : null;

  let hasNext = false;
  let nextHref = null;
  for (const m of src.matchAll(/<link\b[^>]*>/gi)) {
    const tag = m[0];
    if (/rel=["']next["']/i.test(tag)) {
      hasNext = true;
      nextHref = decodeHtml((/href=["']([^"']+)["']/i.exec(tag) || [])[1] || '') || null;
      break;
    }
  }
  if (!hasNext) {
    for (const m of src.matchAll(/<a\b[^>]*>/gi)) {
      const tag = m[0];
      if (/rel=["']next["']/i.test(tag)) {
        hasNext = true;
        nextHref = decodeHtml((/href=["']([^"']+)["']/i.exec(tag) || [])[1] || '') || null;
        break;
      }
    }
  }
  return { cards, foundReported, hasNext, nextHref };
}

/** Разбор sitemap: какие слаги имеют страницы домов/дач/участков */
export function parseDomovitaSitemap(xml) {
  const sets = { houses: new Set(), dacha: new Set(), area: new Set(), all: new Set() };
  const src = String(xml || '');
  const urls = [];
  for (const m of src.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/gi)) urls.push(m[1]);
  if (!urls.length) {
    for (const line of src.split(/\r?\n/)) {
      const t = line.trim();
      if (/^https?:\/\//i.test(t)) urls.push(t);
    }
  }
  for (const u of urls) {
    let path;
    try {
      path = new URL(u).pathname;
    } catch {
      continue;
    }
    const parts = path.split('/').filter(Boolean);
    if (!parts.length) continue;
    const slug = parts[0].toLowerCase();
    sets.all.add(slug);
    const rest = parts.slice(1).join('/');
    if (rest === 'houses/sale' || rest === 'cottages/sale') sets.houses.add(slug);
    else if (rest === 'dacha/sale') sets.dacha.add(slug);
    else if (rest === 'area/sale') sets.area.add(slug);
  }
  return sets;
}

// ---------------------------------------------------------------------------
// Sitemap-кэш и слаги
// ---------------------------------------------------------------------------

const SITEMAP_TTL_MS = 12 * 60 * 60 * 1000;
const SITEMAP_FAIL_TTL_MS = 10 * 60 * 1000;
let sitemapCache = { sets: null, ts: 0, failedTs: 0 };

/** Только для тестов: подставить распарсенный sitemap без сети */
export function setDomovitaSitemapForTests(sets) {
  if (!sets) {
    sitemapCache = { sets: null, ts: 0, failedTs: Date.now() };
    return;
  }
  if (sets instanceof Set) {
    const normalized = { houses: sets, dacha: sets, area: sets, all: sets };
    setDomovitaSitemapForTests(normalized);
    return;
  }
  sitemapCache = {
    sets: {
      houses: sets.houses || new Set(),
      dacha: sets.dacha || new Set(),
      area: sets.area || new Set(),
      all: sets.all || new Set(),
    },
    ts: Date.now(),
    failedTs: 0,
  };
}

export function resetDomovitaSitemapCache() {
  sitemapCache = { sets: null, ts: 0, failedTs: 0 };
}

export async function loadDomovitaSitemap({ force = false } = {}) {
  if (!force && sitemapCache.sets && Date.now() - sitemapCache.ts < SITEMAP_TTL_MS) return sitemapCache.sets;
  if (!force && sitemapCache.failedTs && Date.now() - sitemapCache.failedTs < SITEMAP_FAIL_TTL_MS) return null;
  try {
    const res = await fetch(`${DOMOVITA_BASE}/sitemap-towns.xml`, {
      headers: { ...HEADERS, Accept: 'application/xml,text/xml,*/*;q=0.8' },
      redirect: 'follow',
      signal: AbortSignal.timeout(30000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const sets = parseDomovitaSitemap(await res.text());
    if (!sets.houses.size && !sets.dacha.size && !sets.area.size) throw new Error('пустой sitemap');
    sitemapCache = { sets, ts: Date.now(), failedTs: 0 };
    return sets;
  } catch (err) {
    sitemapCache.failedTs = Date.now();
    console.warn('[domovita] sitemap:', err?.message || String(err));
    return null;
  }
}

const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function matchSlug(set, stem, suffix = '') {
  if (!set || !stem) return null;
  const full = `${stem}${suffix}`;
  if (set.has(full)) return full;
  const re = new RegExp(`^${escapeRe(stem)}(?:-\\d+)?${escapeRe(suffix)}$`);
  const hits = [...set].filter((s) => re.test(s));
  return hits.length === 1 ? hits[0] : null;
}

/** Слаг domovita для города/района Kufar (или null, если для категории у него нет своей страницы) */
export function resolveDomovitaAreaSlug(scopeSet, area) {
  if (!area || !area.name || area.kind === 'other') return null;
  const name = String(area.name).trim();
  if (area.kind === 'district') {
    const base = name.replace(/\s+(район|р-н)$/i, '').trim();
    const stem = translitRu(base);
    return matchSlug(scopeSet, stem, '-rayion');
  }
  return matchSlug(scopeSet, translitRu(name), '');
}

/** Разбор пути domovita: /<slug>/<category>/sale */
export function analyzeDomovitaPath(href) {
  let path = String(href || '');
  try {
    if (/^https?:\/\//i.test(path)) path = new URL(path).pathname;
  } catch {
    /* оставляем как есть */
  }
  path = path.split(/[?#]/)[0].replace(/\/+$/, '');
  const m = DOMOVITA_SCOPE_RE.exec(path);
  if (!m) return null;
  return { slug: m[1].toLowerCase(), category: m[2].toLowerCase(), path };
}

// ---------------------------------------------------------------------------
// Загрузка
// ---------------------------------------------------------------------------

async function fetchDomovitaText(url) {
  let lastErr = null;
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const res = await fetch(url, { headers: HEADERS, redirect: 'follow', signal: AbortSignal.timeout(30000) });
      if (res.status === 429 || res.status >= 500) throw new Error(`Domovita.by временно недоступна (HTTP ${res.status})`);
      if (!res.ok) {
        const err = new Error(`Domovita.by HTTP ${res.status}: ${url}`);
        err.status = res.status;
        err.fatal = res.status === 404 || res.status === 403 || res.status === 410;
        throw err;
      }
      return { html: await res.text(), finalUrl: res.url || url, status: res.status };
    } catch (err) {
      lastErr = err;
      if (err.fatal || attempt === 4) break;
      await sleep(800 * 2 ** (attempt - 1));
    }
  }
  throw lastErr;
}

function scopeUrl(slug, category, page = 1) {
  const base = `${DOMOVITA_BASE}/${slug}/${category}/sale`;
  return page > 1 ? `${base}?page=${page}` : base;
}

/** Дома: __NEXT_DATA__, страницы ?page=N до totalCount */
export async function fetchDomovitaHousesScope({ slug, onPage = null, maxPages = 300 } = {}) {
  const collected = [];
  const seen = new Set();
  let totalReported = null;
  let pages = 0;
  let pageSize = null;
  let complete = false;
  let finalUrl = null;

  for (let page = 1; page <= maxPages; page++) {
    const res = await fetchDomovitaText(scopeUrl(slug, 'houses', page));
    if (page === 1) finalUrl = res.finalUrl;
    const parsed = parseDomovitaNextData(res.html);
    if (!parsed) {
      const err = new Error('Domovita.by: не удалось разобрать страницу домов (нет listingCardsFromSSR)');
      err.fatal = true;
      throw err;
    }
    pages = page;
    if (totalReported == null) totalReported = parsed.totalCount;
    if (pageSize == null) pageSize = parsed.items.length;
    let added = 0;
    for (const item of parsed.items) {
      const id = Number(item?.id);
      if (!Number.isFinite(id) || seen.has(id)) continue;
      seen.add(id);
      collected.push({ kind: 'house', category: 'houses', ...item });
      added++;
    }
    if (onPage) onPage({ page, added, fetched: collected.length, total: totalReported });
    if (!parsed.items.length) {
      complete = true;
      break;
    }
    if (totalReported != null && collected.length >= totalReported) {
      complete = true;
      break;
    }
    if (totalReported == null && pageSize != null && parsed.items.length < pageSize) {
      complete = true;
      break;
    }
    // сервер проигнорировал page и вернул те же карточки
    if (added === 0) break;
    await sleep(250);
  }
  return { items: collected, pages, totalReported, complete, finalUrl };
}

/** Участки/дачи: HTML-выдача, пагинация по rel="next" */
export async function fetchDomovitaHtmlScope({ slug, category, onPage = null, maxPages = 500 } = {}) {
  const collected = [];
  const seen = new Set();
  let foundReported = null;
  let pages = 0;
  let complete = false;
  let finalUrl = null;

  for (let page = 1; page <= maxPages; page++) {
    const res = await fetchDomovitaText(scopeUrl(slug, category, page));
    if (page === 1) finalUrl = res.finalUrl;
    const parsed = parseDomovitaHtmlPage(res.html);
    pages = page;
    if (foundReported == null) foundReported = parsed.foundReported;
    let added = 0;
    for (const card of parsed.cards) {
      const id = Number(card?.id);
      if (!Number.isFinite(id) || seen.has(id)) continue;
      seen.add(id);
      collected.push({ kind: 'html', category, ...card });
      added++;
    }
    if (onPage) onPage({ page, added, fetched: collected.length, total: foundReported });
    if (!parsed.hasNext) {
      complete = true;
      break;
    }
    if (added === 0) break; // пустая страница или сервер вернул ту же выдачу
    await sleep(250);
  }
  return { items: collected, pages, totalReported: foundReported, complete, finalUrl };
}

// ---------------------------------------------------------------------------
// География
// ---------------------------------------------------------------------------

/** «Участок, 8.6-соток, Могилевский р-н, ст. Химик» → «Могилевский р-н» */
export function extractDomovitaDistrict(text) {
  const m = /([А-ЯЁ][а-яё-]+(?:ский|цкий|ой|ый))\s+(?:р-н|район)(?![а-яё])/iu.exec(String(text || ''));
  return m ? `${m[1]} ${/район/i.test(m[0]) ? 'район' : 'р-н'}` : '';
}

/** «... г. Могилев, ул. ...» → «Могилев» */
export function extractDomovitaCity(text) {
  const m = /(?:^|[\s,])г\.\s*([А-ЯЁ][а-яё-]+(?:\s+[А-ЯЁ][а-яё-]+)?)/u.exec(String(text || ''));
  return m ? m[1].trim() : '';
}

function mapHtmlGeo(card, fallbackRegion, { cityName = '', districtName = '', locality = '' } = {}) {
  const title = card?.title || '';
  const cityToken = cityName || extractDomovitaCity(title);
  const districtToken = districtName || extractDomovitaDistrict(title) || extractDomovitaDistrict(card?.geoLine || '');
  const loc = locality || card?.ld?.address?.addressLocality || '';
  let region =
    regionCodeFromOblastName(card?.ld?.address?.addressRegion || '') ||
    (fallbackRegion != null ? Number(fallbackRegion) : null);
  if (region !== 7 && (normGeo(cityToken) === 'минск' || normGeo(loc) === 'минск')) region = 7;
  if (!region) return { region_code: null, area_code: null };

  if (region === 7) {
    return { region_code: 7, area_code: findAreaByNames(7, { districtName: districtToken }) ?? null };
  }
  // 1) явный город в заголовке («г. Могилев»)
  const fromToken = cityAreaCode(region, cityToken);
  if (fromToken != null) return { region_code: region, area_code: fromToken };
  // 2) населённый пункт из JSON-LD (если это город из справочника Kufar)
  const fromLoc = cityAreaCode(region, loc);
  if (fromLoc != null) return { region_code: region, area_code: fromLoc };
  // 3) район из заголовка/гео-подписи (в т.ч. районный центр по прилагательному)
  const distCode = districtAreaCode(region, districtToken);
  if (distCode != null) return { region_code: region, area_code: distCode };
  return { region_code: region, area_code: findAreaByNames(region, { cityName: '' }) };
}

/** География карточки участка/дачи domovita в кодах Kufar */
export function mapDomovitaHtmlGeo(card, { fallbackRegion = null } = {}) {
  return mapHtmlGeo(card, fallbackRegion);
}

/** География объекта дома из listingCardsFromSSR в кодах Kufar */
export function mapDomovitaHouseGeo(item, { fallbackRegion = null } = {}) {
  const addr = item?.address || {};
  const town = addr.town || {};
  const stateSlug = town?.stateRegion?.slug || '';
  let region = regionCodeFromDomovitaSlug(stateSlug);
  const townSlug = town?.slug || '';
  const townName = town?.name || '';
  if (townSlug === 'minsk' || normGeo(townName) === 'минск') region = 7;
  if (!region && regionCodeFromDomovitaSlug(townSlug) === 7) region = 7;
  if (!region) region = regionCodeFromOblastName(town?.stateRegion?.name || '');
  if (!region && fallbackRegion != null) region = Number(fallbackRegion);
  if (!region) return { region_code: null, area_code: null };

  if (region === 7) {
    const districtToken = addr.district?.name || extractDomovitaDistrict(item?.title || '');
    return { region_code: 7, area_code: findAreaByNames(7, { districtName: districtToken }) ?? null };
  }
  const districtToken = addr.district?.name || extractDomovitaDistrict(item?.title || '');
  return { region_code: region, area_code: findAreaByNames(region, { cityName: townName, districtName: districtToken }) };
}

// ---------------------------------------------------------------------------
// Нормализация
// ---------------------------------------------------------------------------

function houseTypeFor(category, title, item = null) {
  if (!PROFILE.hasHouseTypes) return { code: PROFILE.defaultHouseTypeCode, name: PROFILE.defaultHouseType };
  if (category === 'dacha') return { code: '10', name: HOUSE_TYPE_NAME['10'] || '' };
  const text = `${item?.object_type || ''} ${title || ''}`.toLowerCase();
  if (item?.is_half_house || /полдома|пол\s+дома|часть\s+дома/.test(text)) return { code: '15', name: HOUSE_TYPE_NAME['15'] || '' };
  if (/таунхаус/.test(text)) return { code: '25', name: HOUSE_TYPE_NAME['25'] || '' };
  if (/коттедж/.test(text)) return { code: '5', name: HOUSE_TYPE_NAME['5'] || '' };
  return { code: '1', name: HOUSE_TYPE_NAME['1'] || '' };
}

function truncateSubject(s) {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > 160 ? `${t.slice(0, 157).trimEnd()}…` : t;
}

/** Дом domovita из listingCardsFromSSR → структура listings */
export function normalizeDomovitaHouse(item, geo = {}, { rate = null } = {}) {
  const id = Number(item?.id) || null;
  const category = 'houses';
  const ht = houseTypeFor(category, item?.title || '', item);
  const regionCode = geo?.region_code != null ? Number(geo.region_code) : null;
  const areaCode = geo?.area_code != null ? Number(geo.area_code) : null;

  // Цена: USD у domovita стабильна (price_history показывает колебания только BYN из-за курса),
  // поэтому родной валютой считаем USD; при её отсутствии — BYN с пересчётом по курсу НБРБ.
  const price = item?.price || {};
  const usdRaw = toPositive(price.USD);
  const bynRaw = toPositive(price.BYN);
  let currency = 'USD';
  let priceNative = null;
  let priceUsd = null;
  let priceByn = null;
  if (usdRaw != null) {
    currency = 'USD';
    priceNative = round2(usdRaw);
    priceUsd = round2(usdRaw);
    priceByn = bynRaw != null ? round2(bynRaw) : rate > 0 ? round2(usdRaw * rate) : null;
  } else if (bynRaw != null) {
    currency = 'BYN';
    priceNative = round2(bynRaw);
    priceByn = round2(bynRaw);
    priceUsd = rate > 0 ? round2(bynRaw / rate) : null;
  }

  const addr = item?.address || {};
  const town = addr.town || {};
  const townName = String(town.name || '').trim();
  const districtToken = addr.district?.name || extractDomovitaDistrict(item?.title || '');
  const areaRow = areaCode != null ? areasForRegion(regionCode).find((a) => a.id === areaCode) : null;
  const district = areaRow ? areaRow.name : districtToken || townName;
  const address = [townName, addr.street_name, addr.house_number].filter(Boolean).join(', ');
  const regionName = regionCode ? REGION_NAME[regionCode] || '' : '';

  const area = item?.area || {};
  const sizeM2 = PROFILE.hasHouseTypes ? toPositive(area.total) : null;
  const plotSotki = toPositive(item?.area_ground);
  const rooms = PROFILE.hasHouseTypes && item?.rooms != null ? String(item.rooms) : '';
  const yearRaw = item?.building_year != null ? Number(item.building_year) : null;
  const yearBuilt = PROFILE.hasHouseTypes && Number.isFinite(yearRaw) && yearRaw >= 1800 && yearRaw <= 2100 ? yearRaw : null;

  const title = String(item?.title || '').replace(/\s+/g, ' ').trim();
  const rawDesc = String(item?.description || '').trim() || stripHtml(item?.ads_text || '');
  const description = rawDesc || title;

  const agencyName = String(item?.agency?.name || item?.agency?.title || '').trim();
  const contactName = String(item?.contacts?.contact_name || '').trim();
  const phone = String(item?.contacts?.phones?.[0] || item?.contacts?.phone || '').trim();
  const seller = agencyName || contactName || phone;
  const companyAd = agencyName ? 1 : 0;
  const photos = Array.isArray(item?.photos) ? item.photos.filter(Boolean) : [];
  const image = photos.length ? String(photos[0].url || photos[0]) : item?.photos0 || null;
  const coords = addr.coords || {};
  const lat = Number(coords.position_x);
  const lon = Number(coords.position_y);

  const params = [];
  const typeLabel = String(item?.object_type || '').trim() || ht.name;
  if (typeLabel) params.push({ p: 'domovita_type', pl: 'Тип объекта', v: typeLabel });
  if (PROFILE.hasHouseTypes && sizeM2 != null) params.push({ p: 'domovita_area_total', pl: 'Общая площадь, м²', v: sizeM2 });
  if (plotSotki != null) params.push({ p: 'domovita_area_land', pl: 'Площадь участка, соток', v: plotSotki });
  if (rooms) params.push({ p: 'domovita_rooms', pl: 'Комнат', v: rooms });
  if (PROFILE.hasHouseTypes && item?.buiding_levels != null) params.push({ p: 'domovita_levels', pl: 'Этажей', v: item.buiding_levels });
  if (yearBuilt != null) params.push({ p: 'domovita_year', pl: 'Год постройки', v: yearBuilt });
  if (item?.walls_material) params.push({ p: 'domovita_walls', pl: 'Стены', v: String(item.walls_material) });
  if (item?.heating) params.push({ p: 'domovita_heating', pl: 'Отопление', v: String(item.heating) });
  if (item?.repair_state) params.push({ p: 'domovita_repair', pl: 'Состояние', v: String(item.repair_state) });
  if (district) params.push({ p: 'domovita_district', pl: 'Район', v: district });
  if (townName) params.push({ p: 'domovita_town', pl: 'Населённый пункт', v: townName });
  if (agencyName) params.push({ p: 'domovita_agency', pl: 'Агентство', v: agencyName });
  if (phone) params.push({ p: 'domovita_phone', pl: 'Телефон', v: phone });
  if (item?.date_revision) params.push({ p: 'domovita_updated', pl: 'Обновлено на Domovita.by', v: fmtDateRu(item.date_revision) });

  return {
    ad_id: domovitaAdId(id),
    code: id,
    source: 'domovita',
    source_id: id,
    subject: truncateSubject(title || `${ht.name}${townName ? `, ${townName}` : ''}`),
    url: String(item?.url || '').trim(),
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
    walls: String(item?.walls_material || ''),
    lat: Number.isFinite(lat) && lat !== 0 ? lat : null,
    lon: Number.isFinite(lon) && lon !== 0 ? lon : null,
    image_url: image ? String(image) : null,
    body_short: description.slice(0, 4000),
    seller,
    company_ad: companyAd,
    list_time: minskDateTimeToIso(item?.date_reception),
    params_json: JSON.stringify(params),
  };
}

/** Карточка участка/дачи domovita (HTML) → структура listings */
export function normalizeDomovitaHtml(card, geo = {}, { rate = null } = {}) {
  const id = Number(card?.id) || null;
  const category = card?.category || (PROFILE.hasHouseTypes ? 'dacha' : 'area');
  const ht = houseTypeFor(category, card?.title || '');
  const regionCode = geo?.region_code != null ? Number(geo.region_code) : null;
  const areaCode = geo?.area_code != null ? Number(geo.area_code) : null;

  let currency = card?.priceMainCur || 'BYN';
  let priceNative = null;
  let priceByn = null;
  let priceUsd = null;
  if (currency === 'USD' && card?.priceMain > 0) {
    priceNative = round2(card.priceMain);
    priceUsd = round2(card.priceMain);
    priceByn = card?.priceByn ?? (rate > 0 ? round2(card.priceMain * rate) : null);
  } else if (currency === 'EUR' && card?.priceMain > 0) {
    priceNative = round2(card.priceMain);
    priceUsd = card?.priceUsd ?? null;
  } else if (card?.priceByn > 0) {
    currency = 'BYN';
    priceNative = round2(card.priceByn);
    priceByn = round2(card.priceByn);
    priceUsd = rate > 0 ? round2(card.priceByn / rate) : card?.priceUsd != null ? round2(card.priceUsd) : null;
  } else if (card?.priceUsd > 0) {
    currency = 'USD';
    priceNative = round2(card.priceUsd);
    priceUsd = round2(card.priceUsd);
    priceByn = rate > 0 ? round2(card.priceUsd * rate) : null;
  }

  const title = String(card?.title || '').replace(/\s+/g, ' ').trim();
  const ld = card?.ld || {};
  const addr = ld.address || {};
  const districtToken = extractDomovitaDistrict(title) || extractDomovitaDistrict(card?.geoLine || '');
  const locality = String(addr.addressLocality || '').trim();
  const street = String(addr.streetAddress || '').trim();
  const areaRow = areaCode != null ? areasForRegion(regionCode).find((a) => a.id === areaCode) : null;
  const district = areaRow ? areaRow.name : districtToken || locality;
  const address = [locality, street].filter(Boolean).join(', ');
  const regionName = regionCode ? REGION_NAME[regionCode] || '' : '';

  const sizeM2 = PROFILE.hasHouseTypes ? toPositive(card?.areaM2) : null;
  const plotSotki = toPositive(card?.plotSotki);
  const yearBuilt = PROFILE.hasHouseTypes ? card?.yearBuilt || null : null;

  const params = [];
  if (category === 'dacha') params.push({ p: 'domovita_type', pl: 'Тип объекта', v: 'Дача' });
  else if (!PROFILE.hasHouseTypes) params.push({ p: 'domovita_type', pl: 'Тип объекта', v: 'Участок' });
  if (PROFILE.hasHouseTypes && sizeM2 != null) params.push({ p: 'domovita_area_total', pl: 'Общая площадь, м²', v: sizeM2 });
  if (plotSotki != null) params.push({ p: 'domovita_area_land', pl: 'Площадь участка, соток', v: plotSotki });
  if (yearBuilt != null) params.push({ p: 'domovita_year', pl: 'Год постройки', v: yearBuilt });
  if (district) params.push({ p: 'domovita_district', pl: 'Район', v: district });
  if (locality) params.push({ p: 'domovita_town', pl: 'Населённый пункт', v: locality });
  if (card?.phone) params.push({ p: 'domovita_phone', pl: 'Телефон', v: card.phone });
  if (card?.updatedIso) params.push({ p: 'domovita_updated', pl: 'Обновлено на Domovita.by', v: fmtDateRu(card.updatedIso) });

  const seller = String(card?.phone || '').trim();
  const image = card?.image || (ld?.image && typeof ld.image === 'object' ? ld.image.url || ld.image.thumbnail : null);

  return {
    ad_id: domovitaAdId(id),
    code: id,
    source: 'domovita',
    source_id: id,
    subject: truncateSubject(title || String(ld.name || '')),
    url: String(card?.url || ld.url || '').trim(),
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
    rooms: '',
    size_m2: sizeM2,
    plot_sotki: plotSotki,
    year_built: yearBuilt,
    walls: '',
    lat: card?.lat ?? null,
    lon: card?.lon ?? null,
    image_url: image ? String(image) : null,
    body_short: String(card?.description || title).slice(0, 4000),
    seller,
    company_ad: 0,
    list_time: null,
    params_json: JSON.stringify(params),
  };
}

// ---------------------------------------------------------------------------
// Задачи сканирования
// ---------------------------------------------------------------------------

function makeDomovitaTask({ region, slug, category, areaId = null, coverage, title }) {
  const categoryLabel = DOMOVITA_CATEGORY_LABEL[category] || 'объявления';
  return {
    source: 'domovita',
    key: `domovita:${category}:${slug}`,
    title: title || `Domovita.by · ${REGION_NAME[region] || ''} · ${categoryLabel}`,
    region,
    slug,
    category,
    areaId,
    path: `/${slug}/${category}/sale`,
    coverage: coverage || [{ region, area: areaId, category }],
    run: async ({ onPage } = {}) => {
      const res =
        category === 'houses'
          ? await fetchDomovitaHousesScope({ slug, onPage })
          : await fetchDomovitaHtmlScope({ slug, category, onPage });
      const fp = analyzeDomovitaPath(res.finalUrl);
      const sameScope = !!fp && fp.slug === slug && fp.category === category;
      const redirected = !sameScope;
      const items = [];
      for (const raw of res.items) {
        if (PROFILE.hasHouseTypes) {
          // в профиль домов не берём участки, случайно попавшие в выдачу
          if (raw.kind === 'html' && /^участ/i.test(raw.title || '')) continue;
        } else if (raw.kind === 'html' && /^дач/i.test(raw.title || '')) continue;
        const geo =
          raw.kind === 'house'
            ? mapDomovitaHouseGeo(raw, { fallbackRegion: region })
            : mapDomovitaHtmlGeo(raw, { fallbackRegion: region });
        items.push({ raw, geo });
      }
      const complete = res.complete && !redirected;
      return {
        items,
        complete,
        coverage: complete ? coverage || [{ region, area: areaId, category }] : null,
        totalReported: res.totalReported,
        truncated: !res.complete,
        redirected,
      };
    },
  };
}

/**
 * Задачи сканирования domovita.by по географии из настроек.
 * Дома: houses (дома/коттеджи) и dacha (дачи); участки: area.
 * Для выбранных городов/районов — их страницы (если есть в sitemap и для всех выбранных
 * в области), иначе — страница области целиком с фильтром по географии при сохранении.
 */
export async function buildDomovitaTasks(settings) {
  const tasks = [];
  const warnings = [];
  const sets = await loadDomovitaSitemap();
  const cats = PROFILE.hasHouseTypes ? ['houses', 'dacha'] : ['area'];
  const regions = [...new Set((settings.regions || []).map(Number))]
    .filter((r) => REGION_NAME[r])
    .sort((a, b) => a - b);

  const addOblastTasks = (region, oblastSlug) => {
    for (const cat of cats) {
      if (sets && !sets[cat].has(oblastSlug)) continue;
      tasks.push(
        makeDomovitaTask({
          region,
          slug: oblastSlug,
          category: cat,
          areaId: null,
          coverage: [{ region, area: null, category: cat }],
          title: `Domovita.by · ${REGION_NAME[region]} · ${DOMOVITA_CATEGORY_LABEL[cat]}`,
        }),
      );
    }
  };

  for (const region of regions) {
    const oblastSlug = DOMOVITA_REGION_SLUG[region];
    if (!oblastSlug) continue;

    if (region === 7) {
      for (const cat of cats) {
        if (sets && !sets[cat].has('minsk')) continue;
        tasks.push(
          makeDomovitaTask({
            region,
            slug: 'minsk',
            category: cat,
            areaId: null,
            coverage: [{ region: 7, area: null, category: cat }],
            title: `Domovita.by · Минск · ${DOMOVITA_CATEGORY_LABEL[cat]}`,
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
      const perArea = areas.map((a) => ({ area: a, slug: resolveDomovitaAreaSlug(sets[cat], a) }));
      if (perArea.every((x) => x.slug)) {
        for (const { area, slug } of perArea) {
          tasks.push(
            makeDomovitaTask({
              region,
              slug,
              category: cat,
              areaId: area.id,
              coverage: [{ region, area: area.id, category: cat }],
              title: `Domovita.by · ${area.name} · ${DOMOVITA_CATEGORY_LABEL[cat]}`,
            }),
          );
        }
      } else if (sets[cat].has(oblastSlug)) {
        tasks.push(
          makeDomovitaTask({
            region,
            slug: oblastSlug,
            category: cat,
            areaId: null,
            coverage: [{ region, area: null, category: cat }],
            title: `Domovita.by · ${REGION_NAME[region]} · ${DOMOVITA_CATEGORY_LABEL[cat]}`,
          }),
        );
      } else {
        warnings.push(`Domovita.by: не найдены страницы для выбранных городов/районов (${REGION_NAME[region]}, ${DOMOVITA_CATEGORY_LABEL[cat]})`);
      }
    }
  }
  if (warnings.length) tasks.warnings = warnings;
  return tasks;
}
