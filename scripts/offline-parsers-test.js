/**
 * Офлайн-тесты парсеров Realt.by, IRR.BY и Domovita.by на реальных сохранённых страницах
 * из scripts/fixtures/ — без единого сетевого запроса (fetch намеренно отключён).
 *
 * Профиль houses запускается напрямую, профиль land — дочерним процессом с KUFAR_PROFILE=land.
 * Запуск: npm run test:offline (или node scripts/offline-parsers-test.js)
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIX = path.join(HERE, 'fixtures');
const fixture = (...parts) => path.join(FIX, ...parts);

const { PROFILE } = await import('../src/config.js');
const { areasForRegion } = await import('../src/locations.js');
const { cityAreaCode, districtAreaCode } = await import('../src/geo.js');
const {
  realtAdId, mapRealtGeo, normalizeRealt, parseRealtNextData, buildRealtFetchGroups,
  buildKufarMatchIndex, buildRealtMatchIndex, findKufarDuplicate, findRealtDuplicate,
  findExternalDuplicate, makeExternalIndexItem, matchExternalItems,
  priceDifference,
} = await import('../src/realt.js');
const {
  irrAdId, IRR_REGION_SLUG, parseIrrPage, parseIrrGeoLinks, analyzeIrrPath, regionCodeFromIrrSlug,
  irrKindOf, irrKindAllowed, mapIrrGeo, normalizeIrr, buildIrrTasks,
} = await import('../src/irr.js');
const {
  domovitaAdId, parseDomovitaNextData, parseDomovitaHtmlPage, parseDomovitaSitemap,
  setDomovitaSitemapForTests, resetDomovitaSitemapCache, resolveDomovitaAreaSlug,
  mapDomovitaHouseGeo, mapDomovitaHtmlGeo, normalizeDomovitaHouse, normalizeDomovitaHtml,
  buildDomovitaTasks,
} = await import('../src/domovita.js');
const { detectRealtPriceChange } = await import('../src/scanner.js');

// Сеть отключена: любой случайный fetch — ошибка теста, а не «повезло/не повезло» с интернетом.
globalThis.fetch = async () => {
  throw new Error('Сеть отключена: офлайн-тест парсеров');
};

const isLand = PROFILE.key === 'land';
let failed = 0;
let passed = 0;
function check(name, cond, extra = '') {
  if (cond) {
    passed++;
    console.log(`  ✓ ${name}`);
  } else {
    failed++;
    console.error(`  ✗ ${name} ${extra}`);
  }
}
const sortKeys = (keys) => [...keys].sort().join(',');

const areas = areasForRegion(4);
const mogCity = areas.find((a) => a.name === 'Могилев');
const mogDistrict = areas.find((a) => a.kind === 'district' && a.name.startsWith('Могилевский'));
const chausy = areas.find((a) => a.name === 'Чаусы');

// Фикстуры читаются один раз — они нужны и в общих проверках (houses), и в land-прогоне.
const realtParsed = parseRealtNextData(
  `<html><script id="__NEXT_DATA__" type="application/json">${fs.readFileSync(
    fixture('realt', 'realt-mogilev.next.json'),
    'utf8',
  )}</script></html>`,
);
const realtRaw = (code) => realtParsed?.objects.find((o) => Number(o.code) === code);
const realtNorm = (code) => {
  const raw = realtRaw(code);
  const geo = mapRealtGeo(raw, [4]);
  return { raw, geo, norm: normalizeRealt(raw, geo) };
};
const irrHouseHtml = fs.readFileSync(fixture('irr', 'irr-mog-house.html'), 'utf8');
const irrPlotHtml = fs.readFileSync(fixture('irr', 'irr-mog-plot.html'), 'utf8');
const irrOblHtml = fs.readFileSync(fixture('irr', 'irr-mog-obl.html'), 'utf8');
const irrAllPlotHtml = fs.readFileSync(fixture('irr', 'irr-all-uchastok.html'), 'utf8');
const dvDachaHtml = fs.readFileSync(fixture('domovita', 'dv-mog-dacha.html'), 'utf8');
const dvPlotHtml = fs.readFileSync(fixture('domovita', 'dv-mog-plot.html'), 'utf8');
const dvOblPlotHtml = fs.readFileSync(fixture('domovita', 'dv-mog-obl-plot.html'), 'utf8');
const dvRayonPlotHtml = fs.readFileSync(fixture('domovita', 'dv-mog-rayon-plot.html'), 'utf8');
const dvSitemapXml = fs.readFileSync(fixture('domovita', 'sitemap-towns.xml'), 'utf8');
const dvSitemap = parseDomovitaSitemap(dvSitemapXml);

// Общие проверки выполняются в профиле houses; профиль land запускает только свои проверки
// (см. раздел 4 ниже) — там свои PROFILE, фильтры типов и категории Domovita.
if (!isLand) {
// ---------------------------------------------------------------------------
// Realt.by
// ---------------------------------------------------------------------------
console.log('\n1. Realt.by — __NEXT_DATA__, нормализация, гео, дубли, изменение цены');
check(
  'Realt: __NEXT_DATA__ реальной страницы — 6 объектов, totalCount 569, pageSize 30',
  !!realtParsed && realtParsed.objects.length === 6 && realtParsed.totalCount === 569 && realtParsed.pageSize === 30,
  JSON.stringify(realtParsed && { n: realtParsed.objects.length, total: realtParsed.totalCount, ps: realtParsed.pageSize }),
);
const rCity = realtNorm(4154052);
const rOsip = realtNorm(4247490);
const rCottage = realtNorm(4245922);
const rTown = realtNorm(4251289);
const rPart = realtNorm(4270757);
const rDacha = realtNorm(4062254);

check(
  'Realt: дом в Могилёве (BYN 933, «Дом», 212.63 м², 12 соток) → гео 4/13, цены USD/BYN',
  rCity.geo.region_code === 4 && rCity.geo.area_code === mogCity.id && rCity.norm.source === 'realt' &&
    rCity.norm.ad_id === realtAdId(4154052) && rCity.norm.source_id === 4154052 && rCity.norm.category === '11' &&
    rCity.norm.currency === 'BYR' && rCity.norm.price_native === 430000 && rCity.norm.price_byn === 430000 && rCity.norm.price_usd === 142182 &&
    rCity.norm.house_type_code === '1' && rCity.norm.house_type === 'Дом' && rCity.norm.size_m2 === 212.63 && rCity.norm.plot_sotki === 12 &&
    rCity.norm.district === 'Могилев' && rCity.norm.lat === 53.8609 && rCity.norm.lon === 30.461 &&
    rCity.norm.url === 'https://realt.by/mogilev-region/sale-cottages/object/4154052/' &&
    rCity.norm.list_time === '2026-06-15T14:38:12+03:00' && /^Крепость на ул\. Соловьиной/.test(rCity.norm.subject),
  JSON.stringify({ geo: rCity.geo, cur: rCity.norm.currency, pn: rCity.norm.price_native, usd: rCity.norm.price_usd, ht: rCity.norm.house_type_code }),
);
check(
  'Realt: дом в Осиповичах — район Осиповичи (4/14), а не «другие города» области',
  rOsip.geo.region_code === 4 && rOsip.geo.area_code === 14 && rOsip.norm.district === 'Осиповичи' &&
    rOsip.norm.price_native === 271000 && rOsip.norm.price_usd === 89608 && rOsip.norm.size_m2 === 124 && rOsip.norm.plot_sotki === 15 &&
    /Осиповичи/.test(rOsip.norm.subject),
  JSON.stringify({ geo: rOsip.geo, district: rOsip.norm.district }),
);
check(
  'Realt: коттедж в Могилёвском районе → 4/154, тип «Коттедж»',
  rCottage.geo.region_code === 4 && rCottage.geo.area_code === mogDistrict.id && rCottage.norm.house_type_code === '5' &&
    rCottage.norm.house_type === 'Коттедж' && rCottage.norm.district === mogDistrict.name &&
    rCottage.norm.price_native === 1070000 && rCottage.norm.price_usd === 353801 && rCottage.norm.size_m2 === 296.8 && rCottage.norm.plot_sotki === 42,
  JSON.stringify({ geo: rCottage.geo, ht: rCottage.norm.house_type_code }),
);
check(
  'Realt: таунхаус в USD → тип «Таунхаус», родная цена USD и пересчёт в BYN',
  rTown.geo.region_code === 4 && rTown.geo.area_code === mogDistrict.id && rTown.norm.house_type_code === '25' &&
    rTown.norm.currency === 'USD' && rTown.norm.price_native === 120000 && rTown.norm.price_usd === 120000 && rTown.norm.price_byn === 362916 &&
    rTown.norm.size_m2 === 110.7 && rTown.norm.plot_sotki === 32.34,
  JSON.stringify({ cur: rTown.norm.currency, pn: rTown.norm.price_native, pb: rTown.norm.price_byn, ht: rTown.norm.house_type_code }),
);
check(
  'Realt: часть дома в Бобруйске → город Бобруйск (4/12), тип «Часть дома»',
  rPart.geo.region_code === 4 && rPart.geo.area_code === 12 && rPart.norm.house_type_code === '15' &&
    rPart.norm.currency === 'USD' && rPart.norm.price_native === 8500 && rPart.norm.price_byn === 25707 &&
    rPart.norm.district === 'Бобруйск' && rPart.norm.size_m2 === 55.5 && rPart.norm.plot_sotki === 12.6,
  JSON.stringify({ geo: rPart.geo, ht: rPart.norm.house_type_code }),
);
check(
  'Realt: дача (category 13) → /sale-dachi/, тип «Дача», 4/154',
  rDacha.geo.region_code === 4 && rDacha.geo.area_code === mogDistrict.id && rDacha.norm.category === '13' &&
    rDacha.norm.house_type_code === '10' && rDacha.norm.house_type === 'Дача' &&
    rDacha.norm.currency === 'USD' && rDacha.norm.price_native === 19300 && rDacha.norm.price_usd === 19300 && rDacha.norm.price_byn === 58369 &&
    rDacha.norm.size_m2 === 160 && rDacha.norm.plot_sotki === 6.25 &&
    rDacha.norm.url === 'https://realt.by/mogilev-region/sale-dachi/object/4062254/',
  JSON.stringify({ url: rDacha.norm.url, ht: rDacha.norm.house_type_code, geo: rDacha.geo }),
);
const realtGroups = buildRealtFetchGroups({ regions: [4], areas: [mogCity.id] });
check(
  'Realt: группа запросов для Могилёвской области с выбранным городом',
  realtGroups.length === 1 && realtGroups[0].regionSlug === 'mogilev-region' &&
    realtGroups[0].selectedRegions.join(',') === '4' &&
    realtGroups[0].areasByRegion.get(4).selected.has(mogCity.id) && realtGroups[0].areasByRegion.get(4).selected.size === 1,
  JSON.stringify(realtGroups.map((g) => ({ slug: g.regionSlug, sel: [...g.areasByRegion.get(4).selected] }))),
);

// Дубль реального объекта Realt.by ↔ Kufar (описание/координаты/площадь взяты из фикстуры)
const kufarFromRealt = {
  ad_id: 1000001,
  subject: 'Дом',
  body_short: rCity.norm.body_short,
  lat: rCity.norm.lat,
  lon: rCity.norm.lon,
  size_m2: rCity.norm.size_m2,
  plot_sotki: rCity.norm.plot_sotki,
};
const mFwd = findKufarDuplicate(rCity.norm, buildKufarMatchIndex([kufarFromRealt]));
const mBack = findRealtDuplicate(kufarFromRealt, buildRealtMatchIndex([rCity.norm]));
check(
  'Realt: дубль реального объекта (4154052) находится в обе стороны',
  !!mFwd && mFwd.k.ad_id === kufarFromRealt.ad_id && mFwd.dist === 0 && mFwd.contain === 1 && mFwd.sizeOk && mFwd.landOk &&
    !!mBack && mBack.k.source_id === 4154052,
  JSON.stringify({ fwd: mFwd && { ad: mFwd.k.ad_id, dist: mFwd.dist, contain: mFwd.contain }, back: mBack && mBack.k.source_id }),
);
const pdRealt = priceDifference(rOsip.norm.price_usd, rCottage.norm.price_usd);
check(
  'цена Realt: разница цен дубля считается в долларах (порог 50 $ / 0,5%)',
  pdRealt.price_differs === true && pdRealt.price_diff_usd === rCottage.norm.price_usd - rOsip.norm.price_usd && pdRealt.price_direction === 'more_expensive' &&
    priceDifference(100000, 100030).price_differs === false,
  JSON.stringify(pdRealt),
);
const rOsipOld = rOsip.norm;
const rOsipNew = normalizeRealt(
  { ...rOsip.raw, price: 250000, priceRates: { ...rOsip.raw.priceRates, '933': 250000, '840': 82680 } },
  rOsip.geo,
);
const rChange = detectRealtPriceChange(rOsipOld, rOsipNew);
const rRateOnly = detectRealtPriceChange(rOsipOld, normalizeRealt({ ...rOsip.raw, priceRates: { ...rOsip.raw.priceRates, '840': 90000 } }, rOsip.geo));
check(
  'Realt: изменение цены в BYN фиксируется, изменение только курса USD — нет',
  !!rChange && rChange.dir === 'price_down' && rChange.currency === 'BYR' &&
    rChange.oldNative === 271000 && rChange.newNative === 250000 && rChange.oldUsd === 89608 && rChange.newUsd === 82680 && rRateOnly === null,
  JSON.stringify({ rChange, rRateOnly }),
);

// ---------------------------------------------------------------------------
// IRR.BY
// ---------------------------------------------------------------------------
console.log('\n2. IRR.BY — JSON-LD + HTML-карточки, гео, типы, дубли/задачи');
const irrHousePage = parseIrrPage(irrHouseHtml);
const irrPlotPage = parseIrrPage(irrPlotHtml);
const irrOblPage = parseIrrPage(irrOblHtml);
const irrAllPlotPage = parseIrrPage(irrAllPlotHtml);
const irrItem = (page, id) => page.items.find((it) => it.id === id);

check(
  'IRR: страница домов Могилёва — 6 карточек, 6 объявлений, totalReported 6, без следующей страницы',
  irrHousePage.items.length === 6 && irrHousePage.cardsCount === 6 && irrHousePage.rawCount === 6 &&
    irrHousePage.totalReported === 6 && irrHousePage.hasNext === false &&
    sortKeys(irrHousePage.items.map((it) => it.id)) === '13375815,16071897,16105747,16130903,16132313,16132796',
  JSON.stringify({ n: irrHousePage.items.length, cards: irrHousePage.cardsCount, total: irrHousePage.totalReported, next: irrHousePage.hasNext }),
);

const irrHouseItem = irrItem(irrHousePage, 16132796);
const irrHouseGeo = mapIrrGeo(irrHouseItem, { region: 4 });
const irrHouseNorm = normalizeIrr(irrHouseItem, irrHouseGeo, { rate: 3.25 });
check(
  'IRR: дом с баней (16132796) — гео 4/13, BYN → USD по курсу, 56 м², 17 соток, 4 комнаты',
  irrHouseGeo.region_code === 4 && irrHouseGeo.area_code === mogCity.id &&
    irrHouseNorm.source === 'irr' && irrHouseNorm.ad_id === irrAdId(16132796) && irrHouseNorm.source_id === 16132796 &&
    irrHouseNorm.category === 'houses' && irrHouseNorm.house_type_code === '1' && irrHouseNorm.house_type === 'Дом' &&
    irrHouseNorm.currency === 'BYN' && irrHouseNorm.price_native === 136661 && irrHouseNorm.price_byn === 136661 &&
    Math.abs(irrHouseNorm.price_usd - 42049.54) < 0.02 &&
    irrHouseNorm.size_m2 === 56 && irrHouseNorm.plot_sotki === 17 && irrHouseNorm.rooms === '4' &&
    irrHouseNorm.url === 'https://irr.by/ads/advert16132796',
  JSON.stringify({ geo: irrHouseGeo, cur: irrHouseNorm.currency, pn: irrHouseNorm.price_native, usd: irrHouseNorm.price_usd, ht: irrHouseNorm.house_type_code }),
);
const irrCottageItem = irrItem(irrHousePage, 16130903);
const irrCottageNorm = normalizeIrr(irrCottageItem, mapIrrGeo(irrCottageItem, { region: 4 }), { rate: 3.25 });
check(
  'IRR: коттедж (16130903) — тип «Коттедж», 580 м², 13 соток',
  irrKindOf(irrCottageItem) === 'cottage' && irrKindAllowed(irrCottageItem) === true &&
    irrCottageNorm.house_type_code === '5' && irrCottageNorm.house_type === 'Коттедж' &&
    irrCottageNorm.size_m2 === 580 && irrCottageNorm.plot_sotki === 13 && irrCottageNorm.rooms === '10' &&
    irrCottageNorm.price_native === 592196 && Math.abs(irrCottageNorm.price_usd - 182214.15) < 0.02,
  JSON.stringify(irrCottageNorm && { ht: irrCottageNorm.house_type_code, size: irrCottageNorm.size_m2, usd: irrCottageNorm.price_usd }),
);
const irrLandInCity = irrItem(irrHousePage, 13375815);
check(
  'IRR: участок (13375815) на странице домов — kind=land, в профиле домов отфильтровывается',
  irrKindOf(irrLandInCity) === 'land' && irrKindAllowed(irrLandInCity) === false &&
    irrHousePage.items.filter((it) => irrKindOf(it) === 'land').every((it) => irrKindAllowed(it) === false) &&
    irrHousePage.items.filter(irrKindAllowed).length === 5 &&
    mapIrrGeo(irrLandInCity, { region: 4 }).area_code === mogCity.id,
  JSON.stringify({ kind: irrKindOf(irrLandInCity), allowed: irrKindAllowed(irrLandInCity), allowedCount: irrHousePage.items.filter(irrKindAllowed).length }),
);
check(
  'IRR: страница участков Могилёва — 1 объявление (13375815), 10.1 сотки, без totalReported и пагинации',
  irrPlotPage.items.length === 1 && irrPlotPage.cardsCount === 1 && irrPlotPage.items[0].id === 13375815 &&
    irrKindOf(irrPlotPage.items[0]) === 'land' && irrKindAllowed(irrPlotPage.items[0]) === false &&
    irrPlotPage.totalReported === null && irrPlotPage.hasNext === false &&
    normalizeIrr(irrPlotPage.items[0], mapIrrGeo(irrPlotPage.items[0], { region: 4 }), { rate: 3.25 }).plot_sotki === 10.1,
  JSON.stringify({ n: irrPlotPage.items.length, total: irrPlotPage.totalReported, next: irrPlotPage.hasNext }),
);
const irrOblKinds = {};
for (const it of irrOblPage.items) {
  const k = irrKindOf(it);
  irrOblKinds[k] = (irrOblKinds[k] || 0) + 1;
}
check(
  'IRR: страница области — 14 объявлений (11 домов, коттедж, дача, участок), полная выдача',
  irrOblPage.items.length === 14 && irrOblPage.cardsCount === 14 && irrOblPage.rawCount === 14 &&
    irrOblPage.totalReported === 14 && irrOblPage.hasNext === false &&
    irrOblKinds.house === 11 && irrOblKinds.cottage === 1 && irrOblKinds.dacha === 1 && irrOblKinds.land === 1 &&
    irrOblPage.items.filter(irrKindAllowed).length === 13,
  JSON.stringify({ n: irrOblPage.items.length, kinds: irrOblKinds, allowed: irrOblPage.items.filter(irrKindAllowed).length }),
);
const irrOblFirst = irrItem(irrOblPage, 16135574);
const irrOblFirstGeo = mapIrrGeo(irrOblFirst, { region: 4 });
const irrOblFirstNorm = normalizeIrr(irrOblFirst, irrOblFirstGeo, { rate: 3.25 });
check(
  'IRR: дом в Зборске (16135574) — Осиповичский район (4/14), 675 000 Br, 191.3 м², 25 соток',
  irrOblFirstGeo.region_code === 4 && irrOblFirstGeo.area_code === 14 &&
    irrOblFirstNorm.price_native === 675000 && Math.abs(irrOblFirstNorm.price_usd - 207692.31) < 0.02 &&
    irrOblFirstNorm.size_m2 === 191.3 && irrOblFirstNorm.plot_sotki === 25 &&
    /Зборск/.test(irrOblFirstNorm.subject) && irrOblFirstNorm.url === 'https://irr.by/ads/advert16135574',
  JSON.stringify({ geo: irrOblFirstGeo, usd: irrOblFirstNorm.price_usd, subject: irrOblFirstNorm.subject }),
);
const irrOblDacha = irrItem(irrOblPage, 16074190);
const irrOblDachaNorm = normalizeIrr(irrOblDacha, mapIrrGeo(irrOblDacha, { region: 4 }), { rate: 3.25 });
const irrOblChausy = irrItem(irrOblPage, 16102000);
const irrOblKrugloe = irrItem(irrOblPage, 16101164);
check(
  'IRR: дача (16074190) → тип «Дача», 46.2 м², 6 соток; Чаусы → 4/87, Круглое → 4/140',
  irrKindOf(irrOblDacha) === 'dacha' && irrOblDachaNorm.house_type_code === '10' && irrOblDachaNorm.house_type === 'Дача' &&
    irrOblDachaNorm.size_m2 === 46.2 && irrOblDachaNorm.plot_sotki === 6 && irrOblDachaNorm.price_native === 31887 &&
    mapIrrGeo(irrOblDacha, { region: 4 }).area_code === 34 &&
    mapIrrGeo(irrOblChausy, { region: 4 }).area_code === 87 && mapIrrGeo(irrOblChausy, { region: 4 }).region_code === 4 &&
    mapIrrGeo(irrOblKrugloe, { region: 4 }).area_code === 140 &&
    irrOblPage.items.every((it) => mapIrrGeo(it, { region: 4 }).region_code === 4),
  JSON.stringify({
    dacha: { kind: irrKindOf(irrOblDacha), geo: mapIrrGeo(irrOblDacha, { region: 4 }), ht: irrOblDachaNorm.house_type_code },
    chausy: mapIrrGeo(irrOblChausy, { region: 4 }),
    krugloe: mapIrrGeo(irrOblKrugloe, { region: 4 }),
  }),
);
const irrGeoLinks = parseIrrGeoLinks(irrOblHtml, 'mogilevskaya-obl');
check(
  'IRR: гео-ссылки страницы области — Могилёв, Могилевский р-н, Чаусы, Зборск, Круглое (без области)',
  irrGeoLinks.size === 15 && irrGeoLinks.get('могилев')?.slug === 'mogilev-place' &&
    irrGeoLinks.get('могилевский')?.slug === 'mogilevskiy-r-n' && irrGeoLinks.get('чаусы')?.slug === 'chausy-place' &&
    irrGeoLinks.get('чаусский')?.slug === 'chausskiy-r-n' && irrGeoLinks.get('зборск')?.slug === 'zborsk-place' &&
    irrGeoLinks.get('круглое')?.slug === 'krugloe-place' && ![...irrGeoLinks.values()].some((v) => /обл\.?$/i.test(v.label)),
  JSON.stringify({ size: irrGeoLinks.size, some: ['могилев', 'могилевский', 'чаусы', 'зборск', 'круглое'].map((k) => [k, irrGeoLinks.get(k)?.slug]) }),
);
const irrGeoLinksCity = parseIrrGeoLinks(irrHouseHtml, 'mogilevskaya-obl');
check(
  'IRR: гео-ссылки страницы города домов — Могилёв и Могилевский р-н',
  irrGeoLinksCity.get('могилев')?.slug === 'mogilev-place' && irrGeoLinksCity.get('могилевский')?.slug === 'mogilevskiy-r-n',
  JSON.stringify([...irrGeoLinksCity.entries()]),
);
check(
  'IRR: страница без города (вся Беларусь, участки) — 30 объявлений, есть следующая страница → выдача неполная',
  irrAllPlotPage.items.length === 30 && irrAllPlotPage.cardsCount === 30 && irrAllPlotPage.rawCount === 30 &&
    irrAllPlotPage.totalReported === null && irrAllPlotPage.hasNext === true &&
    (irrAllPlotPage.hasNext || (irrAllPlotPage.totalReported != null && irrAllPlotPage.rawCount < irrAllPlotPage.totalReported)) === true &&
    irrAllPlotPage.items.every((it) => irrKindOf(it) === 'land' && irrKindAllowed(it) === false),
  JSON.stringify({ n: irrAllPlotPage.items.length, total: irrAllPlotPage.totalReported, next: irrAllPlotPage.hasNext }),
);
const irrAllFirst = irrAllPlotPage.items[0];
const irrAllFirstGeo = mapIrrGeo(irrAllFirst, { region: 4 });
check(
  'IRR: первый участок общей выдачи (16106289) — Брестская обл. 1/31, 55 000 Br, 12.64 сотки',
  irrAllFirst.id === 16106289 && irrAllFirstGeo.region_code === 1 && irrAllFirstGeo.area_code === 31 &&
    normalizeIrr(irrAllFirst, irrAllFirstGeo, { rate: 3.25 }).plot_sotki === 12.64 &&
    normalizeIrr(irrAllFirst, irrAllFirstGeo, { rate: 3.25 }).price_native === 55000,
  JSON.stringify({ geo: irrAllFirstGeo }),
);
check(
  'IRR: пути выдачи и коды областей',
  analyzeIrrPath('/realestate/sale-houses/mogilevskaya-obl/mogilev-place')?.subcat === null &&
    analyzeIrrPath('/realestate/sale-houses/mogilevskaya-obl/mogilev-place')?.depth === 1 &&
    analyzeIrrPath('/realestate/sale-houses/uchastok/mogilevskaya-obl/mogilevskiy-r-n/foo')?.subcat === 'uchastok' &&
    analyzeIrrPath('/realestate/sale-houses/uchastok/mogilevskaya-obl/mogilevskiy-r-n/foo')?.depth === 2 &&
    analyzeIrrPath('/realestate/sale-houses/uchastok/mogilevskaya-obl/mogilevskiy-r-n/foo')?.extra.join(',') === 'foo' &&
    regionCodeFromIrrSlug(IRR_REGION_SLUG[4]) === 4 && regionCodeFromIrrSlug('minskaya-obl') === 5 && regionCodeFromIrrSlug('brestskaya-obl') === 1 &&
    analyzeIrrPath('/realestate/sale-houses/minskaya-obl/minsk-place')?.regionSlug === 'minskaya-obl',
  JSON.stringify(analyzeIrrPath('/realestate/sale-houses/uchastok/mogilevskaya-obl/mogilevskiy-r-n/foo')),
);
const irrTasksObl = await buildIrrTasks({ regions: [4], areas: [] });
const irrTasksMinsk = await buildIrrTasks({ regions: [7], areas: [] });
const irrTasksCity = await buildIrrTasks({ regions: [4], areas: [mogCity.id] });
check(
  'IRR: задачи без сети — область, Минск; при недоступной странице области — фолбэк на область с предупреждением',
  irrTasksObl.length === 1 && irrTasksObl[0].key === 'irr:/realestate/sale-houses/mogilevskaya-obl' &&
    irrTasksObl[0].coverage.length === 1 && irrTasksObl[0].coverage[0].region === 4 && irrTasksObl[0].coverage[0].area === null &&
    irrTasksMinsk.length === 1 && irrTasksMinsk[0].key === 'irr:/realestate/sale-houses/minskaya-obl/minsk-place' &&
    irrTasksMinsk[0].coverage[0].region === 7 && irrTasksMinsk[0].coverage[0].area === null &&
    irrTasksCity.length === 1 && irrTasksCity[0].key === 'irr:/realestate/sale-houses/mogilevskaya-obl' &&
    irrTasksCity[0].coverage[0].region === 4 && irrTasksCity[0].coverage[0].area === null &&
    Array.isArray(irrTasksCity.warnings) && irrTasksCity.warnings.length === 1 && /не удалось получить ссылки/.test(irrTasksCity.warnings[0]),
  JSON.stringify({
    obl: irrTasksObl.map((t) => [t.key, t.coverage]),
    minsk: irrTasksMinsk.map((t) => [t.key, t.coverage]),
    city: irrTasksCity.map((t) => [t.key, t.coverage]),
    warnings: irrTasksCity.warnings,
  }),
);

// ---------------------------------------------------------------------------
// Domovita.by
// ---------------------------------------------------------------------------
console.log('\n3. Domovita.by — SSR домов, HTML дач/участков, sitemap, гео, задачи');
const dvNextHtml = (file) =>
  `<html><script id="__NEXT_DATA__" type="application/json">${fs.readFileSync(fixture('domovita', file), 'utf8')}</script></html>`;
const dvHousePage = parseDomovitaNextData(dvNextHtml('dv-mog-house.next.json'));
const dvOblPage = parseDomovitaNextData(dvNextHtml('dv-mog-obl-house.next.json'));
const dvHouseP2 = parseDomovitaNextData(dvNextHtml('dv-mog-house-p2.next.json'));

check(
  'Domovita: __NEXT_DATA__ домов Могилёва — 18 карточек, totalCount 22, валюта BYN, город mogilev',
  !!dvHousePage && dvHousePage.items.length === 18 && dvHousePage.totalCount === 22 && dvHousePage.currency === 'BYN' &&
    dvHousePage.city?.slug === 'mogilev' && parseDomovitaNextData('<html></html>') === null,
  JSON.stringify(dvHousePage && { n: dvHousePage.items.length, total: dvHousePage.totalCount, city: dvHousePage.city }),
);
const dvHouseGeos = dvHousePage.items.map((it) => mapDomovitaHouseGeo(it, { fallbackRegion: 4 }));
check(
  'Domovita: все 18 домов Могилёва с area_code=13 (город Могилев)',
  dvHouseGeos.every((g) => g.region_code === 4 && g.area_code === mogCity.id),
  JSON.stringify(dvHouseGeos.filter((g) => g.area_code !== mogCity.id)),
);
const dvHalfRaw = dvHousePage.items.find((it) => Number(it.id) === 664962);
const dvHalfGeo = mapDomovitaHouseGeo(dvHalfRaw, { fallbackRegion: 4 });
const dvHalf = normalizeDomovitaHouse(dvHalfRaw, dvHalfGeo, { rate: 3.25 });
check(
  'Domovita: полдома (664962) — тип «Часть дома» (15), USD 32001.06 / BYN 96224, 62.1 м², 13.82 сотки, 4 комнаты',
  dvHalf.source === 'domovita' && dvHalf.ad_id === domovitaAdId(664962) && dvHalf.source_id === 664962 &&
    dvHalf.category === 'houses' && dvHalf.house_type_code === '15' && dvHalf.house_type === 'Часть дома' &&
    dvHalf.currency === 'USD' && dvHalf.price_native === 32001.06 && dvHalf.price_usd === 32001.06 && dvHalf.price_byn === 96224 &&
    dvHalf.size_m2 === 62.1 && dvHalf.plot_sotki === 13.82 && dvHalf.rooms === '4' && dvHalf.year_built === null &&
    dvHalf.region_code === 4 && dvHalf.area_code === mogCity.id && dvHalf.district === 'Могилев' &&
    dvHalf.list_time === '2026-12-25T00:20:02.000Z' &&
    dvHalf.url === 'https://domovita.by/mogilev/cottages/sale/pr-t-puskinskij-1-35' && /^Полдома/.test(dvHalf.subject),
  JSON.stringify({
    ad: dvHalf.ad_id, ht: dvHalf.house_type_code, cur: dvHalf.currency, pn: dvHalf.price_native, pb: dvHalf.price_byn,
    size: dvHalf.size_m2, plot: dvHalf.plot_sotki, list: dvHalf.list_time, geo: dvHalfGeo,
  }),
);
const dvHouse2Raw = dvHousePage.items.find((it) => Number(it.id) === 664867);
const dvHouse2 = normalizeDomovitaHouse(dvHouse2Raw, mapDomovitaHouseGeo(dvHouse2Raw, { fallbackRegion: 4 }), { rate: 3.25 });
check(
  'Domovita: обычный дом (664867) — тип «Дом» (1), 2005 год, 150.8 м², USD 111287.7 / BYN 334631',
  dvHouse2.house_type_code === '1' && dvHouse2.house_type === 'Дом' && dvHouse2.year_built === 2005 &&
    dvHouse2.size_m2 === 150.8 && dvHouse2.plot_sotki === 6.6 && dvHouse2.currency === 'USD' &&
    dvHouse2.price_native === 111287.7 && dvHouse2.price_byn === 334631 &&
    dvHouse2.url === 'https://domovita.by/mogilev/cottages/sale/per-lizy-cajkinoj-2-4',
  JSON.stringify({ ht: dvHouse2.house_type_code, year: dvHouse2.year_built, size: dvHouse2.size_m2, usd: dvHouse2.price_native }),
);

check(
  'Domovita: страница области — 18 карточек из 93, все регион 4, города/районы области (14, 79, 154, 12, …)',
  !!dvOblPage && dvOblPage.items.length === 18 && dvOblPage.totalCount === 93 && dvOblPage.city?.slug === 'mogilevskaya-oblast' &&
    dvOblPage.items.every((it) => mapDomovitaHouseGeo(it, { fallbackRegion: 4 }).region_code === 4),
  JSON.stringify(dvOblPage && { n: dvOblPage.items.length, total: dvOblPage.totalCount, city: dvOblPage.city }),
);
const dvOblGeoCounts = {};
for (const it of dvOblPage.items) {
  const g = mapDomovitaHouseGeo(it, { fallbackRegion: 4 });
  const k = `${g.region_code}/${g.area_code}`;
  dvOblGeoCounts[k] = (dvOblGeoCounts[k] || 0) + 1;
}
const dvOblFirstRaw = dvOblPage.items[0];
const dvOblFirstNorm = normalizeDomovitaHouse(dvOblFirstRaw, mapDomovitaHouseGeo(dvOblFirstRaw, { fallbackRegion: 4 }), { rate: 3.25 });
check(
  'Domovita: гео домов области — 4/14, 4/154, 4/79, 4/12 и др.; первый (662944, Вязье) → 4/14, 305.5 м², 24.8 сотки, 2020 год',
  sortKeys(Object.entries(dvOblGeoCounts).map(([k, v]) => `${k}:${v}`)) === '4/12:4,4/137:1,4/14:2,4/154:4,4/42:1,4/79:2,4/81:2,4/85:1,4/89:1' &&
    dvOblFirstNorm.source_id === 662944 && dvOblFirstNorm.area_code === 14 && dvOblFirstNorm.price_native === 125357.34 &&
    dvOblFirstNorm.price_byn === 376937 && dvOblFirstNorm.size_m2 === 305.5 && dvOblFirstNorm.plot_sotki === 24.8 &&
    dvOblFirstNorm.year_built === 2020 && dvOblFirstNorm.list_time === '2026-10-06T08:59:22.000Z' &&
    /Вязье/.test(dvOblFirstNorm.subject),
  JSON.stringify({ counts: dvOblGeoCounts, ad: dvOblFirstNorm.ad_id, geo: mapDomovitaHouseGeo(dvOblFirstRaw, { fallbackRegion: 4 }) }),
);
const dvP1Ids = dvHousePage.items.map((it) => Number(it.id));
const dvP2Ids = dvHouseP2.items.map((it) => Number(it.id));
const dvAllIds = new Set([...dvP1Ids, ...dvP2Ids]);
check(
  'Domovita: пагинация домов — страница 1 (18) + страница 2 (4) = 22 без пересечений, totalCount 22 → выдача полная',
  !!dvHouseP2 && dvHouseP2.items.length === 4 && dvHouseP2.totalCount === 22 && dvHouseP2.city?.slug === 'mogilev' &&
    dvP1Ids.every((id) => !dvP2Ids.includes(id)) && dvAllIds.size === 22 &&
    mapDomovitaHouseGeo(dvHouseP2.items[0], { fallbackRegion: 4 }).area_code === mogCity.id,
  JSON.stringify({ p1: dvP1Ids.length, p2: dvP2Ids.length, union: dvAllIds.size, total: dvHouseP2?.totalCount }),
);

// HTML-карточки: дачи и участки
const dvDachaParsed = parseDomovitaHtmlPage(dvDachaHtml);
const dvDachaCard = dvDachaParsed.cards[0];
const dvDachaGeo = mapDomovitaHtmlGeo(dvDachaCard, { fallbackRegion: 4 });
const dvDachaNorm = normalizeDomovitaHtml({ ...dvDachaCard, category: 'dacha' }, dvDachaGeo, { rate: 3.25 });
const dvDachaParams = JSON.parse(dvDachaNorm.params_json);
check(
  'Domovita: HTML дачи Могилёва — 1 карточка (186445), гео 4/13, тип «Дача», BYN 36083 → USD 11102.46, 64 м², 1996 год',
  dvDachaParsed.cards.length === 1 && dvDachaParsed.hasNext === false && dvDachaParsed.nextHref === null &&
    dvDachaCard.id === 186445 && dvDachaGeo.region_code === 4 && dvDachaGeo.area_code === mogCity.id &&
    dvDachaNorm.source === 'domovita' && dvDachaNorm.ad_id === domovitaAdId(186445) && dvDachaNorm.category === 'dacha' &&
    dvDachaNorm.house_type_code === '10' && dvDachaNorm.house_type === 'Дача' &&
    dvDachaNorm.currency === 'BYN' && dvDachaNorm.price_native === 36083 && dvDachaNorm.price_byn === 36083 &&
    Math.abs(dvDachaNorm.price_usd - 11102.46) < 0.02 && dvDachaNorm.size_m2 === 64 && dvDachaNorm.year_built === 1996 &&
    dvDachaNorm.district === 'Могилев' && dvDachaNorm.url === 'https://domovita.by/mogilev/dacha/sale/ul-vesennaa-3-2' &&
    /^3-этажная дача/.test(dvDachaNorm.subject) &&
    dvDachaParams.some((p) => p.p === 'domovita_type' && p.v === 'Дача') &&
    dvDachaParams.some((p) => p.p === 'domovita_year' && p.v === 1996),
  JSON.stringify({ n: dvDachaParsed.cards.length, geo: dvDachaGeo, ht: dvDachaNorm.house_type_code, usd: dvDachaNorm.price_usd, params: dvDachaParams }),
);

// «0 объявлений Domovita по Могилёву» в профиле land: страница города редиректит на район,
// все карточки — «Могилевский р-н» (area 154), ни одна не мапится на город Могилев (13).
const dvPlotParsed = parseDomovitaHtmlPage(dvPlotHtml);
const dvOblPlotParsed = parseDomovitaHtmlPage(dvOblPlotHtml);
const dvRayonPlotParsed = parseDomovitaHtmlPage(dvRayonPlotHtml);
const dvPlotWithGeo = (parsed) => parsed.cards.map((c) => ({ card: c, geo: mapDomovitaHtmlGeo(c, { fallbackRegion: 4 }) }));
const dvPlotGeo = dvPlotWithGeo(dvPlotParsed);
const dvOblPlotGeo = dvPlotWithGeo(dvOblPlotParsed);
const dvRayonPlotGeo = dvPlotWithGeo(dvRayonPlotParsed);
const countGeo = (list, areaCode) => list.filter((x) => x.geo.region_code === 4 && x.geo.area_code === areaCode).length;
check(
  'Domovita: страница участков (редирект на район) — 20 карточек, все 4/154, есть ?page=2, ни одной 4/13',
  dvPlotParsed.cards.length === 20 && dvPlotParsed.hasNext === true &&
    dvPlotParsed.nextHref === 'https://domovita.by/mogilevskiyi-rayion/area/sale?page=2' &&
    dvPlotGeo.every((x) => x.geo.region_code === 4 && x.geo.area_code === mogDistrict.id) &&
    countGeo(dvPlotGeo, mogCity.id) === 0,
  JSON.stringify({ n: dvPlotParsed.cards.length, next: dvPlotParsed.nextHref, geo154: countGeo(dvPlotGeo, 154), geo13: countGeo(dvPlotGeo, 13) }),
);
const dvPlotFirst = dvPlotParsed.cards[0];
const dvPlotFirstGeo = mapDomovitaHtmlGeo(dvPlotFirst, { fallbackRegion: 4 });
const dvPlotFirstNorm = normalizeDomovitaHtml({ ...dvPlotFirst, category: 'area' }, dvPlotFirstGeo, { rate: 3.25 });
check(
  'Domovita: первый участок (572202) — «Могилевский р-н» → 4/154 (не 13), 8.6 сотки, BYN 13500 → USD 4153.85',
  dvPlotFirst.id === 572202 && dvPlotFirstGeo.region_code === 4 && dvPlotFirstGeo.area_code === mogDistrict.id &&
    mapDomovitaHtmlGeo(dvPlotFirst, { fallbackRegion: 4 }).area_code !== mogCity.id &&
    dvPlotFirstNorm.ad_id === domovitaAdId(572202) && dvPlotFirstNorm.plot_sotki === 8.6 &&
    dvPlotFirstNorm.currency === 'BYN' && dvPlotFirstNorm.price_native === 13500 &&
    Math.abs(dvPlotFirstNorm.price_usd - 4153.85) < 0.02 &&
    dvPlotFirstNorm.url === 'https://domovita.by/st-himik-st/area/sale/mogilevskij-r-n-86-sotok' &&
    /^Участок, 8\.6-соток, Могилевский р-н/.test(dvPlotFirstNorm.subject),
  JSON.stringify({ id: dvPlotFirst.id, geo: dvPlotFirstGeo, plot: dvPlotFirstNorm.plot_sotki, usd: dvPlotFirstNorm.price_usd }),
);
check(
  'Domovita: страница области по участкам — 20 карточек, 4/154:10, 4/14:5, 4/12:3, 4/137:1, 4/89:1; 4/13 — 0',
  dvOblPlotParsed.cards.length === 20 && dvOblPlotParsed.hasNext === true &&
    dvOblPlotParsed.nextHref === 'https://domovita.by/mogilevskaya-oblast/area/sale?page=2' &&
    countGeo(dvOblPlotGeo, 154) === 10 && countGeo(dvOblPlotGeo, 14) === 5 && countGeo(dvOblPlotGeo, 12) === 3 &&
    countGeo(dvOblPlotGeo, 137) === 1 && countGeo(dvOblPlotGeo, 89) === 1 && countGeo(dvOblPlotGeo, mogCity.id) === 0 &&
    dvOblPlotGeo.every((x) => x.geo.region_code === 4),
  JSON.stringify({
    n: dvOblPlotParsed.cards.length, next: dvOblPlotParsed.nextHref,
    geos: [...new Set(dvOblPlotGeo.map((x) => `${x.geo.region_code}/${x.geo.area_code}:${countGeo(dvOblPlotGeo, x.geo.area_code)}`))],
  }),
);
check(
  'Domovita: районная страница участков — 20 карточек, все «Могилевский р-н» (4/154), 4/13 — 0',
  dvRayonPlotParsed.cards.length === 20 && dvRayonPlotParsed.hasNext === true &&
    dvRayonPlotGeo.every((x) => x.geo.region_code === 4 && x.geo.area_code === mogDistrict.id) &&
    countGeo(dvRayonPlotGeo, mogCity.id) === 0 &&
    dvRayonPlotParsed.cards.every((c) => /Могилевский р-н/.test(c.title)),
  JSON.stringify({ n: dvRayonPlotParsed.cards.length, geo154: countGeo(dvRayonPlotGeo, 154), geo13: countGeo(dvRayonPlotGeo, 13) }),
);
check(
  'гео: «Могилев» (город) → 13, «Могилевский р-н» → 154, при этом «Могилевский р-н» не считается городом',
  cityAreaCode(4, 'Могилев') === mogCity.id && districtAreaCode(4, 'Могилевский р-н') === mogDistrict.id &&
    districtAreaCode(4, 'Могилевский район') === mogDistrict.id && cityAreaCode(4, 'Могилевский р-н') === null,
  JSON.stringify({ city: cityAreaCode(4, 'Могилев'), district: districtAreaCode(4, 'Могилевский р-н'), cityAsDistrict: cityAreaCode(4, 'Могилевский р-н') }),
);

// Sitemap и задачи
const areaSlugsWithMogilev = [...dvSitemap.area].filter((s) => s.includes('mogilev')).sort();
check(
  'Domovita: sitemap — 1740 домов, 824 дачи, 482 участка, 2995 слагов; у Могилёва нет страницы участков',
  dvSitemap.houses.size === 1740 && dvSitemap.dacha.size === 824 && dvSitemap.area.size === 482 && dvSitemap.all.size === 2995 &&
    dvSitemap.houses.has('mogilev') && dvSitemap.dacha.has('mogilev') && !dvSitemap.area.has('mogilev') &&
    dvSitemap.area.has('mogilevskaya-oblast') && dvSitemap.area.has('mogilevskiyi-rayion') &&
    areaSlugsWithMogilev.join(',') === 'mogilevskaya-oblast,mogilevskiyi-rayion',
  JSON.stringify({ houses: dvSitemap.houses.size, dacha: dvSitemap.dacha.size, area: dvSitemap.area.size, all: dvSitemap.all.size, areaSlugsWithMogilev }),
);
check(
  'Domovita: resolveDomovitaAreaSlug — Могилёв (дома/дачи → mogilev, участки → null), Могилевский р-н → mogilevskiyi-rayion, Чаусы → null',
  resolveDomovitaAreaSlug(dvSitemap.houses, mogCity) === 'mogilev' && resolveDomovitaAreaSlug(dvSitemap.dacha, mogCity) === 'mogilev' &&
    resolveDomovitaAreaSlug(dvSitemap.area, mogCity) === null &&
    resolveDomovitaAreaSlug(dvSitemap.houses, mogDistrict) === 'mogilevskiyi-rayion' &&
    resolveDomovitaAreaSlug(dvSitemap.dacha, mogDistrict) === 'mogilevskiyi-rayion' &&
    resolveDomovitaAreaSlug(dvSitemap.area, mogDistrict) === 'mogilevskiyi-rayion' &&
    !!chausy && resolveDomovitaAreaSlug(dvSitemap.houses, chausy) === null && resolveDomovitaAreaSlug(dvSitemap.area, chausy) === null,
  JSON.stringify({
    city: [resolveDomovitaAreaSlug(dvSitemap.houses, mogCity), resolveDomovitaAreaSlug(dvSitemap.dacha, mogCity), resolveDomovitaAreaSlug(dvSitemap.area, mogCity)],
    district: [resolveDomovitaAreaSlug(dvSitemap.houses, mogDistrict), resolveDomovitaAreaSlug(dvSitemap.area, mogDistrict)],
  }),
);

setDomovitaSitemapForTests(dvSitemap);
const dvTasksCity = await buildDomovitaTasks({ regions: [4], areas: [mogCity.id] });
const dvTasksDistrict = await buildDomovitaTasks({ regions: [4], areas: [mogDistrict.id] });
const dvTasksOblast = await buildDomovitaTasks({ regions: [4], areas: [] });
const dvTasksMinsk = await buildDomovitaTasks({ regions: [7], areas: [] });
const dvTasksChausy = await buildDomovitaTasks({ regions: [4], areas: [chausy.id] });
check(
  'Domovita (дома): Могилёв — tasks houses:mogilev + dacha:mogilev с покрытием города 13, без участков',
  dvTasksCity.length === 2 &&
    sortKeys(dvTasksCity.map((t) => t.key)) === 'domovita:dacha:mogilev,domovita:houses:mogilev' &&
    dvTasksCity.every((t) => t.region === 4 && t.coverage.length === 1 && t.coverage[0].region === 4 &&
      t.coverage[0].area === mogCity.id && t.coverage[0].category === t.category) &&
    dvTasksCity.every((t) => t.path === `/${t.slug}/${t.category}/sale`) && !dvTasksCity.warnings,
  JSON.stringify(dvTasksCity.map((t) => ({ key: t.key, cov: t.coverage }))),
);
check(
  'Domovita (дома): Могилевский р-н — задачи houses/dacha:mogilevskiyi-rayion с покрытием района 154',
  dvTasksDistrict.length === 2 &&
    sortKeys(dvTasksDistrict.map((t) => t.key)) === 'domovita:dacha:mogilevskiyi-rayion,domovita:houses:mogilevskiyi-rayion' &&
    dvTasksDistrict.every((t) => t.coverage[0].area === mogDistrict.id && t.coverage[0].category === t.category),
  JSON.stringify(dvTasksDistrict.map((t) => ({ key: t.key, cov: t.coverage }))),
);
check(
  'Domovita (дома): вся область, Минск; Чаусы без страниц → фолбэк на страницы области (покрытие area=null)',
  dvTasksOblast.length === 2 && dvTasksOblast.every((t) => t.slug === 'mogilevskaya-oblast' && t.coverage[0].area === null && t.coverage[0].region === 4) &&
    sortKeys(dvTasksOblast.map((t) => t.key)) === 'domovita:dacha:mogilevskaya-oblast,domovita:houses:mogilevskaya-oblast' &&
    dvTasksMinsk.length === 2 && dvTasksMinsk.every((t) => t.slug === 'minsk' && t.coverage[0].region === 7 && t.coverage[0].area === null) &&
    dvTasksChausy.length === 2 && dvTasksChausy.every((t) => t.slug === 'mogilevskaya-oblast' && t.coverage[0].area === null) &&
    sortKeys(dvTasksChausy.map((t) => t.key)) === 'domovita:dacha:mogilevskaya-oblast,domovita:houses:mogilevskaya-oblast',
  JSON.stringify({
    oblast: dvTasksOblast.map((t) => [t.key, t.coverage]), minsk: dvTasksMinsk.map((t) => [t.key, t.coverage]),
    chausy: dvTasksChausy.map((t) => [t.key, t.coverage]),
  }),
);
// Нет страниц ни для одного выбранного города/области — задачи не создаются, но есть предупреждения
setDomovitaSitemapForTests({ houses: new Set(['other-city']), dacha: new Set(['other-city']), area: new Set(['other-city']) });
const dvTasksNoPages = await buildDomovitaTasks({ regions: [4], areas: [mogCity.id] });
resetDomovitaSitemapCache();
check(
  'Domovita (дома): если страниц нет — задач нет, предупреждения по домам и дачам сохраняются',
  Array.isArray(dvTasksNoPages) && dvTasksNoPages.length === 0 && Array.isArray(dvTasksNoPages.warnings) && dvTasksNoPages.warnings.length === 2,
  JSON.stringify(dvTasksNoPages.warnings),
);

} // !isLand

// ---------------------------------------------------------------------------
// Профиль land — дочерним процессом с KUFAR_PROFILE=land (свои PROFILE/модули)
// ---------------------------------------------------------------------------
if (!isLand) {
  console.log('\n4. Профиль «Участки» (land) — отдельный процесс с KUFAR_PROFILE=land');
  const child = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', fileURLToPath(import.meta.url)], {
    stdio: 'inherit',
    env: { ...process.env, KUFAR_PROFILE: 'land' },
  });
  if (child.error) {
    failed++;
    console.error(`  ✗ не удалось запустить land-прогон: ${child.error.message}`);
  } else if (child.status !== 0) {
    failed++;
    console.error(`  ✗ land-прогон завершился с кодом ${child.status}`);
  }
} else {
  console.log(`\n1. Профиль «Участки» (land): ${PROFILE.key}, участки: ${PROFILE.itemTitle}`);
  check(
    'land: профиль участков — без типов домов, тип по умолчанию «Участок» (30)',
    PROFILE.key === 'land' && PROFILE.hasHouseTypes === false && PROFILE.defaultHouseType === 'Участок' &&
      PROFILE.defaultHouseTypeCode === '30' && PROFILE.kufarCategory === '1080',
    JSON.stringify({ key: PROFILE.key, hasHouseTypes: PROFILE.hasHouseTypes, ht: PROFILE.defaultHouseTypeCode }),
  );

  // IRR.BY в профиле участков: берутся только участки
  const irrLandFromHousePage = parseIrrPage(irrHouseHtml);
  const irrLandAllowedHousePage = irrLandFromHousePage.items.filter(irrKindAllowed);
  const irrLandPlotItem = irrLandFromHousePage.items.find((it) => it.id === 13375815);
  const irrLandPlotGeo = mapIrrGeo(irrLandPlotItem, { region: 4 });
  const irrLandPlotNorm = normalizeIrr(irrLandPlotItem, irrLandPlotGeo, { rate: 3.25 });
  check(
    'land/IRR: на странице домов разрешён только участок (13375815), дома/коттеджи отфильтрованы',
    irrLandFromHousePage.items.length === 6 && irrLandAllowedHousePage.length === 1 && irrLandAllowedHousePage[0].id === 13375815 &&
      irrLandFromHousePage.items.filter((it) => irrKindOf(it) !== 'land').every((it) => irrKindAllowed(it) === false),
    JSON.stringify({ allowed: irrLandAllowedHousePage.map((it) => it.id) }),
  );
  check(
    'land/IRR: участок (13375815) — категория land, тип «Участок» (30), 50 000 Br → 15 384.62 $, 10.1 сотки, гео 4/13',
    irrLandPlotNorm.source === 'irr' && irrLandPlotNorm.ad_id === irrAdId(13375815) && irrLandPlotNorm.category === 'land' &&
      irrLandPlotNorm.house_type_code === '30' && irrLandPlotNorm.house_type === 'Участок' &&
      irrLandPlotNorm.currency === 'BYN' && irrLandPlotNorm.price_native === 50000 && irrLandPlotNorm.price_byn === 50000 &&
      Math.abs(irrLandPlotNorm.price_usd - 15384.62) < 0.02 && irrLandPlotNorm.size_m2 === null && irrLandPlotNorm.plot_sotki === 10.1 &&
      irrLandPlotNorm.rooms === '' && irrLandPlotGeo.region_code === 4 && irrLandPlotGeo.area_code === mogCity.id &&
      irrLandPlotNorm.url === 'https://irr.by/ads/advert13375815',
    JSON.stringify({ ad: irrLandPlotNorm.ad_id, cat: irrLandPlotNorm.category, ht: irrLandPlotNorm.house_type_code, plot: irrLandPlotNorm.plot_sotki, size: irrLandPlotNorm.size_m2 }),
  );
  const irrLandPlotPage = parseIrrPage(irrPlotHtml);
  const irrLandGeoLinks = parseIrrGeoLinks(irrPlotHtml, 'mogilevskaya-obl');
  check(
    'land/IRR: страница участков — 1 объявление, гео-ссылки участков: Могилёв и Могилевский р-н',
    irrLandPlotPage.items.length === 1 && irrKindAllowed(irrLandPlotPage.items[0]) === true &&
      irrLandGeoLinks.get('могилев')?.slug === 'mogilev-place' && irrLandGeoLinks.get('могилевский')?.slug === 'mogilevskiy-r-n',
    JSON.stringify([...irrLandGeoLinks.entries()].map(([k, v]) => `${k}=${v.slug}`)),
  );
  const irrLandOblPage = parseIrrPage(irrOblHtml);
  const irrLandOblAllowed = irrLandOblPage.items.filter(irrKindAllowed);
  check(
    'land/IRR: страница области из 14 объявлений — разрешён только участок (13375815)',
    irrLandOblPage.items.length === 14 && irrLandOblAllowed.length === 1 && irrLandOblAllowed[0].id === 13375815,
    JSON.stringify({ allowed: irrLandOblAllowed.map((it) => it.id) }),
  );
  const irrLandAllPage = parseIrrPage(irrAllPlotHtml);
  const irrLandAllFirst = irrLandAllPage.items[0];
  const irrLandAllFirstGeo = mapIrrGeo(irrLandAllFirst, { region: 4 });
  const irrLandAllFirstNorm = normalizeIrr(irrLandAllFirst, irrLandAllFirstGeo, { rate: 3.25 });
  check(
    'land/IRR: общая выдача участков — все 30 разрешены, hasNext → неполная; первый (16106289) — land 1/31, 12.64 сотки, без м²',
    irrLandAllPage.items.length === 30 && irrLandAllPage.hasNext === true &&
      irrLandAllPage.items.every((it) => irrKindOf(it) === 'land' && irrKindAllowed(it) === true) &&
      irrLandAllFirst.id === 16106289 && irrLandAllFirstGeo.region_code === 1 && irrLandAllFirstGeo.area_code === 31 &&
      irrLandAllFirstNorm.category === 'land' && irrLandAllFirstNorm.house_type_code === '30' &&
      irrLandAllFirstNorm.price_native === 55000 && Math.abs(irrLandAllFirstNorm.price_usd - 16923.08) < 0.02 &&
      irrLandAllFirstNorm.size_m2 === null && irrLandAllFirstNorm.plot_sotki === 12.64 && irrLandAllFirstNorm.rooms === '' &&
      irrLandAllFirstNorm.url === 'https://irr.by/ads/advert16106289',
    JSON.stringify({ ad: irrLandAllFirstNorm.ad_id, geo: irrLandAllFirstGeo, plot: irrLandAllFirstNorm.plot_sotki, size: irrLandAllFirstNorm.size_m2 }),
  );
  const irrLandTasksObl = await buildIrrTasks({ regions: [4], areas: [] });
  const irrLandTasksMinsk = await buildIrrTasks({ regions: [7], areas: [] });
  const irrLandTasksCity = await buildIrrTasks({ regions: [4], areas: [mogCity.id] });
  check(
    'land/IRR: задачи — область/Минск с /uchastok/, при недоступной странице области — фолбэк с предупреждением',
    irrLandTasksObl.length === 1 && irrLandTasksObl[0].key === 'irr:/realestate/sale-houses/uchastok/mogilevskaya-obl' &&
      irrLandTasksObl[0].path === '/realestate/sale-houses/uchastok/mogilevskaya-obl' &&
      irrLandTasksObl[0].coverage[0].region === 4 && irrLandTasksObl[0].coverage[0].area === null &&
      irrLandTasksMinsk.length === 1 && irrLandTasksMinsk[0].key === 'irr:/realestate/sale-houses/uchastok/minskaya-obl/minsk-place' &&
      irrLandTasksMinsk[0].coverage[0].region === 7 && irrLandTasksMinsk[0].coverage[0].area === null &&
      irrLandTasksCity.length === 1 && irrLandTasksCity[0].key === 'irr:/realestate/sale-houses/uchastok/mogilevskaya-obl' &&
      irrLandTasksCity[0].coverage[0].region === 4 && irrLandTasksCity[0].coverage[0].area === null &&
      Array.isArray(irrLandTasksCity.warnings) && irrLandTasksCity.warnings.length === 1,
    JSON.stringify({
      obl: irrLandTasksObl.map((t) => [t.key, t.coverage]), minsk: irrLandTasksMinsk.map((t) => [t.key, t.coverage]),
      city: irrLandTasksCity.map((t) => [t.key, t.coverage]), warnings: irrLandTasksCity.warnings,
    }),
  );

  // Realt.by в профиле участков
  const realtPlotRaw = { ...realtRaw(4154052), code: 9999991, category: 14, objectType: null, areaTotal: null };
  const realtPlotGeo = mapRealtGeo(realtPlotRaw, [4]);
  const realtPlotNorm = normalizeRealt(realtPlotRaw, realtPlotGeo);
  check(
    'land/Realt: категория 14 → «Участок» (30), без площади дома, участок 12 соток, ссылка /sale-plots/',
    realtPlotNorm.category === '14' && realtPlotNorm.house_type_code === '30' && realtPlotNorm.house_type === 'Участок' &&
      realtPlotNorm.size_m2 === null && realtPlotNorm.plot_sotki === 12 && realtPlotGeo.region_code === 4 && realtPlotGeo.area_code === mogCity.id &&
      realtPlotNorm.url === 'https://realt.by/mogilev-region/sale-plots/object/9999991/',
    JSON.stringify({ cat: realtPlotNorm.category, ht: realtPlotNorm.house_type_code, plot: realtPlotNorm.plot_sotki, size: realtPlotNorm.size_m2, url: realtPlotNorm.url }),
  );

  // Domovita.by в профиле участков
  const landDvPlot = parseDomovitaHtmlPage(dvPlotHtml);
  const landDvPlotGeo = landDvPlot.cards.map((c) => mapDomovitaHtmlGeo(c, { fallbackRegion: 4 }));
  const landDvFirstRaw = landDvPlot.cards[0];
  const landDvFirstGeo = landDvPlotGeo[0];
  const landDvFirstNorm = normalizeDomovitaHtml({ ...landDvFirstRaw, category: 'area' }, landDvFirstGeo, { rate: 3.25 });
  const landDvFirstParams = JSON.parse(landDvFirstNorm.params_json);
  check(
    'land/Domovita: карточка участка (572202) — категория area, тип «Участок» (30), 8.6 сотки, BYN 13500 → USD 4153.85, без м²/года',
    landDvFirstNorm.source === 'domovita' && landDvFirstNorm.ad_id === domovitaAdId(572202) && landDvFirstNorm.category === 'area' &&
      landDvFirstNorm.house_type_code === '30' && landDvFirstNorm.house_type === 'Участок' &&
      landDvFirstNorm.currency === 'BYN' && landDvFirstNorm.price_native === 13500 && landDvFirstNorm.price_byn === 13500 &&
      Math.abs(landDvFirstNorm.price_usd - 4153.85) < 0.02 && landDvFirstNorm.size_m2 === null && landDvFirstNorm.plot_sotki === 8.6 &&
      landDvFirstNorm.year_built === null && landDvFirstNorm.rooms === '' &&
      landDvFirstGeo.region_code === 4 && landDvFirstGeo.area_code === mogDistrict.id &&
      landDvFirstNorm.district === mogDistrict.name && landDvFirstNorm.url === 'https://domovita.by/st-himik-st/area/sale/mogilevskij-r-n-86-sotok' &&
      landDvFirstParams.some((p) => p.p === 'domovita_type' && p.v === 'Участок') &&
      landDvFirstParams.some((p) => p.p === 'domovita_area_land' && p.v === 8.6) &&
      !landDvFirstParams.some((p) => p.p === 'domovita_area_total' || p.p === 'domovita_year'),
    JSON.stringify({ ad: landDvFirstNorm.ad_id, ht: landDvFirstNorm.house_type_code, plot: landDvFirstNorm.plot_sotki, size: landDvFirstNorm.size_m2, params: landDvFirstParams }),
  );
  // Все карточки трёх страниц участков: ни одной «Могилев» (13) — только районы/города области
  const landDvAll = [];
  for (const html of [dvPlotHtml, dvOblPlotHtml, dvRayonPlotHtml]) {
    const parsed = parseDomovitaHtmlPage(html);
    for (const c of parsed.cards) landDvAll.push(mapDomovitaHtmlGeo(c, { fallbackRegion: 4 }));
  }
  check(
    'land/Domovita: 60 карточек участков (город/район/область) — 4/13 ноль, 4/154 — 50, все регион 4',
    landDvAll.length === 60 && landDvAll.every((g) => g.region_code === 4) &&
      landDvAll.filter((g) => g.area_code === mogCity.id).length === 0 &&
      landDvAll.filter((g) => g.area_code === mogDistrict.id).length === 50,
    JSON.stringify({ total: landDvAll.length, area13: landDvAll.filter((g) => g.area_code === mogCity.id).length, area154: landDvAll.filter((g) => g.area_code === mogDistrict.id).length }),
  );

  setDomovitaSitemapForTests(dvSitemap);
  const landDvTasksCity = await buildDomovitaTasks({ regions: [4], areas: [mogCity.id] });
  const landDvTasksDistrict = await buildDomovitaTasks({ regions: [4], areas: [mogDistrict.id] });
  const landDvTasksOblast = await buildDomovitaTasks({ regions: [4], areas: [] });
  const landDvTasksMinsk = await buildDomovitaTasks({ regions: [7], areas: [] });
  const landDvTasksChausy = await buildDomovitaTasks({ regions: [4], areas: [chausy.id] });
  resetDomovitaSitemapCache();
  check(
    'land/Domovita: Могилёв без страницы участков → одна задача по области (покрытие region 4, area null)',
    landDvTasksCity.length === 1 && landDvTasksCity[0].key === 'domovita:area:mogilevskaya-oblast' &&
      landDvTasksCity[0].path === '/mogilevskaya-oblast/area/sale' && landDvTasksCity[0].areaId === null &&
      landDvTasksCity[0].coverage.length === 1 && landDvTasksCity[0].coverage[0].region === 4 &&
      landDvTasksCity[0].coverage[0].area === null && landDvTasksCity[0].coverage[0].category === 'area' &&
      !landDvTasksCity.warnings,
    JSON.stringify(landDvTasksCity.map((t) => ({ key: t.key, path: t.path, cov: t.coverage }))),
  );
  check(
    'land/Domovita: район/область/Минск/Чаусы — районная страница и фолбэк на область, только категория area',
    landDvTasksDistrict.length === 1 && landDvTasksDistrict[0].key === 'domovita:area:mogilevskiyi-rayion' &&
      landDvTasksDistrict[0].areaId === mogDistrict.id && landDvTasksDistrict[0].coverage[0].area === mogDistrict.id &&
      landDvTasksDistrict[0].coverage[0].category === 'area' &&
      landDvTasksOblast.length === 1 && landDvTasksOblast[0].key === 'domovita:area:mogilevskaya-oblast' &&
      landDvTasksOblast[0].coverage[0].area === null &&
      landDvTasksMinsk.length === 1 && landDvTasksMinsk[0].key === 'domovita:area:minsk' && landDvTasksMinsk[0].coverage[0].region === 7 &&
      landDvTasksChausy.length === 1 && landDvTasksChausy[0].key === 'domovita:area:mogilevskaya-oblast' &&
      landDvTasksChausy[0].coverage[0].area === null &&
      [landDvTasksCity, landDvTasksDistrict, landDvTasksOblast, landDvTasksMinsk, landDvTasksChausy].every((ts) => ts.every((t) => t.category === 'area')),
    JSON.stringify({
      district: landDvTasksDistrict.map((t) => [t.key, t.coverage]), oblast: landDvTasksOblast.map((t) => [t.key, t.coverage]),
      minsk: landDvTasksMinsk.map((t) => [t.key, t.coverage]), chausy: landDvTasksChausy.map((t) => [t.key, t.coverage]),
    }),
  );
}


// --- ?????-????????????? ????? (Realt.by ? IRR.BY ? Domovita.by) ---
if (!isLand) {
  const extPairs = [
    { a: { source:'realt', source_id:4242658, lat:53.855991, lon:30.256119, size_m2:20, plot_sotki:6.5, subject:'??????????? ?-?, ?????????? ?/?, 22 ?? ?? ???????? ??????????? ????? (?????? ?95, ?4)', address:'??????, ??????????? ???????, ??????????? ?????, ?????????? ?????????', body_short:'?????? ????????? ???? ? ??????? ????? (22 ?? ?? ????????, ??????????? ?????, ?????? ?95, ?4).', price_usd:12000, currency:'USD', price_native:12000 },
        b: { source:'domovita', source_id:663147, lat:53.85602, lon:30.2562, size_m2:20, plot_sotki:6.5, subject:'????, ???????, ??????', address:'??????', body_short:'????, ??? ?????????? ??????', price_usd:12000, currency:'USD', price_native:12000 },
        name: 'Realt?Domovita (??????/???????? ?????, ????????? coords/???????/???????/????)' },
    { a: { source:'realt', source_id:4281510, lat:53.924235, lon:30.324847, size_m2:4651, plot_sotki:4.6, subject:'?????? ????????? ?????????? ??????????, 4651 ??, 5686900 BYN', address:'???????, ????? ??????? ????????, 16', body_short:'', price_usd:56707, currency:'BYN', price_native:1820000 },
        b: { source:'domovita', source_id:664417, lat:53.924205, lon:30.324772, size_m2:4651, plot_sotki:5, subject:'??????, ???????, ???????, ??. ??????? ????????, 16', address:'???????, ??. ??????? ????????, 16', body_short:'????????? ?????? ?? ?????? ??. ?. ???????? 16, ??????????: ????????. ?????? ??????????? ?? ????????? ??????? ???????? 0,0464 ??.', price_usd:56869, currency:'USD', price_native:56869 },
        name: 'Realt?Domovita (?????? ???????? Realt, ????????? coords/???????/???????)' },
    { a: { source:'realt', source_id:4117027, lat:53.917119, lon:30.324985, size_m2:82.5, plot_sotki:7.5, subject:'????????? 3-????????? ????????, 82.5 ??, 255000 BYN', address:'???????, ????? ????? ???????, 4', body_short:'??? ???, ??? ????? ????? ???? ? ????? ????, ?? ? ????? ?????? ? ??????? ???????. ????????? ??? ? 7 ??????? ?? ?????? ??????.', price_usd:85000, currency:'USD', price_native:85000 },
        b: { source:'domovita', source_id:659022, lat:53.917234, lon:30.325295, size_m2:82.5, plot_sotki:7.5, subject:'???, ???????, ???????, ???. ???????? 1-?, 1?', address:'???????, ???. ???????? 1-?, 1?', body_short:'????????? 1/2 ????? ?????? ???? ? ?. ???????? ?? ??. ????? ???????, 4.', price_usd:85000, currency:'USD', price_native:85000 },
        name: 'Realt?Domovita (?????? ?????, ?? ??? ?? ?????? ?? coords/???????/???????)' },
    { a: { source:'realt', source_id:4281510, lat:53.924235, lon:30.324847, size_m2:4651, plot_sotki:4.6, subject:'?????? ????????? ?????????? ??????????, 4651 ??, 5686900 BYN', address:'???????, ????? ??????? ????????, 16', body_short:'', price_usd:56707, currency:'BYN', price_native:1820000 },
        b: { source:'irr', source_id:16132313, lat:53.924276, lon:30.32474, size_m2:null, plot_sotki:null, subject:'????????? ?????? ?????????? ??????????, ?. ???????, ??. ?. ????????, 16', address:'????????, ??????????? ???, ? ???????, ?? ??????? ????????, 16', body_short:'????????? ?????? ?? ?????? ??. ?. ???????? 16, ??????????: ????????. ?????? ??????????? ?? ????????? ??????? ???????? 0,0464 ??.', price_usd:56707.01, currency:'USD', price_native:56707.01 },
        name: 'Realt?IRR (? IRR ??? ???????/???????, ?? ??? ?? ?????? ?? coords/??????)' },
  ];

  for (const p of extPairs) {
    const m = matchExternalItems(makeExternalIndexItem(p.a, 1), makeExternalIndexItem(p.b, 2));
    check(`?????-?????: ${p.name}`, !!m && m.dist <= 120, JSON.stringify(m && { dist: m.dist, score: m.score, contain: m.contain, sizeOk: m.sizeOk, landOk: m.landOk }));
  }

  // ???????/??????: realt:4281510 ? irr:16132313 ? domovita:664417
  const chainA = extPairs[1].a; // realt 4281510
  const chainB = extPairs[1].b; // domovita 664417
  const chainC = extPairs[3].b; // irr 16132313
  const idx = [makeExternalIndexItem(chainA, 100), makeExternalIndexItem(chainB, 101)].filter(Boolean);
  const found = findExternalDuplicate(chainC, idx);
  check('?????-?????: IRR ??????? ?????? Realt/Domovita (???????)', !!found && (found.listingId === 100 || found.listingId === 101), JSON.stringify(found && { listingId: found.listingId, dist: found.dist, score: found.score }));

  // ?????? ????
  const falsePairs = [
    { a:{source:'realt',source_id:4225865,lat:53.875069,lon:30.326872,size_m2:80,plot_sotki:6,body_short:'',subject:'???',address:'',price_usd:91859}, b:{source:'irr',source_id:16105747,lat:53.87485,lon:30.328111,size_m2:null,plot_sotki:null,body_short:'?????? ??? ? ?. ?????????? 2 (?. ?????????????).',subject:'???',address:'',price_usd:22156}, name:'?????? ???? (83?, ?????? ???????/????)' },
    { a:{source:'realt',source_id:4225865,lat:53.875069,lon:30.326872,size_m2:80,plot_sotki:6,body_short:'',subject:'???',address:'',price_usd:91859}, b:{source:'irr',source_id:16132796,lat:53.87485,lon:30.328111,size_m2:null,plot_sotki:null,body_short:'????????? ????????? ??? ? ?. ?????????? 2 (????????????? ???????????), 8 ?? ?? ????????.',subject:'???',address:'',price_usd:93917}, name:'?????? ???? (83?, ?????? ???????)' },
    { a:{source:'realt',source_id:3896811,lat:53.88167,lon:30.369847,size_m2:100,plot_sotki:25,body_short:'?????? ??? ? ??????? ????????? (5 ?? ?? ????????).',subject:'???',address:'?????????',price_usd:55000}, b:{source:'domovita',source_id:186445,lat:53.88097,lon:30.370739,size_m2:76.2,plot_sotki:25,body_short:'? 5-?? ?? ?? ?????? ???????? ????????? ???????? ??? ??? ??????????? ??????????????? ??????????',subject:'??? ?????????',address:'?????????',price_usd:11966}, name:'???????, ?? ?????? ??????? (97?, ??????? ?? ?????????, ???? ??????)' },
  ];
  for (const p of falsePairs) {
    const m = matchExternalItems(makeExternalIndexItem(p.a, 1), makeExternalIndexItem(p.b, 2));
    check(`?????-????? ?? ????????: ${p.name}`, !m, JSON.stringify(m && { dist: m.dist, score: m.score, contain: m.contain, sizeOk: m.sizeOk, landOk: m.landOk }));
  }

  // ????? ?????? ????? ???????? ?? ??????????
  const sameSource = findExternalDuplicate(
    { source:'realt', source_id:999001, lat:53.92, lon:30.32, size_m2:82.5, plot_sotki:7.5, body_short:'?????', subject:'???', address:'' },
    [makeExternalIndexItem({ source:'realt', source_id:999002, lat:53.92, lon:30.32, size_m2:82.5, plot_sotki:7.5, body_short:'?????', subject:'???', address:'' }, 55)],
  );
  check('?????-?????: same-source ?? ????????????', sameSource == null, JSON.stringify(sameSource));
}

console.log(
  failed
    ? `\n${isLand ? 'land' : 'houses'}: ПРОВАЛЕНО проверок: ${failed} (пройдено ${passed})`
    : `\n${isLand ? 'land' : 'houses'}: все офлайн-проверки парсеров пройдены (${passed}) ✅`,
);
process.exit(failed ? 1 : 0);
