import crypto from 'node:crypto';
import { HOUSE_TYPE_NAME, PROFILE, REGION_NAME } from './config.js';
import { areasForRegion } from './locations.js';
import {
  normGeo,
  districtAreaCode,
  regionCodeFromOblastName,
} from './geo.js';
import { getDb, getMeta, setMeta } from './db.js';

/**
 * Realty.by (сайт переехал на aria.by) — публичные HTML-страницы выдачи загородной недвижимости:
 *   /sale/country/<категория>/page-<номер>/
 * Категории: houses (дома, коттеджи), dachi (дачи), land (участки). На странице 24 карточки
 * div.r-grid__item[objectId] с координатами в placemark="[долгота,широта]".
 * Сайт показывает проверку браузера (proof-of-work: sha256(salt + число) == challenge).
 * Решаем её один раз, получаем cookie bp_verified (живёт неделю) и храним её в meta.
 * Подробные поля (площадь участка, описание, продавец, дата размещения) есть только на
 * странице объявления, поэтому для новых карточек догружаем её отдельно (не больше 90 за задачу).
 */
export const REALTY_BASE = 'https://aria.by';

export const REALTY_AD_ID_BASE = 6_000_000_000;
export const realtyAdId = (code) => REALTY_AD_ID_BASE + Number(code);
export const isRealtyAdId = (id) => {
  const n = Number(id);
  return n >= REALTY_AD_ID_BASE && n < 7_000_000_000;
};

export const REALTY_CATEGORY_LABEL = {
  houses: 'дома и коттеджи',
  dachi: 'дачи',
  land: 'участки',
};

export const REALTY_PAGE_SIZE = 24;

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

const parseNum = (s) => {
  const m = /(\d+(?:[.,]\d+)?)/.exec(String(s || '').replace(/[\s\u00a0\u202f]/g, ''));
  return m ? Number(m[1].replace(',', '.')) : null;
};

const CURRENCY_BY_CLASS = { byn: 'BYN', usd: 'USD', eur: 'EUR' };
const CURRENCY_BY_SYMBOL = { '$': 'USD', '€': 'EUR' };

/** Разбирает цену карточки: родная цена (BYN) и пересчёт в доллары (≈ … $) */
export function parseRealtyPrice(html) {
  const h = String(html || '');
  const valM = /<div class="r-price--val">([\s\S]*?)<\/div>/i.exec(h);
  const block = valM ? valM[1] : h;
  const native = /<bdi>\s*<span>([\d\s\u00a0]+)<\/span>\s*(?:&nbsp;)?\s*<i class="([a-z]+)"/i.exec(block);
  const amount = native ? parseNum(native[1]) : null;
  const currency = native ? CURRENCY_BY_CLASS[native[2].toLowerCase()] || null : null;
  let altAmount = null;
  let altCurrency = null;
  const altIdx = block.search(/r-price-alt/i);
  if (altIdx >= 0) {
    const altText = block.slice(altIdx);
    altAmount = parseNum(/<span>([\d\s\u00a0]+)<\/span>/i.exec(altText)?.[1] || altText);
    const sym = /\$/.test(altText) ? '$' : /€/.test(altText) ? '€' : null;
    altCurrency = sym ? CURRENCY_BY_SYMBOL[sym] : null;
  }
  return { amount, currency, altAmount, altCurrency };
}

function parseFeatures(chunk) {
  const out = { rooms: '', size: null, plot: null, floors: null, year: null };
  const re = /<div class="r-line-features__item">([\s\S]*?)<\/div>/gi;
  let m;
  while ((m = re.exec(chunk))) {
    const t = stripHtml(m[1]);
    if (!t) continue;
    const rooms = /(\d+)\+?\s*комн/i.exec(t);
    if (rooms && !out.rooms) out.rooms = rooms[1];
    const area = /(\d+(?:[.,]\d+)?)\s*м\s*2/i.exec(t);
    if (area && out.size == null) out.size = toPositive(area[1].replace(',', '.'));
    const plot = /(\d+(?:[.,]\d+)?)\s*сот/i.exec(t);
    if (plot && out.plot == null) out.plot = toPositive(plot[1].replace(',', '.'));
    const floors = /(\d+)\s*этаж/i.exec(t);
    if (floors && out.floors == null) out.floors = Number(floors[1]);
    const year = /(\d{4})\s*г\.?/i.exec(t);
    if (year && out.year == null) out.year = Number(year[1]);
  }
  return out;
}

/**
 * Разбирает HTML страницы выдачи Realty.by (aria.by) в массив карточек.
 * Карточка без id пропускается.
 */
export function parseRealtyList(html, category = 'houses') {
  const h = String(html || '');
  const starts = [];
  const re = /<div class="r-grid__item[^"]*"/g;
  let m;
  while ((m = re.exec(h))) starts.push(m.index);
  const cards = [];
  for (let k = 0; k < starts.length; k++) {
    const chunk = h.slice(starts[k], k + 1 < starts.length ? starts[k + 1] : h.length);
    const idM = /objectId="(\d+)"/i.exec(chunk);
    if (!idM) continue;
    const id = Number(idM[1]);
    const pm = /placemark="\[\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*\]"/i.exec(chunk);
    const lon = pm ? Number(pm[1]) : null;
    const lat = pm ? Number(pm[2]) : null;

    const imgM = /<img\b[^>]*>/i.exec(chunk);
    let image = null;
    let alt = '';
    if (imgM) {
      const srcM = /(?:data-lazy-src|src)="([^"]+)"/i.exec(imgM[0]);
      if (srcM) image = decodeHtml(srcM[1]);
      const altM = /alt="([^"]*)"/i.exec(imgM[0]);
      if (altM) alt = stripHtml(altM[1]);
    }
    const hrefM = /href="(https:\/\/aria\.by\/sale\/country\/[a-z]+\/i\d+\/)"/i.exec(chunk);
    const url = hrefM ? hrefM[1] : `${REALTY_BASE}/sale/country/${category}/i${id}/`;

    const price = parseRealtyPrice(chunk);
    const features = parseFeatures(chunk);
    const addrM = /<div class="r-address">([\s\S]*?)<\/div>/i.exec(chunk);
    const address = addrM ? stripHtml(addrM[1]) : '';
    if (!price.amount && !alt && !address) continue;

    cards.push({
      id,
      category,
      url,
      title: alt.replace(/,\s*фото\s*\d+$/i, '').trim(),
      address,
      price: price.amount,
      currency: price.currency || 'BYN',
      priceAlt: price.altAmount,
      priceAltCurrency: price.altCurrency,
      rooms: features.rooms,
      size: features.size,
      plot: features.plot,
      floors: features.floors,
      year: features.year,
      lat: Number.isFinite(lat) ? lat : null,
      lon: Number.isFinite(lon) ? lon : null,
      image,
    });
  }
  return cards;
}

/** Разбирает детальные поля страницы объявления Realty.by */
export function parseRealtyDetail(html) {
  const h = String(html || '');
  const chips = [];
  const chipRe = /<span class="r-head__chip">([\s\S]*?)<\/span>/gi;
  let m;
  while ((m = chipRe.exec(h))) chips.push(stripHtml(m[1]));
  let size = null;
  let plot = null;
  for (const c of chips) {
    const a = /(\d+(?:[.,]\d+)?)\s*м\s*2/i.exec(c);
    if (a && size == null) size = toPositive(a[1].replace(',', '.'));
    const p = /(\d+(?:[.,]\d+)?)\s*сот/i.exec(c);
    if (p && plot == null) plot = toPositive(p[1].replace(',', '.'));
  }

  let description = '';
  const descStart = h.indexOf('r-description-content');
  if (descStart >= 0) {
    const open = h.indexOf('>', descStart);
    const close = h.indexOf('</div>', open);
    if (open > 0 && close > open) description = stripHtml(h.slice(open + 1, close));
  }

  // Продавец: агентство (ссылка на /companies/) или частное лицо
  let seller = '';
  let companyAd = 0;
  const sellerIdx = h.indexOf('r-seller');
  if (sellerIdx >= 0) {
    const part = h.slice(sellerIdx, sellerIdx + 4000);
    const company = /\/companies\/[a-z0-9]+/i.test(part);
    companyAd = company ? 1 : 0;
    const nameM = /r-seller--name[^>]*>([\s\S]*?)<\/div>/i.exec(part);
    const linkM = /<a[^>]*href="https:\/\/aria\.by\/companies\/[^"]*"[^>]*>([^<]{2,80})<\/a>/i.exec(part);
    seller = stripHtml(nameM ? nameM[1] : linkM ? linkM[1] : '');
  }

  // Дата размещения: <time datetime="2026-07-22 15:07">
  let listTime = null;
  const postedM = /Размещено\s*<time[^>]*datetime="([^"]+)"/i.exec(h);
  if (postedM) {
    const t = Date.parse(`${postedM[1].trim().replace(' ', 'T')}+03:00`);
    if (Number.isFinite(t)) listTime = new Date(t).toISOString();
  }
  if (!listTime) {
    const updM = />Обновлено<span class="r-list--value">(\d{2})\.(\d{2})\.(\d{4})/i.exec(h);
    if (updM) {
      const t = Date.parse(`${updM[3]}-${updM[2]}-${updM[1]}T12:00:00+03:00`);
      if (Number.isFinite(t)) listTime = new Date(t).toISOString();
    }
  }

  // Область из описания страницы («…, Минская область»)
  let regionCode = null;
  const regM = /(Брестская|Гомельская|Гродненская|Могил[её]вская|Минская|Витебская)\s+область/i.exec(h);
  if (regM) regionCode = regionCodeFromOblastName(regM[1].replace('ё', 'е'));
  else if (/<title>[^<]*\bМинск\b/i.test(h) && !/область/i.test(h.slice(0, 2000))) regionCode = 7;

  return { chips, size, plot, description, seller, companyAd, listTime, regionCode };
}

// ---------------------------------------------------------------------------
// Загрузка с проверкой браузера (cookie bp_verified)
// ---------------------------------------------------------------------------

const COOKIE_META_KEY = 'realty_bp_cookie';
let cookies = '';

function loadCookies() {
  if (cookies) return cookies;
  try {
    cookies = getMeta(COOKIE_META_KEY) || '';
  } catch {
    cookies = '';
  }
  return cookies;
}

function saveCookies(value) {
  cookies = value || '';
  try {
    setMeta(COOKIE_META_KEY, cookies || null);
  } catch {
    /* если база недоступна — просто запомним в памяти */
  }
}

function addSetCookies(res) {
  const list = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  let cur = loadCookies();
  for (const c of list) {
    const kv = c.split(';')[0];
    const name = kv.split('=')[0];
    const rest = cur.split('; ').filter((x) => x && !x.startsWith(`${name}=`));
    rest.push(kv);
    cur = rest.join('; ');
  }
  saveCookies(cur);
}

function headers(extra = {}) {
  const cookie = loadCookies();
  return { ...HEADERS, ...(cookie ? { Cookie: cookie } : {}), ...extra };
}

/** Решает проверку браузера: sha256(salt + число) == challenge */
async function solveChallenge(url, html) {
  const ridM = /var requestId = "([0-9a-f]+)"/i.exec(html);
  if (!ridM) return false;
  const rid = ridM[1];
  let lastErr = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const cr = await fetch(`${REALTY_BASE}/index.php?csc_bp=challenge&rid=${rid}`, {
        headers: headers({ Accept: '*/*', Referer: url }),
        signal: AbortSignal.timeout(30000),
      });
      addSetCookies(cr);
      const cj = await cr.json();
      const ch = cj?.challenge;
      if (cj?.status !== 'ok' || !ch) throw new Error(cj?.message || 'Не удалось получить проверку');
      let number = null;
      const max = Math.min(Number(ch.maxnumber) || 0, 2_000_000);
      for (let n = 0; n <= max; n++) {
        if (crypto.createHash('sha256').update(ch.salt + n).digest('hex') === ch.challenge) {
          number = n;
          break;
        }
      }
      if (number === null) throw new Error('Проверка браузера не решена');
      const vr = await fetch(`${REALTY_BASE}/index.php?csc_bp=verify`, {
        method: 'POST',
        headers: headers({ Accept: '*/*', 'Content-Type': 'application/json', Origin: REALTY_BASE, Referer: url }),
        body: JSON.stringify({ ...ch, number, rid }),
        signal: AbortSignal.timeout(30000),
      });
      addSetCookies(vr);
      const vj = await vr.json();
      if (vj?.status === 'ok') return true;
      throw new Error(vj?.message || 'Проверка браузера не пройдена');
    } catch (err) {
      lastErr = err;
      await sleep(800 * attempt);
    }
  }
  throw lastErr || new Error('Проверка браузера не пройдена');
}

async function fetchRealtyHtml(url) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      let res = await fetch(url, { headers: headers(), redirect: 'follow', signal: AbortSignal.timeout(30000) });
      addSetCookies(res);
      let html = await res.text();
      if (/var requestId = "[0-9a-f]+"/i.test(html) || res.status === 503) {
        const ok = await solveChallenge(url, html);
        if (ok) {
          res = await fetch(url, { headers: headers(), redirect: 'follow', signal: AbortSignal.timeout(30000) });
          addSetCookies(res);
          html = await res.text();
        }
      }
      if (res.status === 429 || res.status >= 500) throw new Error(`Realty.by временно недоступен (HTTP ${res.status})`);
      if (!res.ok) {
        const err = new Error(`Realty.by HTTP ${res.status}: ${url}`);
        err.status = res.status;
        err.fatal = res.status === 404 || res.status === 403 || res.status === 410;
        throw err;
      }
      return { html, finalUrl: res.url || url, status: res.status };
    } catch (err) {
      if (err.fatal || attempt === 3) throw err;
      await sleep(900 * 2 ** (attempt - 1));
    }
  }
  throw new Error(`Realty.by: не удалось загрузить ${url}`);
}

function scopeUrl(category, page) {
  const base = `${REALTY_BASE}/sale/country/${category}/`;
  return page > 1 ? `${base}page-${page}/` : base;
}

/** Загружает выдачу категории по всей Беларуси постранично */
export async function fetchRealtyScope({ category = 'houses', onPage = null, maxPages = 120 } = {}) {
  const collected = [];
  const seen = new Set();
  let pages = 0;
  let complete = false;

  for (let page = 1; page <= maxPages; page++) {
    let res;
    try {
      res = await fetchRealtyHtml(scopeUrl(category, page));
    } catch (err) {
      // Следующей страницы нет — выдача закончилась (последняя страница могла быть полной)
      if (page > 1 && (err.status === 404 || err.status === 410)) {
        complete = true;
        break;
      }
      throw err;
    }
    const cards = parseRealtyList(res.html, category);
    pages = page;
    let added = 0;
    for (const card of cards) {
      if (!card.id || seen.has(card.id)) continue;
      seen.add(card.id);
      collected.push(card);
      added++;
    }
    if (onPage) onPage({ page, added, fetched: collected.length });
    if (cards.length < REALTY_PAGE_SIZE) {
      complete = true;
      break;
    }
    if (added === 0) break; // сервер вернул ту же страницу — полноту не подтверждаем
    await sleep(160);
  }
  return { items: collected, pages, complete };
}

// ---------------------------------------------------------------------------
// Карта: детали только для новых карточек (описание, площадь участка, продавец, дата)
// ---------------------------------------------------------------------------

const DETAIL_MAX_PER_TASK = 90;
const DETAIL_CONCURRENCY = 3;

async function enrichDetails(cards) {
  if (!cards.length) return;
  let known = new Set();
  try {
    const db = getDb();
    for (const r of db.prepare("SELECT source_id FROM listings WHERE source = 'realty'").all()) known.add(Number(r.source_id));
    for (const r of db.prepare("SELECT source_id FROM listing_sources WHERE source = 'realty'").all()) known.add(Number(r.source_id));
  } catch {
    /* без базы загрузим детали для первых карточек */
  }
  const need = cards.filter((c) => !known.has(Number(c.id))).slice(0, DETAIL_MAX_PER_TASK);
  if (!need.length) return;
  let idx = 0;
  const worker = async () => {
    while (idx < need.length) {
      const card = need[idx++];
      try {
        const res = await fetchRealtyHtml(card.url);
        const d = parseRealtyDetail(res.html);
        card.detail = d;
        if (d.size != null && card.size == null) card.size = d.size;
        if (d.plot != null && card.plot == null) card.plot = d.plot;
        if (d.regionCode != null) card.regionCode = d.regionCode;
      } catch {
        /* без деталей карточка всё равно сохранится */
      }
      await sleep(100);
    }
  };
  await Promise.all(Array.from({ length: Math.min(DETAIL_CONCURRENCY, need.length) }, () => worker()));
}

// ---------------------------------------------------------------------------
// География
// ---------------------------------------------------------------------------

// Все города Kufar по областям — для определения области по названию в адресе
let cityIndex = null;
function allCities() {
  if (cityIndex) return cityIndex;
  cityIndex = [];
  for (const rgn of [1, 2, 3, 4, 5, 6]) {
    for (const a of areasForRegion(rgn)) {
      if (a.kind !== 'city') continue;
      cityIndex.push({ region: rgn, id: a.id, name: normGeo(a.name) });
    }
  }
  return cityIndex;
}

const CITY_PREFIX_RE = /^(?:г\.|д\.|аг\.|г\.п\.|с\.т\.|с\/т|пос\.|п\.|д\.п\.|х\.)\s*/i;

/** География карточки Realty.by в кодах Kufar: { region_code, area_code } */
export function mapRealtyGeo(card, settings = null) {
  const full = `${card?.address || ''} ${card?.title || ''}`;
  const norm = normGeo(full);
  const selectedRegions = (settings?.regions || []).map(Number);
  const selectedAreas = new Set((settings?.areas || []).map(Number));

  // Область известна из детальной страницы или из адреса
  let knownRegion = card?.regionCode != null ? Number(card.regionCode) : null;
  if (knownRegion == null) knownRegion = regionCodeFromOblastName(full);
  if (knownRegion == null && /(?:^|[,\s])(?:г\.\s*)?минск(?:[,\s]|$)/i.test(full) && !/область/.test(norm)) {
    knownRegion = 7;
  }

  // Район: «Толочинский район» / «Минский р-н»
  const distM = /([А-ЯЁ][а-яё-]+(?:ский|цкий))\s+(?:район|р-н)/iu.exec(full);
  const districtName = distM ? `${distM[1]} район` : '';
  if (districtName) {
    const order = knownRegion != null ? [knownRegion] : [...selectedRegions, ...[1, 2, 3, 4, 5, 6]];
    for (const rgn of [...new Set(order)]) {
      const id = districtAreaCode(rgn, districtName);
      if (id != null) return { region_code: rgn, area_code: id };
    }
  }

  // Города: части адреса и отдельные слова
  const parts = String(card?.address || '')
    .split(',')
    .map((s) => normGeo(s.replace(CITY_PREFIX_RE, '')))
    .filter(Boolean);
  // соберём все совпадения, затем выберем с учётом настроек
  const hits = [];
  for (const city of allCities()) {
    if (knownRegion != null && city.region !== knownRegion) continue;
    if (city.name.length < 3) continue;
    const re = new RegExp(`(?:^|[^а-яе])${city.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:[^а-яе]|$)`);
    if (parts.includes(city.name) || (city.name.length >= 4 && re.test(norm))) {
      hits.push(city);
    }
  }
  if (hits.length) {
    const pick =
      hits.find((h) => selectedRegions.includes(h.region) && selectedAreas.size && selectedAreas.has(h.id)) ||
      hits.find((h) => selectedRegions.includes(h.region)) ||
      hits[0];
    return { region_code: pick.region, area_code: pick.id };
  }
  if (knownRegion === 7) {
    // Минск: район города в адресе обычно не пишут
    for (const a of areasForRegion(7)) {
      if (a.kind === 'district' && new RegExp(`(?:^|[^а-яе])${normGeo(a.name).replace(' район', '')}(?:[^а-яе]|$)`).test(norm)) {
        return { region_code: 7, area_code: a.id };
      }
    }
    return { region_code: 7, area_code: null };
  }
  if (knownRegion != null) {
    // Область известна, но город/район не распознан — «Другие города» области
    const other = areasForRegion(knownRegion).find((a) => a.kind === 'other');
    return { region_code: knownRegion, area_code: other ? other.id : null };
  }
  return { region_code: null, area_code: null };
}

// ---------------------------------------------------------------------------
// Нормализация
// ---------------------------------------------------------------------------

function houseTypeFor(category, title) {
  if (!PROFILE.hasHouseTypes) return { code: PROFILE.defaultHouseTypeCode, name: PROFILE.defaultHouseType };
  const t = String(title || '').toLowerCase();
  const pick = (code) => ({ code, name: HOUSE_TYPE_NAME[code] || '' });
  if (/таунхаус/.test(t)) return pick('25');
  if (/часть\s+дома|полдома|пол\s+дома/.test(t)) return pick('15');
  if (/дач/.test(t) || category === 'dachi') return pick('10');
  if (/коттедж/.test(t)) return pick('5');
  if (/дом/.test(t) || category === 'houses') return pick('1');
  return pick('1');
}

/** Карточка Realty.by → структура listings */
export function normalizeRealty(card, geo = {}, { rate = null } = {}) {
  const id = Number(card?.id) || null;
  const category = card?.category || (PROFILE.hasHouseTypes ? 'houses' : 'land');
  const ht = houseTypeFor(category, card?.title || '');
  const regionCode = geo?.region_code != null ? Number(geo.region_code) : null;
  const areaCode = geo?.area_code != null ? Number(geo.area_code) : null;
  const regionName = regionCode ? REGION_NAME[regionCode] || '' : '';
  const areaRow = areaCode != null ? areasForRegion(regionCode).find((a) => a.id === areaCode) : null;

  // Цена: родная в BYN (сайт по умолчанию показывает рубли), пересчёт в USD — из «≈ … $»
  let currency = String(card?.currency || 'BYN').toUpperCase();
  if (currency === 'BYR') currency = 'BYN';
  let priceNative = toPositive(card?.price);
  let priceUsd = null;
  let priceByn = null;
  const alt = toPositive(card?.priceAlt);
  const altCur = String(card?.priceAltCurrency || '').toUpperCase();
  if (priceNative != null) {
    priceNative = round2(priceNative);
    if (currency === 'USD') {
      priceUsd = priceNative;
      if (altCur === 'BYN' && alt != null) priceByn = round2(alt);
      else priceByn = rate > 0 ? round2(priceNative * rate) : null;
    } else if (currency === 'EUR') {
      if (altCur === 'USD' && alt != null) priceUsd = round2(alt);
      priceByn = altCur === 'BYN' && alt != null ? round2(alt) : rate > 0 ? round2(priceNative * rate) : null;
    } else {
      currency = 'BYN';
      priceByn = priceNative;
      if (altCur === 'USD' && alt != null) priceUsd = round2(alt);
      else priceUsd = rate > 0 ? round2(priceNative / rate) : null;
    }
  }

  const detail = card?.detail || {};
  const sizeRaw = card?.size ?? detail.size ?? null;
  const plotRaw = card?.plot ?? detail.plot ?? null;
  const sizeM2 = PROFILE.hasHouseTypes ? toPositive(sizeRaw) : null;
  const plotSotki = toPositive(plotRaw);
  const rooms = PROFILE.hasHouseTypes && card?.rooms ? String(card.rooms) : '';
  const yearNum = card?.year != null ? Number(card.year) : null;
  const yearBuilt = PROFILE.hasHouseTypes && yearNum >= 1800 && yearNum <= 2100 ? yearNum : null;
  const floors = PROFILE.hasHouseTypes && card?.floors != null ? Number(card.floors) : null;
  const updatedIso = detail.listTime || null;

  const address = String(card?.address || '').trim();
  const title = String(card?.title || '').trim();
  const subject = truncateSubject(title || `${ht.name}${address ? `, ${address}` : ''}`);
  const description = String(detail.description || '').trim();
  const seller = String(detail.seller || '').trim();
  const companyAd = detail.companyAd ? 1 : 0;

  const params = [];
  if (ht.name) params.push({ p: 'realty_type', pl: 'Тип объекта', v: ht.name });
  if (sizeM2 != null) params.push({ p: 'realty_area_total', pl: 'Общая площадь, м²', v: sizeM2 });
  if (plotSotki != null) params.push({ p: 'realty_area_land', pl: 'Площадь участка, соток', v: plotSotki });
  if (rooms) params.push({ p: 'realty_rooms', pl: 'Комнат', v: rooms });
  if (floors != null) params.push({ p: 'realty_levels', pl: 'Этажей', v: floors });
  if (yearBuilt != null) params.push({ p: 'realty_year', pl: 'Год постройки', v: yearBuilt });
  if (districtNameFrom(card)) params.push({ p: 'realty_district', pl: 'Район', v: districtNameFrom(card) });
  if (seller) params.push({ p: 'realty_seller', pl: 'Продавец', v: seller });
  if (updatedIso) params.push({ p: 'realty_updated', pl: 'Размещено на Realty.by', v: fmtDateRu(updatedIso) });

  return {
    ad_id: realtyAdId(id),
    code: id,
    source: 'realty',
    source_id: id,
    subject,
    url: String(card?.url || `${REALTY_BASE}/sale/country/${category}/i${id}/`).trim(),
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
    district: areaRow ? areaRow.name : districtNameFrom(card),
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
    company_ad: companyAd,
    list_time: updatedIso,
    params_json: JSON.stringify(params),
  };
}

function districtNameFrom(card) {
  const m = /([А-ЯЁ][а-яё-]+(?:ский|цкий))\s+(?:район|р-н)/iu.exec(`${card?.address || ''} ${card?.title || ''}`);
  return m ? `${m[1]} район` : '';
}

function fmtDateRu(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return String(iso);
  return d.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric' });
}

// ---------------------------------------------------------------------------
// Задачи сканирования
// ---------------------------------------------------------------------------

function categoriesForProfile() {
  return PROFILE.hasHouseTypes ? ['houses', 'dachi'] : ['land'];
}

function makeRealtyTask({ category, settings }) {
  const label = REALTY_CATEGORY_LABEL[category] || 'объявления';
  // Выдача берётся по всей стране, поэтому покрыты все области (любой город/район)
  const coverage = [1, 2, 3, 4, 5, 6, 7].map((region) => ({ region, area: null, category }));
  return {
    source: 'realty',
    key: `realty:${category}`,
    title: `Realty.by · ${label}`,
    region: null,
    category,
    coverage,
    run: async ({ onPage } = {}) => {
      const res = await fetchRealtyScope({ category, onPage });
      await enrichDetails(res.items);
      const items = res.items.map((raw) => ({ raw, geo: mapRealtyGeo(raw, settings) }));
      return {
        items,
        complete: res.complete,
        coverage: res.complete ? coverage : null,
        totalReported: null,
        truncated: !res.complete,
      };
    },
  };
}

/** Задачи сканирования Realty.by по категориям профиля */
export async function buildRealtyTasks(settings) {
  const tasks = categoriesForProfile().map((category) => makeRealtyTask({ category, settings }));
  return tasks;
}

/** Только для офлайн-проверки парсера */
export function resetRealtyCookies() {
  cookies = '';
  try {
    setMeta(COOKIE_META_KEY, null);
  } catch {
    /* ignore */
  }
}
