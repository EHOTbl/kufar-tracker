import { HOUSE_TYPE_NAME, PROFILE, REGION_NAME } from './config.js';
import { areasForRegion } from './locations.js';
import {
  normGeo,
  stripDistrictWord,
  cityAreaCode,
  districtAreaCode,
  findAreaByNames,
} from './geo.js';

/**
 * irr.by — публичные HTML-страницы выдачи (Next.js App Router).
 * Список объявлений лежит в JSON-LD CollectionPage (по одному Product на карточку),
 * а тип объекта/параметры/гео-подписи — в HTML-карточках <section class="listing-card-section">.
 *
 * robots.txt irr.by запрещает адреса с «?» (пагинация ?page=, сортировки), поэтому
 * запрашиваем только первую страницу без query. Если на странице есть следующая страница
 * или число найденных больше числа карточек — считаем выдачу неполной (truncated) и
 * не снимаем с продажи объявления этого скоупа.
 */
export const IRR_BASE = 'https://irr.by';

// Первичные карточки irr.by хранятся в listings со своим диапазоном ad_id
export const IRR_AD_ID_BASE = 3_000_000_000;
export const irrAdId = (code) => IRR_AD_ID_BASE + Number(code);
export const isIrrAdId = (id) => {
  const n = Number(id);
  return n >= IRR_AD_ID_BASE && n < 4_000_000_000;
};

export const IRR_REGION_SLUG = {
  1: 'brestskaya-obl',
  2: 'gomelskaya-obl',
  3: 'grodnenskaya-obl',
  4: 'mogilevskaya-obl',
  5: 'minskaya-obl',
  6: 'vitebskaya-obl',
};
const SLUG_TO_REGION = Object.fromEntries(
  Object.entries(IRR_REGION_SLUG).map(([code, slug]) => [slug, Number(code)]),
);

const HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'ru-RU,ru;q=0.9,en;q=0.8',
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------------------
// Разбор HTML
// ---------------------------------------------------------------------------

function decodeOnce(s) {
  return String(s ?? '')
    .replace(/<!--\s*-->/g, '')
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

/** JSON-LD CollectionPage → массив объектов Product (в порядке выдачи) */
export function parseIrrJsonLd(html) {
  const items = [];
  for (const m of String(html || '').matchAll(/<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi)) {
    let data;
    try {
      data = JSON.parse(m[1]);
    } catch {
      continue;
    }
    const arr = Array.isArray(data) ? data : [data];
    for (const d of arr) {
      if (!d || d['@type'] !== 'CollectionPage') continue;
      for (const el of d.mainEntity?.itemListElement || []) {
        const item = el?.item || el;
        if (item && (item.sku || item.url)) items.push(item);
      }
    }
  }
  return items;
}

/** HTML-карточки: тип, параметры, цена, подписи гео-ссылок */
export function parseIrrCards(html) {
  const cards = [];
  const blocks = String(html || '').split(/<section[^>]*class="[^"]*listing-card-section[^"]*"[^>]*>/i).slice(1);
  for (const block of blocks) {
    const idRaw = /\/ads\/advert(\d+)/.exec(block);
    if (!idRaw) continue;
    const cf = [];
    for (const m of block.matchAll(/class="[^"]*customfields[^"]*"[^>]*>([\s\S]*?)<\/(?:p|div)>/g)) {
      const t = stripHtml(m[1]);
      if (t) cf.push(t);
    }
    const type = stripHtml((/<p[^>]*customfields[^>]*>([\s\S]*?)<\/p>/.exec(block) || [])[1] || cf[0] || '');
    const priceSpan = /<span>(\d[\d\s\u00a0]*)\s*(?:руб\.?|р\.?|\$|USD|EUR|€)<\/span>/.exec(block);
    const priceRaw = priceSpan ? Number(priceSpan[1].replace(/\D/g, '')) : null;
    const anchors = [];
    for (const m of block.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)) {
      const attrs = m[1] || '';
      if (!/anchorLink/.test(attrs)) continue;
      const href = (/href="([^"]+)"/.exec(attrs) || [])[1] || '';
      const titleAttr = decodeHtml((/title="([^"]*)"/.exec(attrs) || [])[1] || '');
      const inner = stripHtml(m[2]);
      let label = titleAttr && titleAttr !== 'undefined' ? titleAttr : inner;
      label = String(label || '').split('|')[0].replace(/\s+/g, ' ').trim();
      if (href) anchors.push({ href, label });
    }
    cards.push({ id: Number(idRaw[1]), type, cf, priceRaw, anchors });
  }
  return cards;
}

/** Число найденных объявлений из meta description / текста («… (14 предложений)») */
export function parseIrrTotal(html) {
  const src = String(html || '');
  const meta =
    (/<meta[^>]+(?:name|property)="(?:description|og:description)"[^>]+content="([^"]*)"/i.exec(src) || [])[1] || '';
  const m = /\(([\d\s\u00a0]+)\s*предложени/i.exec(decodeHtml(meta));
  if (m) {
    const n = Number(String(m[1]).replace(/\D/g, ''));
    if (Number.isFinite(n) && n >= 0) return n;
  }
  const body = stripHtml(
    src.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' '),
  );
  const m2 = /([\d][\d\s\u00a0]{0,12})\s*предложени/i.exec(body);
  if (m2) {
    const n = Number(String(m2[1]).replace(/\D/g, ''));
    if (Number.isFinite(n) && n >= 0) return n;
  }
  return null;
}

function hasIrrNext(html) {
  const src = String(html || '');
  return /rel="next"/i.test(src) || /[?&](?:amp;)?page=\d+/i.test(src);
}

/**
 * Разбор страницы выдачи irr.by: объединяет JSON-LD (цена/координаты/описание)
 * с HTML-карточками (тип, параметры, гео-подписи) по id объявления.
 */
export function parseIrrPage(html) {
  const ldItems = parseIrrJsonLd(html);
  const cards = parseIrrCards(html);
  const cardById = new Map(cards.map((c) => [String(c.id), c]));
  const items = [];
  const seen = new Set();
  for (const ld of ldItems) {
    const id =
      Number(ld?.sku) || Number((/advert(\d+)/.exec(String(ld?.url || '')) || [])[1]) || null;
    if (!id || seen.has(id)) continue;
    seen.add(id);
    items.push({ id, ld, card: cardById.get(String(id)) || null });
  }
  return {
    items,
    cardsCount: cards.length,
    rawCount: seen.size,
    totalReported: parseIrrTotal(html),
    hasNext: hasIrrNext(html),
  };
}

// ---------------------------------------------------------------------------
// URL и загрузка
// ---------------------------------------------------------------------------

/** Часть URL irr.by, относящаяся к географии: /realestate/sale-houses/[subcat/]<oblast>[/<slug>][/...] */
export function analyzeIrrPath(href) {
  let path = String(href || '');
  try {
    if (/^https?:\/\//i.test(path)) path = new URL(path).pathname;
  } catch {
    /* оставляем как есть */
  }
  path = path.split(/[?#]/)[0].replace(/\/+$/, '');
  const m = /^\/realestate\/sale-houses\/(?:(uchastok|dacha|kottedzh|taunhaus|elite)\/)?([a-z0-9-]+-obl)(?:\/([a-z0-9_-]+))?(\/.*)?$/i.exec(
    path,
  );
  if (!m) return null;
  const rest = m[4] ? m[4].replace(/^\/+|\/+$/g, '') : '';
  const extra = rest ? rest.split('/') : [];
  return {
    subcat: m[1] || null,
    regionSlug: m[2] || null,
    slug: m[3] || null,
    depth: m[3] ? 1 + extra.length : 0,
    extra,
    path,
  };
}

/** Слаг области irr.by → код области Kufar (Минск отдельного слага не имеет) */
export function regionCodeFromIrrSlug(slug) {
  return SLUG_TO_REGION[String(slug || '').toLowerCase()] || null;
}

function categoryPrefix() {
  return PROFILE.hasHouseTypes ? '' : 'uchastok/';
}

function irrBasePath(oblastSlug, slug = null) {
  const base = `/realestate/sale-houses/${categoryPrefix()}${oblastSlug}`;
  return slug ? `${base}/${slug}` : base;
}

async function fetchIrrUrl(pathWithQuery) {
  const url = pathWithQuery.startsWith('http') ? pathWithQuery : `${IRR_BASE}${pathWithQuery}`;
  let lastErr = null;
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const res = await fetch(url, { headers: HEADERS, redirect: 'follow', signal: AbortSignal.timeout(30000) });
      if (res.status === 429 || res.status >= 500) throw new Error(`irr.by временно недоступен (HTTP ${res.status})`);
      if (!res.ok) {
        const err = new Error(`irr.by HTTP ${res.status}: ${url}`);
        err.status = res.status;
        err.fatal = res.status === 404 || res.status === 403 || res.status === 410;
        throw err;
      }
      const html = await res.text();
      return { html, finalUrl: res.url || url };
    } catch (err) {
      lastErr = err;
      if (err.fatal || attempt === 4) break;
      await sleep(800 * 2 ** (attempt - 1));
    }
  }
  throw lastErr;
}

/** Одна страница выдачи irr.by (без query — robots.txt запрещает «?») */
export async function fetchIrrScope({ path, onPage = null } = {}) {
  const res = await fetchIrrUrl(path.startsWith('/') ? path : `/${path}`);
  const parsed = parseIrrPage(res.html);
  if (parsed.cardsCount > 0 && parsed.items.length === 0) {
    throw new Error('irr.by: не удалось разобрать страницу выдачи (JSON-LD не совпал с карточками)');
  }
  if (onPage) onPage({ page: 1, added: parsed.items.length, fetched: parsed.items.length, total: parsed.totalReported });
  const truncated = parsed.hasNext || (parsed.totalReported != null && parsed.rawCount < parsed.totalReported);
  return {
    items: parsed.items,
    pages: 1,
    totalReported: parsed.totalReported,
    hasNext: parsed.hasNext,
    truncated,
    complete: !truncated,
    finalUrl: res.finalUrl,
  };
}

/** Гео-ссылки страницы области: подпись («Могилевский р-н», «Могилев») → слаг */
export function parseIrrGeoLinks(html, oblastSlug) {
  const out = new Map();
  for (const m of String(html || '').matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)) {
    const attrs = m[1] || '';
    const href = (/href="([^"]+)"/.exec(attrs) || [])[1] || '';
    const a = analyzeIrrPath(href);
    if (!a || a.regionSlug !== oblastSlug || !a.slug || a.depth !== 1) continue;
    if (a.subcat && a.subcat !== 'uchastok') continue;
    if (a.subcat === 'uchastok' && PROFILE.hasHouseTypes) continue;
    if (!a.subcat && !PROFILE.hasHouseTypes) continue;
    const titleAttr = decodeHtml((/title="([^"]*)"/.exec(attrs) || [])[1] || '');
    const inner = stripHtml(m[2]);
    const label = String(titleAttr && titleAttr !== 'undefined' ? titleAttr : inner)
      .split('|')[0]
      .replace(/\s+/g, ' ')
      .trim();
    if (!label) continue;
    if (/обл\.?$/i.test(label)) continue;
    const key = stripDistrictWord(label);
    if (key && !out.has(key)) out.set(key, { slug: a.slug, label });
  }
  return out;
}

function oblastCoverage(region) {
  const r = Number(region);
  if (r === 5) return [{ region: 5, area: null }, { region: 7, area: null }];
  return [{ region: r, area: null }];
}

/**
 * Задачи сканирования irr.by по настройкам географии.
 * Для выбранных городов/районов слаги ищутся в гео-ссылках страницы области;
 * если слаг не найден — сканируется страница области (с фильтром по географии).
 */
export async function buildIrrTasks(settings) {
  const tasks = [];
  const regions = [...new Set((settings.regions || []).map(Number))].filter((r) => REGION_NAME[r]).sort((a, b) => a - b);
  const warnings = [];

  for (const region of regions) {
    const areas = (settings.areas || [])
      .map(Number)
      .filter((id) => areasForRegion(region).some((a) => a.id === id))
      .map((id) => areasForRegion(region).find((a) => a.id === id))
      .filter(Boolean);

    if (region === 7) {
      // Минск отдельной области не имеет: город — minskaya-obl/minsk-place
      tasks.push(makeIrrTask({ region: 7, oblastSlug: 'minskaya-obl', slug: 'minsk-place', areaId: null, title: 'IRR.BY · Минск' }));
      continue;
    }
    const oblastSlug = IRR_REGION_SLUG[region];
    if (!areas.length) {
      tasks.push(
        makeIrrTask({
          region,
          oblastSlug,
          slug: null,
          areaId: null,
          coverage: oblastCoverage(region),
          title: `IRR.BY · ${REGION_NAME[region]}`,
        }),
      );
      continue;
    }

    let geoLinks = null;
    try {
      const res = await fetchIrrUrl(irrBasePath(oblastSlug));
      geoLinks = parseIrrGeoLinks(res.html, oblastSlug);
    } catch (err) {
      warnings.push(`irr.by: не удалось получить ссылки городов/районов (${err?.message || err})`);
    }

    let needFallback = false;
    for (const area of areas) {
      const key = stripDistrictWord(area.name);
      const hit = geoLinks ? geoLinks.get(key) : null;
      if (!hit) {
        needFallback = true;
        continue;
      }
      tasks.push(
        makeIrrTask({
          region,
          oblastSlug,
          slug: hit.slug,
          areaId: area.id,
          coverage: [{ region, area: area.id }],
          title: `IRR.BY · ${area.name}`,
        }),
      );
    }
    if (needFallback) {
      tasks.push(
        makeIrrTask({
          region,
          oblastSlug,
          slug: null,
          areaId: null,
          coverage: oblastCoverage(region),
          title: `IRR.BY · ${REGION_NAME[region]}`,
        }),
      );
    }
  }
  if (warnings.length) tasks.warnings = warnings;
  return tasks;
}

function makeIrrTask({ region, oblastSlug, slug, areaId, coverage, title }) {
  const path = irrBasePath(oblastSlug, slug);
  return {
    source: 'irr',
    key: `irr:${path}`,
    title,
    region,
    oblastSlug,
    slug,
    areaId,
    path,
    coverage: coverage || [{ region, area: areaId }],
    run: async ({ onPage } = {}) => {
      const res = await fetchIrrScope({ path, onPage });
      const fp = analyzeIrrPath(res.finalUrl);
      const samePage =
        !!fp && fp.regionSlug === oblastSlug && (fp.slug || null) === (slug || null) && fp.subcat === (PROFILE.hasHouseTypes ? null : 'uchastok');
      let cov = null;
      if (res.complete) {
        if (samePage) cov = coverage || [{ region, area: areaId }];
        else if (fp && fp.regionSlug && !fp.slug) {
          const rg = regionCodeFromIrrSlug(fp.regionSlug);
          if (rg) cov = oblastCoverage(rg);
        } else if (fp && fp.regionSlug === 'minskaya-obl' && fp.slug === 'minsk-place' && !fp.subcat) {
          cov = [{ region: 7, area: null }];
        }
      }
      const ctx = samePage && areaId != null ? { forcedRegion: region, forcedAreaId: areaId } : { region };
      const items = res.items.map((raw) => ({ raw, geo: mapIrrGeo(raw, ctx) }));
      return {
        items,
        complete: res.complete,
        coverage: cov,
        totalReported: res.totalReported,
        truncated: res.truncated,
      };
    },
  };
}

// ---------------------------------------------------------------------------
// Нормализация
// ---------------------------------------------------------------------------

export function irrKindOf(item) {
  const type = normGeo(item?.card?.type || '');
  const name = String(item?.ld?.name || '').toLowerCase().replace(/ё/g, 'е');
  if (/участ/.test(type)) return 'land';
  if (/дач/.test(type)) return 'dacha';
  if (/таунхаус/.test(type)) return 'townhouse';
  if (/коттедж/.test(type)) return 'cottage';
  if (/(част|пол).*дом/.test(type)) return 'part';
  if (/дом/.test(type)) return 'house';
  // тип не распознан — смотрим название
  if (/участ/.test(name) && !/дом|коттедж|дач/.test(name)) return 'land';
  if (/дач/.test(name)) return 'dacha';
  return 'house';
}

export function irrKindAllowed(item) {
  const kind = irrKindOf(item);
  return PROFILE.hasHouseTypes ? kind !== 'land' : kind === 'land';
}

function houseTypeForKind(kind) {
  if (!PROFILE.hasHouseTypes) return { code: PROFILE.defaultHouseTypeCode, name: PROFILE.defaultHouseType };
  const code =
    kind === 'dacha' ? '10' : kind === 'cottage' ? '5' : kind === 'townhouse' ? '25' : kind === 'part' ? '15' : '1';
  return { code, name: HOUSE_TYPE_NAME[code] || '' };
}

const parseNum = (s) => {
  const m = /(\d+(?:[.,]\d+)?)/.exec(String(s || '').replace(/\u00a0/g, ' '));
  if (!m) return null;
  const n = Number(m[1].replace(',', '.'));
  return Number.isFinite(n) && n > 0 ? n : null;
};

function round2(v) {
  return v == null || !Number.isFinite(v) ? null : Math.round(v * 100) / 100;
}

/** География объекта irr.by в кодах Kufar: { region_code, area_code } */
export function mapIrrGeo(item, ctx = {}) {
  const forcedAreaId = ctx?.forcedAreaId != null ? Number(ctx.forcedAreaId) : null;
  const forcedRegion = ctx?.forcedRegion != null ? Number(ctx.forcedRegion) : ctx?.region != null ? Number(ctx.region) : null;
  const ld = item?.ld || {};
  const anchors = item?.card?.anchors || [];
  const parsed = anchors
    .map((a) => ({ ...a, p: analyzeIrrPath(a.href) }))
    .filter((a) => a.p && a.p.regionSlug && SLUG_TO_REGION[a.p.regionSlug] && a.p.regionSlug !== 'minskaya-obl' ? true : a.p && SLUG_TO_REGION[a.p.regionSlug]);

  let regionSlug = null;
  for (const a of parsed) {
    if (SLUG_TO_REGION[a.p.regionSlug]) {
      regionSlug = a.p.regionSlug;
      break;
    }
  }
  let region = regionSlug ? SLUG_TO_REGION[regionSlug] : forcedRegion;

  const sameSlugAnchors = parsed.filter((a) => !regionSlug || a.p.regionSlug === regionSlug);
  const placeAnchors = sameSlugAnchors.filter((a) => a.p.depth === 1);
  const placeLabels = placeAnchors.map((a) => a.label).filter(Boolean);
  const allLabels = sameSlugAnchors.map((a) => a.label).filter(Boolean);
  const isDistrictLabel = (l) => /(^|\s)(р-н|район)$/i.test(normGeo(l));
  const places = placeLabels.filter((l) => !isDistrictLabel(l) && !/обл\.?$/i.test(l));
  const districts = [...new Set(allLabels.filter(isDistrictLabel))];

  const locality = String(ld?.contentLocation?.address?.addressLocality || '').trim();
  if (
    (region === 5 || forcedRegion === 5 || forcedRegion === 7) &&
    (normGeo(locality) === 'минск' || places.some((p) => normGeo(p) === 'минск') || parsed.some((a) => a.p.slug === 'minsk-place'))
  ) {
    region = 7;
  }
  if (!region) return { region_code: null, area_code: null };

  if (forcedAreaId != null) return { region_code: region, area_code: forcedAreaId };

  if (region === 7) {
    const areas = areasForRegion(7);
    for (const l of [...places, ...districts]) {
      const base = stripDistrictWord(l);
      const d = areas.find((a) => a.kind === 'district' && (normGeo(a.name) === base || normGeo(a.name) === normGeo(l)));
      if (d) return { region_code: 7, area_code: d.id };
    }
    return { region_code: 7, area_code: null };
  }

  // 1) город из JSON-LD (если он есть в справочнике Kufar)
  const cityFromLd = cityAreaCode(region, locality);
  if (cityFromLd != null) return { region_code: region, area_code: cityFromLd };
  // 2) город из подписей-ссылок карточки
  for (const p of places) {
    const c = cityAreaCode(region, p);
    if (c != null) return { region_code: region, area_code: c };
  }
  // 3) район из подписей карточки или названия объявления («… Осиповичский район …»)
  const districtFromName = /([А-ЯЁа-яё-]+(?:ский|цкий|ой|ый))\s+(?:район|р-н)(?![а-яё])/iu.exec(String(ld?.name || ''));
  for (const d of [...districts, districtFromName ? districtFromName[0] : ''].filter(Boolean)) {
    const code = districtAreaCode(region, d);
    if (code != null) return { region_code: region, area_code: code };
  }
  // 4) иначе — как в Realt: «Другие города» области
  return { region_code: region, area_code: findAreaByNames(region, { cityName: locality }) };
}

function fmtIsoDate(v) {
  if (!v) return '';
  const d = new Date(v);
  if (!Number.isFinite(d.getTime())) return String(v);
  return d.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric' });
}

/**
 * Преобразует объект irr.by в структуру, совместимую с БД.
 * rate — курс USD НБРБ (для пересчёта цен в BYN).
 */
export function normalizeIrr(item, geo = {}, { rate = null } = {}) {
  const ld = item?.ld || {};
  const card = item?.card || {};
  const id = Number(item?.id || ld?.sku) || null;
  const kind = irrKindOf(item);
  const ht = houseTypeForKind(kind);
  const regionCode = geo?.region_code != null ? Number(geo.region_code) : null;
  const areaCode = geo?.area_code != null ? Number(geo.area_code) : null;

  const offers = ld?.offers || {};
  const amount = Number(offers.price);
  const cur = String(offers.priceCurrency || 'BYN').toUpperCase();
  let currency = 'BYN';
  let priceNative = null;
  let priceByn = null;
  let priceUsd = null;
  if (Number.isFinite(amount) && amount > 0) {
    if (cur === 'USD') {
      currency = 'USD';
      priceNative = round2(amount);
      priceUsd = round2(amount);
      priceByn = rate > 0 ? round2(amount * rate) : null;
    } else if (cur === 'EUR') {
      currency = 'EUR';
      priceNative = round2(amount);
    } else {
      currency = 'BYN';
      priceNative = round2(amount);
      priceByn = round2(amount);
      priceUsd = rate > 0 ? round2(amount / rate) : null;
    }
  } else if (card.priceRaw > 0) {
    currency = 'BYN';
    priceNative = card.priceRaw;
    priceByn = card.priceRaw;
    priceUsd = rate > 0 ? round2(card.priceRaw / rate) : null;
  }

  const name = decodeHtml(String(ld?.name || '')).replace(/\s+/g, ' ').trim();
  const cf = Array.isArray(card.cf) ? card.cf : [];
  const cfText = cf.join(' | ');
  const locality = String(ld?.contentLocation?.address?.addressLocality || '').trim();
  const street = String(ld?.contentLocation?.address?.streetAddress || '').trim();
  const areaRow = areaCode != null ? areasForRegion(regionCode).find((a) => a.id === areaCode) : null;
  const district = areaRow ? areaRow.name : locality;
  const address = [locality, street].filter(Boolean).join(', ');

  // Площадь дома: из названия («общая площадь: 56м²») или из параметров карточки
  let sizeM2 = null;
  if (PROFILE.hasHouseTypes) {
    const fromName = /общая площадь:\s*([\d.,]+)\s*м/i.exec(name);
    if (fromName) sizeM2 = parseNum(fromName[1]);
    if (sizeM2 == null) {
      for (const c of cf) {
        const m = /^([\d.,]+)\s*м²$/i.exec(c);
        if (m) {
          const v = parseNum(m[1]);
          if (v != null && v >= 8) {
            sizeM2 = v;
            break;
          }
        }
      }
    }
  }
  // Площадь участка (сотки): параметры карточки или название
  let plotSotki = null;
  for (const c of cf) {
    const m = /^([\d.,]+)\s*сот/i.exec(c);
    if (m) {
      plotSotki = parseNum(m[1]);
      if (plotSotki != null) break;
    }
  }
  if (plotSotki == null) {
    const m = /([\d.,]+)\s*сот\.?/i.exec(`${name} ${cfText}`);
    if (m) plotSotki = parseNum(m[1]);
  }
  if (!PROFILE.hasHouseTypes && sizeM2 != null) sizeM2 = null;

  let rooms = '';
  if (PROFILE.hasHouseTypes) {
    const m = /(\d+)\s*-?\s*комн/i.exec(`${cfText} | ${name}`);
    if (m) rooms = m[1];
  }
  let yearBuilt = null;
  if (PROFILE.hasHouseTypes) {
    const m = /(\d{4})\s*год/i.exec(name);
    if (m) {
      const y = Number(m[1]);
      if (y >= 1800 && y <= 2100) yearBuilt = y;
    }
  }

  const geoCoords = ld?.contentLocation?.geo || {};
  const lat = Number(geoCoords.latitude);
  const lon = Number(geoCoords.longitude);
  const img = Array.isArray(ld?.image) ? ld.image[0] : ld?.image;
  const description = String(ld?.description || '').replace(/\r/g, '').trim();
  const seller = String(ld?.brand?.name || '').trim();
  const companyAd = seller && !/@/.test(seller) && !/^\+?\d/.test(seller) ? 1 : 0;

  const params = [];
  const typeLabel = String(card.type || '').trim() || ht.name;
  if (typeLabel) params.push({ p: 'irr_type', pl: 'Тип объекта', v: typeLabel });
  if (PROFILE.hasHouseTypes && sizeM2 != null) params.push({ p: 'irr_area_total', pl: 'Общая площадь, м²', v: sizeM2 });
  if (plotSotki != null) params.push({ p: 'irr_area_land', pl: 'Площадь участка, соток', v: plotSotki });
  if (PROFILE.hasHouseTypes && rooms) params.push({ p: 'irr_rooms', pl: 'Комнат', v: rooms });
  if (PROFILE.hasHouseTypes && yearBuilt != null) params.push({ p: 'irr_year', pl: 'Год постройки', v: yearBuilt });
  if (district) params.push({ p: 'irr_district', pl: 'Район', v: district });
  if (locality) params.push({ p: 'irr_town', pl: 'Населённый пункт', v: locality });
  if (seller) params.push({ p: 'irr_seller', pl: 'Продавец', v: seller });
  if (ld?.datePosted) params.push({ p: 'irr_updated', pl: 'Опубликовано на IRR.BY', v: fmtIsoDate(ld.datePosted) });

  let url = String(ld?.url || '').trim();
  if (!url && id) url = `${IRR_BASE}/ads/advert${id}`;

  return {
    ad_id: irrAdId(id),
    code: id,
    source: 'irr',
    source_id: id,
    subject: name.length > 160 ? `${name.slice(0, 157).trimEnd()}…` : name,
    url,
    category: PROFILE.hasHouseTypes ? 'houses' : 'land',
    house_type: ht.name,
    house_type_code: ht.code,
    price_native: priceNative,
    price_byn: priceByn,
    price_usd: priceUsd,
    currency,
    region: regionCode ? REGION_NAME[regionCode] || '' : '',
    region_code: regionCode,
    area_code: areaCode,
    district,
    address,
    rooms,
    size_m2: PROFILE.hasHouseTypes ? sizeM2 : null,
    plot_sotki: plotSotki,
    year_built: yearBuilt,
    walls: '',
    lat: Number.isFinite(lat) && lat !== 0 ? lat : null,
    lon: Number.isFinite(lon) && lon !== 0 ? lon : null,
    image_url: img ? String(img) : null,
    body_short: description.slice(0, 4000),
    seller,
    company_ad: companyAd,
    list_time: ld?.datePosted || null,
    params_json: JSON.stringify(params),
  };
}
