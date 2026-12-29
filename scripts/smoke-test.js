/**
 * Сквозной самотест на временной БД (реальные запросы к Kufar, регион «Минск» — ~300 объявлений).
 * Проверяет: нормализацию, скан, обнаружение изменения цены, снятия и возврата объявления,
 * снапшоты рынка, HTTP-API, избранное и валидацию настроек.
 * Запуск: npm run smoke
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kufar-tracker-test-'));
process.env.KUFAR_DATA_DIR = tmpDir;

const { getDb, saveSettings, getSettings, toggleFavorite } = await import('../src/db.js');
const { normalizeAd } = await import('../src/kufar.js');
const { matchesSettingsFilters } = await import('../src/filters.js');
const { runScan, detectPriceChange, detectRealtPriceChange } = await import('../src/scanner.js');
const {
  normalizeRealt, mapRealtGeo, buildRealtFetchGroups, parseRealtNextData,
  buildKufarMatchIndex, buildRealtMatchIndex, findKufarDuplicate, findRealtDuplicate,
  priceDifference, realtAdId, isRealtAdId,
} = await import('../src/realt.js');
const {
  irrAdId, isIrrAdId, analyzeIrrPath, parseIrrGeoLinks, irrKindOf, irrKindAllowed,
  mapIrrGeo, normalizeIrr, buildIrrTasks,
} = await import('../src/irr.js');
const {
  domovitaAdId, isDomovitaAdId, parseDomovitaNextData, parseDomovitaSitemap,
  resolveDomovitaAreaSlug, mapDomovitaHouseGeo, mapDomovitaHtmlGeo, normalizeDomovitaHouse,
  normalizeDomovitaHtml, buildDomovitaTasks, setDomovitaSitemapForTests, resetDomovitaSitemapCache,
} = await import('../src/domovita.js');
const { formatEventsMessage } = await import('../src/notify.js');
const { areasForRegion } = await import('../src/locations.js');
const { startServer } = await import('../src/server.js');
const { PORT } = await import('../src/config.js');

let failed = 0;
function check(name, cond, extra = '') {
  if (cond) console.log(`  ✓ ${name}`);
  else {
    failed++;
    console.error(`  ✗ ${name} ${extra}`);
  }
}

// --- 1. Нормализация ---------------------------------------------------------
console.log('\n1. Нормализация объявления');
const ad = {
  ad_id: 123,
  subject: 'Тестовый дом',
  ad_link: 'https://re.kufar.by/vi/123',
  category: '1020',
  price_byn: '4500000000',
  price_usd: '15000000',
  currency: 'BYR',
  list_time: '2026-12-01T10:00:00Z',
  images: [{ path: 'adim1/test.jpg' }],
  account_parameters: [{ p: 'address', v: 'Минский р-н, д. Тестовая' }, { p: 'name', v: 'Иван' }],
  ad_parameters: [
    { p: 'region', pl: 'Регион', v: 5, vl: 'Минская область' },
    { p: 'area', pl: 'Город / Район', v: '142', vl: 'Минский район' },
    { p: 'house_type_for_sell', pl: 'Вид объекта', v: '1', vl: 'Дом' },
    { p: 'size', pl: 'Общая площадь, м²', v: 120.5, vl: '' },
    { p: 'size_area', pl: 'Площадь участка, соток', v: 10, vl: '10' },
    { p: 'rooms', pl: 'Комнат', v: '4', vl: '4' },
    { p: 'coordinates', pl: 'Координаты', v: [27.5, 53.9], vl: ['', ''] },
    { p: 'year_built', pl: 'Год постройки', v: 2015, vl: '2015' },
  ],
};
const n = normalizeAd(ad, 5);
check('ad_id', n.ad_id === 123);
check('цена USD/BYN (из копеек/центов)', n.price_usd === 150000 && n.price_byn === 45000000);
check('тип дома', n.house_type === 'Дом' && n.house_type_code === '1');
check('площадь и участок', n.size_m2 === 120.5 && n.plot_sotki === 10);
check('регион и район', n.region_code === 5 && n.area_code === 142 && n.district === 'Минский район');
check('координаты', n.lat === 53.9 && n.lon === 27.5);
check('картинка', n.image_url === 'https://rms.kufar.by/v1/gallery/adim1/test.jpg');
check('параметры без координат', !JSON.parse(n.params_json).some((p) => p.p === 'coordinates'));

// Колебания курса не должны выглядеть как изменение цены:
// у USD-объявлений меняется пересчёт в BYN, у BYR-объявлений — пересчёт в USD.
const usdAd = { currency: 'USD', price_usd: 100000, price_byn: 303670 };
check(
  'USD: изменился только пересчёт в BYN (курс) — это не изменение цены',
  detectPriceChange(usdAd, { currency: 'USD', price_usd: 100000, price_byn: 302430 }) === null,
);
check(
  'USD: изменилась цена в долларах — снижение',
  detectPriceChange(usdAd, { currency: 'USD', price_usd: 95000, price_byn: 287000 })?.dir === 'price_down',
);
const byrAd = { currency: 'BYR', price_usd: 33000, price_byn: 100000 };
check(
  'BYR: изменился только пересчёт в USD (курс) — это не изменение цены',
  detectPriceChange(byrAd, { currency: 'BYR', price_usd: 33200, price_byn: 100000 }) === null,
);
check(
  'BYR: изменилась цена в рублях — повышение',
  detectPriceChange(byrAd, { currency: 'BYR', price_usd: 33300, price_byn: 101000 })?.dir === 'price_up',
);
check(
  'EUR: пересчёты в USD и BYN разошлись по направлению — это не изменение цены',
  detectPriceChange(
    { currency: 'EUR', price_usd: 200, price_byn: 600 },
    { currency: 'EUR', price_usd: 201, price_byn: 599 },
  ) === null,
);

// --- 1b. Realt.by: нормализация, география, сопоставление дублей --------------
console.log('\n1b. Realt.by: нормализация, география, дубли');
const mogAreas = areasForRegion(4);
const mogCity = mogAreas.find((a) => a.name === 'Могилев');
const mogDistrict = mogAreas.find((a) => a.kind === 'district' && a.name.startsWith('Могилевский'));
const mogOther = mogAreas.find((a) => a.kind === 'other');

const realtObj = {
  code: 2563747,
  title: 'Дом в Подбелье',
  category: 11,
  objectType: 1,
  price: 20000,
  priceCurrency: 840,
  priceRates: { '840': 20000, '933': 60486 },
  areaTotal: 120,
  areaLand: 10,
  buildingYear: 2005,
  createdAt: '2026-12-01T09:00:00Z',
  location: [30.3, 53.9],
  townName: 'Подбелье',
  stateDistrictName: 'Могилевский',
  stateRegionName: 'Могилевская область',
  description: 'Продаётся тёплый дом с баней и гаражом рядом с лесом',
  images: ['https://cdn.realt.by/img/1.jpg'],
  contactName: 'Иван',
  agencyName: 'Агентство',
};
const realtGeo = mapRealtGeo(realtObj, [4]);
const realtUsd = normalizeRealt(realtObj, realtGeo);
check(
  'Realt: код, source и ad_id из отдельного диапазона',
  realtUsd.source === 'realt' && realtUsd.source_id === 2563747 && realtUsd.ad_id === realtAdId(2563747) && realtUsd.ad_id >= 2_000_000_000,
  JSON.stringify({ ad_id: realtUsd.ad_id, source: realtUsd.source }),
);
check(
  'Realt: цена в валюте продавца и пересчёты USD/BYN',
  realtUsd.price_native === 20000 && realtUsd.currency === 'USD' && realtUsd.price_usd === 20000 && realtUsd.price_byn === 60486,
  JSON.stringify({ pn: realtUsd.price_native, pusd: realtUsd.price_usd, pbyn: realtUsd.price_byn, cur: realtUsd.currency }),
);
check('Realt: ссылка на объект', realtUsd.url === 'https://realt.by/mogilev-region/sale-cottages/object/2563747/', realtUsd.url);
check(
  'Realt: тип дома, площадь, участок, координаты, дата подачи',
  realtUsd.house_type_code === '1' && realtUsd.house_type === 'Дом' && realtUsd.size_m2 === 120 && realtUsd.plot_sotki === 10 &&
    realtUsd.lat === 53.9 && realtUsd.lon === 30.3 && realtUsd.list_time === '2026-12-01T09:00:00Z',
  JSON.stringify({ ht: realtUsd.house_type_code, size: realtUsd.size_m2, land: realtUsd.plot_sotki, lat: realtUsd.lat, lon: realtUsd.lon }),
);
check(
  'Realt: география — район и «другие города» области',
  realtGeo.region_code === 4 && realtGeo.area_code === mogDistrict.id && realtUsd.district === mogDistrict.name &&
    mapRealtGeo({ townName: 'Могилев', stateDistrictName: null }, [4]).area_code === mogCity.id &&
    mapRealtGeo({ townName: 'Неизвестная деревня', stateDistrictName: null }, [4]).area_code === mogOther.id,
  JSON.stringify({ geo: realtGeo, district: mogDistrict, city: mogCity, other: mogOther }),
);
check(
  'Realt: Минск и Минская область различаются по townName',
  mapRealtGeo({ townName: 'Минск' }, [5, 7]).region_code === 7 && mapRealtGeo({ townName: 'Борисов' }, [5, 7]).region_code === 5,
);
const realtByn = normalizeRealt(
  { ...realtObj, code: 1, price: 133950, priceCurrency: 933, priceRates: { '840': 42000, '933': 133950 } },
  { region_code: 4, area_code: mogCity.id },
);
check(
  'Realt: цена в BYN — родная валюта BYR',
  realtByn.currency === 'BYR' && realtByn.price_native === 133950 && realtByn.price_byn === 133950 && realtByn.price_usd === 42000,
  JSON.stringify({ cur: realtByn.currency, pn: realtByn.price_native, pusd: realtByn.price_usd }),
);
const realtEur = normalizeRealt(
  { ...realtObj, code: 2, price: 210000, priceCurrency: 978, priceRates: { '840': 230000, '933': 690000, '978': 210000 } },
  { region_code: 4, area_code: mogCity.id },
);
check(
  'Realt: цена в EUR хранится в родной валюте',
  realtEur.currency === 'EUR' && realtEur.price_native === 210000 && realtEur.price_usd === 230000 && realtEur.price_byn === 690000,
  JSON.stringify({ cur: realtEur.currency, pn: realtEur.price_native }),
);
const realtDacha = normalizeRealt({ ...realtObj, code: 3, category: 13, objectType: 3 }, { region_code: 4, area_code: mogCity.id });
check(
  'Realt: дача и типы объектов (полдома, коттедж, таунхаус)',
  realtDacha.house_type_code === '10' && realtDacha.url.includes('/sale-dachi/object/3/') &&
    normalizeRealt({ ...realtObj, code: 4, objectType: 2 }, {}).house_type_code === '15' &&
    normalizeRealt({ ...realtObj, code: 5, objectType: 4 }, {}).house_type_code === '5' &&
    normalizeRealt({ ...realtObj, code: 6, objectType: 12 }, {}).house_type_code === '25',
  JSON.stringify({ dacha: realtDacha.house_type_code, url: realtDacha.url }),
);
const parsedNext = parseRealtNextData(
  '<html><script id="__NEXT_DATA__" type="application/json">{"props":{"pageProps":{"objects":[{"code":1}],"totalCount":1,"pagination":{"pageSize":30}}}}</script></html>',
);
check(
  'Realt: разбор __NEXT_DATA__',
  parsedNext && parsedNext.objects.length === 1 && parsedNext.totalCount === 1 && parsedNext.pageSize === 30 && parseRealtNextData('<html></html>') === null,
);
const groupsMog = buildRealtFetchGroups({ regions: [4], areas: [] });
const groupsMinsk = buildRealtFetchGroups({ regions: [5, 7], areas: [] });
const groupsTwo = buildRealtFetchGroups({ regions: [1, 2], areas: [] });
check(
  'Realt: группы запросов по областям (Минск + Минская — одна выдача)',
  groupsMog.length === 1 && groupsMog[0].regionSlug === 'mogilev-region' && groupsMog[0].naturalRegions.join(',') === '4' &&
    groupsMinsk.length === 1 && groupsMinsk[0].regionSlug === '' && groupsMinsk[0].naturalRegions.join(',') === '5,7' && groupsMinsk[0].selectedRegions.join(',') === '5,7' &&
    groupsTwo.length === 2 && groupsTwo.map((g) => g.regionSlug).sort().join(',') === 'brest-region,gomel-region',
  JSON.stringify({ mog: groupsMog.map((g) => g.regionSlug), minsk: groupsMinsk.map((g) => [g.regionSlug, g.naturalRegions]), two: groupsTwo.length }),
);

// Порог «цена разная»: > 50 $ или > 0,5%
const pdCheap = priceDifference(25000, 20000);
const pdSmall = priceDifference(100000, 100030);
const pdAbs = priceDifference(100000, 100060);
const pdPct = priceDifference(1000, 1010);
check(
  'разница цен: дешевле на 5 000 $ (20%)',
  pdCheap.price_differs === true && pdCheap.price_diff_usd === -5000 && pdCheap.price_direction === 'cheaper' && Math.abs(pdCheap.price_diff_pct - 20) < 0.01,
  JSON.stringify(pdCheap),
);
check(
  'разница цен: порог 50 $ и 0,5%',
  pdSmall.price_differs === false && pdAbs.price_differs === true && pdPct.price_differs === true && pdPct.price_direction === 'more_expensive',
  JSON.stringify({ pdSmall, pdAbs, pdPct }),
);

// Сопоставление дублей
const kufarMatchRow = {
  ad_id: 1080036496,
  subject: 'Дом',
  body_short: 'Продаётся тёплый дом с баней и гаражом рядом с лесом',
  lat: 53.9005,
  lon: 30.3005,
  size_m2: 121,
  plot_sotki: 10,
};
const realtMatchRow = {
  ...realtUsd,
  body_short: 'Продаётся тёплый дом с баней и гаражом рядом с лесом. Отличное место, тихий район.',
  address: 'Подбелье',
};
const kufarIndex = buildKufarMatchIndex([kufarMatchRow]);
const realtIndex = buildRealtMatchIndex([realtMatchRow]);
const mFwd = findKufarDuplicate(realtMatchRow, kufarIndex);
const mBack = findRealtDuplicate(kufarMatchRow, realtIndex);
check(
  'дубль Realt → Kufar находится (координаты, площадь, участок, описание)',
  mFwd && mFwd.k.ad_id === kufarMatchRow.ad_id && mFwd.sizeOk && mFwd.landOk && mFwd.contain >= 0.6,
  JSON.stringify(mFwd && { ad: mFwd.k.ad_id, dist: mFwd.dist, contain: mFwd.contain, sizeOk: mFwd.sizeOk, landOk: mFwd.landOk }),
);
check('обратный поиск Kufar → Realt симметричен', mBack && mBack.k.source_id === realtMatchRow.source_id, JSON.stringify(mBack && mBack.k.source_id));
check('далёкий объект не считается дублем', findKufarDuplicate({ ...realtMatchRow, lat: 54.5 }, kufarIndex) === null);
check('объект с другой площадью не считается дублем', findKufarDuplicate({ ...realtMatchRow, size_m2: 300 }, kufarIndex) === null);

// Изменение цены Realt.by в родной валюте
const rrow = (price_native, currency, usd, byn) => ({ price_native, currency, price_usd: usd, price_byn: byn });
const rUsdCh = detectRealtPriceChange(rrow(25000, 'USD', 25000, 75000), rrow(20000, 'USD', 20000, 60486));
check(
  'Realt: изменилась цена в USD — снижение',
  rUsdCh && rUsdCh.dir === 'price_down' && rUsdCh.currency === 'USD' && rUsdCh.oldNative === 25000 && rUsdCh.newNative === 20000,
  JSON.stringify(rUsdCh),
);
check(
  'Realt: изменился только пересчёт в BYN (курс) — не изменение цены',
  detectRealtPriceChange(rrow(20000, 'USD', 20000, 60486), rrow(20000, 'USD', 20000, 61000)) === null,
);
const rEurCh = detectRealtPriceChange(rrow(200000, 'EUR', 220000, 660000), rrow(210000, 'EUR', 230000, 690000));
check(
  'Realt: цена в EUR сравнивается в евро',
  rEurCh && rEurCh.dir === 'price_up' && rEurCh.currency === 'EUR' && rEurCh.oldNative === 200000 && rEurCh.newNative === 210000,
  JSON.stringify(rEurCh),
);
check(
  'Realt: BYN — изменение только пересчёта в USD не считается',
  detectRealtPriceChange(rrow(100000, 'BYR', 33000, 100000), rrow(100000, 'BYR', 33200, 100000)) === null &&
    detectRealtPriceChange(rrow(100000, 'BYR', 33000, 100000), rrow(101000, 'BYR', 33300, 101000))?.dir === 'price_up',
);
const rCurCh = detectRealtPriceChange(rrow(20000, 'USD', 20000, 60000), rrow(62000, 'BYR', 21000, 62000));
check(
  'Realt: смена валюты — по совпадению направления USD и BYN',
  rCurCh && rCurCh.dir === 'price_up' && rCurCh.currency === 'USD' && rCurCh.oldNative === 20000 && rCurCh.newNative === 21000 &&
    detectRealtPriceChange(rrow(20000, 'USD', 20000, 60000), rrow(59000, 'BYR', 21000, 59000)) === null,
  JSON.stringify(rCurCh),
);

// --- 1c. IRR.BY и Domovita.by: нормализация, география, задачи ----------------
console.log('\n1c. IRR.BY и Domovita.by: нормализация, география, задачи');
check(
  'диапазоны ad_id площадок не пересекаются',
  isRealtAdId(realtAdId(1)) && !isRealtAdId(irrAdId(1)) && !isRealtAdId(domovitaAdId(1)) &&
    irrAdId(5) === 3_000_000_005 && isIrrAdId(irrAdId(5)) && !isIrrAdId(realtAdId(5)) && !isIrrAdId(domovitaAdId(5)) &&
    domovitaAdId(5) === 4_000_000_005 && isDomovitaAdId(domovitaAdId(5)) && !isDomovitaAdId(irrAdId(5)) && !isIrrAdId(domovitaAdId(5)),
);

// IRR.BY
const irrHouseRaw = {
  id: 16132796,
  ld: {
    sku: '16132796',
    name: 'Продается дом с баней общая площадь: 56м², 4-комн. 17 сот. Могилев',
    url: 'https://irr.by/ads/advert16132796',
    description: 'Тёплый дом с баней',
    offers: { price: '136661', priceCurrency: 'BYN' },
    datePosted: '2026-12-20T10:00:00+03:00',
    contentLocation: { address: { addressLocality: 'Могилев', streetAddress: 'ул. Тестовая' } },
    image: ['https://img.irr.by/1.jpg'],
  },
  card: {
    type: 'дом с баней',
    cf: ['дом с баней', '56 м²', '4 -комн.', '17 сот.'],
    anchors: [{ href: '/realestate/sale-houses/mogilevskaya-obl/mogilev-place', label: 'Могилев' }],
  },
};
const irrGeo = mapIrrGeo(irrHouseRaw, { region: 4 });
const irrNorm = normalizeIrr(irrHouseRaw, irrGeo, { rate: 3 });
check(
  'IRR.BY: ad_id из диапазона, источник, гео Могилёва, цена BYN → USD по курсу',
  irrNorm.source === 'irr' && irrNorm.ad_id === irrAdId(16132796) && irrNorm.source_id === 16132796 &&
    irrGeo.region_code === 4 && irrGeo.area_code === mogCity.id && irrNorm.currency === 'BYN' &&
    irrNorm.price_native === 136661 && irrNorm.price_byn === 136661 && Math.abs(irrNorm.price_usd - 45553.67) < 0.02 &&
    irrNorm.house_type_code === '1' && irrNorm.house_type === 'Дом' && irrNorm.size_m2 === 56 && irrNorm.plot_sotki === 17 &&
    irrNorm.rooms === '4' && irrNorm.category === 'houses' && irrNorm.url === 'https://irr.by/ads/advert16132796',
  JSON.stringify({ geo: irrGeo, cur: irrNorm.currency, p: irrNorm.price_native, usd: irrNorm.price_usd, ht: irrNorm.house_type_code }),
);
const irrPlotRaw = {
  ...irrHouseRaw,
  id: 13375815,
  ld: { ...irrHouseRaw.ld, sku: '13375815', name: 'Ищу дом и коттедж, участок 10.1 сот. Могилев', url: 'https://irr.by/ads/advert13375815' },
  card: {
    type: 'участок',
    cf: ['участок', '10.1 сот.'],
    anchors: [{ href: '/realestate/sale-houses/uchastok/mogilevskaya-obl/mogilev-place', label: 'Могилев' }],
  },
};
check(
  'IRR.BY: участок в профиле домов отфильтровывается (irrKindAllowed)',
  irrKindOf(irrPlotRaw) === 'land' && irrKindAllowed(irrPlotRaw) === false && irrKindAllowed(irrHouseRaw) === true,
  JSON.stringify({ kind: irrKindOf(irrPlotRaw), allowed: irrKindAllowed(irrPlotRaw) }),
);
check(
  'IRR.BY: разбор пути выдачи',
  analyzeIrrPath('/realestate/sale-houses/uchastok/mogilevskaya-obl/mogilev-place')?.subcat === 'uchastok' &&
    analyzeIrrPath('/realestate/sale-houses/uchastok/mogilevskaya-obl/mogilev-place')?.regionSlug === 'mogilevskaya-obl' &&
    analyzeIrrPath('/realestate/sale-houses/uchastok/mogilevskaya-obl/mogilev-place')?.slug === 'mogilev-place' &&
    analyzeIrrPath('/realestate/sale-houses/mogilevskaya-obl/mogilev-place')?.subcat === null,
);
const irrOblastHtml =
  '<a class="anchorLink" href="/realestate/sale-houses/mogilevskaya-obl/mogilev-place" title="Могилев">Могилев</a>' +
  '<a class="anchorLink" href="/realestate/sale-houses/mogilevskaya-obl/mogilevskiy-r-n">Могилевский р-н</a>' +
  '<a class="anchorLink" href="/realestate/sale-houses/uchastok/mogilevskaya-obl/osipovichi-place">Осиповичи</a>';
const irrGeoLinks = parseIrrGeoLinks(irrOblastHtml, 'mogilevskaya-obl');
check(
  'IRR.BY: гео-ссылки страницы области (участки в профиле домов пропускаются)',
  irrGeoLinks.get('могилев')?.slug === 'mogilev-place' && irrGeoLinks.get('могилевский')?.slug === 'mogilevskiy-r-n' &&
    !irrGeoLinks.has('осиповичи'),
  JSON.stringify([...irrGeoLinks.entries()]),
);
const irrTasksObl = await buildIrrTasks({ regions: [4], areas: [] });
const irrTasksMinsk = await buildIrrTasks({ regions: [7], areas: [] });
check(
  'IRR.BY: задачи по области и Минску, полное покрытие области',
  irrTasksObl.length === 1 && irrTasksObl[0].key === 'irr:/realestate/sale-houses/mogilevskaya-obl' &&
    irrTasksObl[0].coverage.length === 1 && irrTasksObl[0].coverage[0].region === 4 && irrTasksObl[0].coverage[0].area === null &&
    irrTasksMinsk.length === 1 && irrTasksMinsk[0].key === 'irr:/realestate/sale-houses/minskaya-obl/minsk-place' &&
    irrTasksMinsk[0].coverage[0].region === 7,
  JSON.stringify({ obl: irrTasksObl.map((t) => [t.key, t.coverage]), minsk: irrTasksMinsk.map((t) => [t.key, t.coverage]) }),
);

// Domovita.by
const dvNext = parseDomovitaNextData(
  '<html><script id="__NEXT_DATA__" type="application/json">' +
    JSON.stringify({ props: { pageProps: { currency: 'BYN', listingCardsFromSSR: { totalCount: 22, items: [{ id: 664962 }] } } } }) +
    '</script></html>',
);
check(
  'Domovita: разбор listingCardsFromSSR',
  !!dvNext && dvNext.totalCount === 22 && dvNext.items.length === 1 && dvNext.items[0].id === 664962 && parseDomovitaNextData('<html></html>') === null,
);
const dvHouseRaw = {
  id: 664962,
  title: 'Полдома в 1-этажном доме, г. Могилев, Могилевский р-н, пр-т Пушкинский',
  url: 'https://domovita.by/mogilev/houses/sale/test',
  object_type: 'Полдома',
  is_half_house: true,
  price: { USD: 32001.06, BYN: 96224 },
  area: { total: 62.1 },
  area_ground: 13.82,
  rooms: 4,
  building_year: 1975,
  description: 'Полдома в Могилеве',
  address: {
    town: { name: 'Могилев', slug: 'mogilev', stateRegion: { slug: 'mogilevskaya-oblast', name: 'Могилевская область' } },
    district: { name: 'Могилевский р-н' },
    street_name: 'пр-т Пушкинский',
  },
  photos: [{ url: 'https://s.domovita.by/images/1.jpg' }],
  date_reception: '2026-12-25 00:20:02',
};
const dvHouseGeo = mapDomovitaHouseGeo(dvHouseRaw);
const dvHouse = normalizeDomovitaHouse(dvHouseRaw, dvHouseGeo, { rate: 3 });
check(
  'Domovita: дом из listingCardsFromSSR — ad_id из диапазона, USD, гео, тип «полдома»',
  dvHouse.source === 'domovita' && dvHouse.ad_id === domovitaAdId(664962) && dvHouse.source_id === 664962 &&
    dvHouseGeo.region_code === 4 && dvHouseGeo.area_code === mogCity.id && dvHouse.currency === 'USD' &&
    dvHouse.price_native === 32001.06 && dvHouse.price_usd === 32001.06 && dvHouse.price_byn === 96224 &&
    dvHouse.house_type_code === '15' && dvHouse.category === 'houses' && dvHouse.size_m2 === 62.1 && dvHouse.plot_sotki === 13.82 &&
    dvHouse.rooms === '4' && dvHouse.year_built === 1975 && dvHouse.url === 'https://domovita.by/mogilev/houses/sale/test',
  JSON.stringify({ ad: dvHouse.ad_id, geo: dvHouseGeo, cur: dvHouse.currency, ht: dvHouse.house_type_code }),
);
const dvDachaCard = {
  id: 186445,
  category: 'dacha',
  title: '3-этажная дача, г. Могилев, ул. Весенняя, д. 12',
  url: 'https://domovita.by/mogilev/dacha/sale/ul-vesennaa-3-2',
  priceByn: 36083,
  priceUsd: 12027.67,
  areaM2: 64,
  plotSotki: null,
  yearBuilt: 1996,
  updatedIso: '2026-08-12',
  description: 'Дача 10 км от Могилева',
  image: 'https://s.domovita.by/images/f0/43b34738.jpg',
  ld: { address: { addressRegion: 'Могилевская область', addressLocality: 'Могилев', streetAddress: 'ул. Весенняя' } },
};
const dvDachaGeo = mapDomovitaHtmlGeo(dvDachaCard, { fallbackRegion: 4 });
const dvDacha = normalizeDomovitaHtml(dvDachaCard, dvDachaGeo, { rate: 3 });
check(
  'Domovita: дача (HTML-карточка) — категория dacha, BYN с пересчётом в USD, тип «Дача»',
  dvDacha.source === 'domovita' && dvDacha.ad_id === domovitaAdId(186445) && dvDacha.category === 'dacha' &&
    dvDachaGeo.region_code === 4 && dvDachaGeo.area_code === mogCity.id && dvDacha.currency === 'BYN' &&
    dvDacha.price_native === 36083 && dvDacha.price_byn === 36083 && dvDacha.price_usd === 12027.67 &&
    dvDacha.house_type_code === '10' && dvDacha.size_m2 === 64 && dvDacha.year_built === 1996 &&
    dvDacha.url === 'https://domovita.by/mogilev/dacha/sale/ul-vesennaa-3-2',
  JSON.stringify({ ad: dvDacha.ad_id, geo: dvDachaGeo, cur: dvDacha.currency, ht: dvDacha.house_type_code, usd: dvDacha.price_usd }),
);
const dvSm = parseDomovitaSitemap(
  '<urlset>' +
    '<url><loc>https://domovita.by/mogilev/houses/sale</loc></url>' +
    '<url><loc>https://domovita.by/mogilev/dacha/sale</loc></url>' +
    '<url><loc>https://domovita.by/mogilevskiyi-rayion/houses/sale</loc></url>' +
    '<url><loc>https://domovita.by/mogilevskaya-oblast/area/sale</loc></url>' +
    '</urlset>',
);
check(
  'Domovita: sitemap и слаги городов/районов',
  dvSm.houses.has('mogilev') && dvSm.dacha.has('mogilev') && dvSm.area.has('mogilevskaya-oblast') && !dvSm.area.has('mogilev') &&
    resolveDomovitaAreaSlug(dvSm.houses, mogCity) === 'mogilev' &&
    resolveDomovitaAreaSlug(dvSm.area, mogCity) === null &&
    resolveDomovitaAreaSlug(dvSm.houses, mogDistrict) === 'mogilevskiyi-rayion',
  JSON.stringify({
    cityHouses: resolveDomovitaAreaSlug(dvSm.houses, mogCity),
    cityArea: resolveDomovitaAreaSlug(dvSm.area, mogCity),
    districtHouses: resolveDomovitaAreaSlug(dvSm.houses, mogDistrict),
  }),
);
setDomovitaSitemapForTests(dvSm);
const dvTasksMog = await buildDomovitaTasks({ regions: [4], areas: [mogCity.id] });
setDomovitaSitemapForTests({ houses: new Set(['other-city']), dacha: new Set(['other-city']), area: new Set(['other-city']) });
const dvTasksNone = await buildDomovitaTasks({ regions: [4], areas: [mogCity.id] });
resetDomovitaSitemapCache();
check(
  'Domovita: задачи для города в профиле домов — дома и дачи по городу, без участков',
  dvTasksMog.length === 2 &&
    dvTasksMog.map((t) => t.key).sort().join(',') === 'domovita:dacha:mogilev,domovita:houses:mogilev' &&
    dvTasksMog.every((t) => t.source === 'domovita' && t.region === 4 && typeof t.run === 'function' && !t.key.includes(':area:')) &&
    dvTasksMog.every((t) => t.coverage[0].area === mogCity.id && t.coverage[0].category === t.category),
  JSON.stringify(dvTasksMog.map((t) => ({ key: t.key, cov: t.coverage }))),
);
// Профиль участков: для города Могилев на Domovita нет страницы участков — берётся страница области
// (карточки «Могилевский р-н» имеют area_code=154 и в город Могилев не попадают — это нормально).
const dvSmLand = parseDomovitaSitemap(
  '<urlset>' +
    '<url><loc>https://domovita.by/mogilevskaya-oblast/area/sale</loc></url>' +
    '<url><loc>https://domovita.by/mogilevskiyi-rayion/area/sale</loc></url>' +
    '</urlset>',
);
// Профиль участков проверяется отдельным процессом (KUFAR_PROFILE=land): в профиле домов
// buildDomovitaTasks создаёт только задачи houses/dacha, а участки — только в профиле land.
const landDvRun = spawnSync(
  process.execPath,
  [
    '--disable-warning=ExperimentalWarning',
    '--input-type=module',
    '-e',
    `import { buildDomovitaTasks, setDomovitaSitemapForTests } from ${JSON.stringify(new URL('../src/domovita.js', import.meta.url).href)};
setDomovitaSitemapForTests({ area: new Set(${JSON.stringify([...dvSmLand.area])}) });
const tasks = await buildDomovitaTasks({ regions: [4], areas: [${mogCity.id}] });
console.log(JSON.stringify({ count: tasks.length, key: tasks[0]?.key, path: tasks[0]?.path, category: tasks[0]?.category, coverage: tasks[0]?.coverage, warnings: tasks.warnings || [] }));`,
  ],
  { env: { ...process.env, KUFAR_PROFILE: 'land' }, encoding: 'utf8' },
);
let landDvOut = {};
try {
  landDvOut = JSON.parse((landDvRun.stdout || '').trim().split('\n').pop() || '{}');
} catch {
  landDvOut = {};
}
setDomovitaSitemapForTests(dvSm);
check(
  'Domovita: в профиле участков город без своей страницы — одна задача по области с полным покрытием области',
  landDvRun.status === 0 && landDvOut.count === 1 &&
    landDvOut.key === 'domovita:area:mogilevskaya-oblast' && landDvOut.path === '/mogilevskaya-oblast/area/sale' &&
    landDvOut.category === 'area' && Array.isArray(landDvOut.coverage) && landDvOut.coverage.length === 1 &&
    landDvOut.coverage[0].region === 4 && landDvOut.coverage[0].area === null && landDvOut.warnings.length === 0,
  JSON.stringify({ status: landDvRun.status, out: landDvOut, err: String(landDvRun.stderr || '').slice(0, 300) }),
);
check(
  'Domovita: если страниц нет — задач нет, но предупреждения сохраняются',
  Array.isArray(dvTasksNone) && dvTasksNone.length === 0 && Array.isArray(dvTasksNone.warnings) && dvTasksNone.warnings.length === 2,
  JSON.stringify(dvTasksNone.warnings),
);

// --- 2. Первый скан (Минск) ---------------------------------------------------
console.log('\n2. Первый скан (регион Минск, реальные данные Kufar)');
const db = getDb();
const defSettings = getSettings();
check(
  'по умолчанию выбраны Могилёвская область и город Могилев',
  defSettings.regions.join(',') === '4' && defSettings.areas.join(',') === '13',
  JSON.stringify({ regions: defSettings.regions, areas: defSettings.areas }),
);
check(
  'сканирование Realt.by, IRR.BY и Domovita.by включено по умолчанию',
  defSettings.scanRealt === true && defSettings.scanIrr === true && defSettings.scanDomovita === true,
  JSON.stringify({ realt: defSettings.scanRealt, irr: defSettings.scanIrr, domovita: defSettings.scanDomovita }),
);
// В основном сценарии отключаем внешние площадки: проверяем логику Kufar-скана на ~300 объявлениях Минска,
// а Realt.by, irr.by, domovita.by и дубли проверяем отдельными блоками ниже.
saveSettings({ regions: [7], scanIntervalMin: 60, scanRealt: false, scanIrr: false, scanDomovita: false });
check(
  'настройки «Сканировать Realt.by / irr.by / domovita.by» сохраняются и выключаются',
  getSettings().scanRealt === false && getSettings().scanIrr === false && getSettings().scanDomovita === false,
);
check('при смене области чужие города/районы сбрасываются (вся область)', getSettings().areas.length === 0);
const scan1 = await runScan({ trigger: 'cli' });
check('скан успешен', scan1.ok, JSON.stringify(scan1));
check('найдено объявлений > 20', scan1.fetched > 20, `fetched=${scan1.fetched}`);
check('все объявления новые при первом скане', scan1.new === scan1.fetched, `new=${scan1.new}`);
const active1 = db.prepare("SELECT COUNT(*) AS c FROM listings WHERE status='active' AND region_code=7").get().c;
check('активные сохранены в БД', active1 === scan1.fetched, `${active1} vs ${scan1.fetched}`);
const priceRange = db
  .prepare("SELECT MIN(price_usd) AS mn, MAX(price_usd) AS mx FROM listings WHERE status='active' AND region_code=7 AND price_usd > 0")
  .get();
check(
  'реальные цены в долларах (не в центах)',
  priceRange.mx > 1000 && priceRange.mx < 20000000 && priceRange.mn >= 100,
  JSON.stringify(priceRange),
);

const snaps1 = db.prepare("SELECT COUNT(*) AS c FROM market_snapshots WHERE scope='rgn:7'").get().c;
check('снапшоты рынка созданы (all + типы)', snaps1 >= 1, `snapshots=${snaps1}`);

// --- 3. Второй скан с искусственными изменениями ------------------------------
console.log('\n3. Второй скан: изменение цены, снятие, возврат в продажу');
const real = db
  .prepare("SELECT ad_id, price_usd, price_byn FROM listings WHERE status='active' AND region_code=7 AND price_usd > 0 AND house_type_code != '' ORDER BY ad_id LIMIT 2")
  .all();
check('есть два реальных объявления для теста', real.length === 2);
const adA = real[0]; // ему поднимем цену в БД → скан должен зафиксировать снижение
const adB = real[1]; // его пометим снятым → скан должен зафиксировать возврат

db.prepare('UPDATE listings SET price_usd = ?, price_byn = ? WHERE ad_id = ?').run(
  adA.price_usd + 10000,
  adA.price_byn + 30000,
  adA.ad_id,
);
db.prepare("UPDATE listings SET status='removed', removed_at=? WHERE ad_id = ?").run(new Date().toISOString(), adB.ad_id);
// Фейковое объявление, которого нет на Kufar → должно стать «снятым»
const FAKE_ID = 999999999901;
db.prepare(
  `INSERT INTO listings (ad_id, subject, url, house_type, house_type_code, price_byn, price_usd, initial_price_byn, initial_price_usd, region, region_code, district, first_seen, last_seen, status, params_json)
   VALUES (?, 'Фейковый дом для теста', 'https://re.kufar.by/vi/999999999901', 'Дом', '1', 300000, 100000, 300000, 100000, 'Минск', 7, '0', ?, ?, 'active', '[]')`,
).run(FAKE_ID, new Date().toISOString(), new Date().toISOString());

const scan2 = await runScan({ trigger: 'cli' });
check('второй скан успешен', scan2.ok, JSON.stringify(scan2));
check('зафиксировано изменение цены', scan2.changed >= 1, `changed=${scan2.changed}`);
check('зафиксировано возвращение в продажу', scan2.reappeared >= 1, `reappeared=${scan2.reappeared}`);
check('фейковое объявление снято', scan2.removed === 1, `removed=${scan2.removed}`);

const evA = db.prepare("SELECT * FROM events WHERE ad_id = ? AND type = 'price_down'").get(adA.ad_id);
check('событие price_down для adA', !!evA && evA.old_price_usd === adA.price_usd + 10000 && evA.new_price_usd === adA.price_usd, JSON.stringify(evA));
const histA = db.prepare('SELECT * FROM price_history WHERE ad_id = ? ORDER BY ts').all(adA.ad_id);
check('история цены adA содержит 2 точки', histA.length === 2 && histA[1].price_usd === adA.price_usd, `points=${histA.length}`);
const rowA = db.prepare('SELECT * FROM listings WHERE ad_id = ?').get(adA.ad_id);
check('changes_count и last_change_at обновлены', rowA.changes_count === 1 && !!rowA.last_change_at);
const evB = db.prepare("SELECT * FROM events WHERE ad_id = ? AND type = 'reappeared'").get(adB.ad_id);
check('событие reappeared для adB', !!evB);
check('adB снова активен', db.prepare('SELECT status FROM listings WHERE ad_id = ?').get(adB.ad_id).status === 'active');
check('фейковое объявление помечено removed', db.prepare('SELECT status FROM listings WHERE ad_id = ?').get(FAKE_ID).status === 'removed');
check('событие removed для фейка', !!db.prepare("SELECT 1 AS x FROM events WHERE ad_id = ? AND type = 'removed'").get(FAKE_ID));
const snaps = db.prepare("SELECT * FROM market_snapshots WHERE scope='all' AND house_type='' ORDER BY ts").all();
check('снапшоты рынка накоплены (2 скана)', snaps.length >= 2, `n=${snaps.length}`);
check('медиана рынка посчитана', snaps.at(-1).median_usd > 0 && snaps.at(-1).median_usd_m2 > 0);

// --- 4. HTTP-сервер и API -----------------------------------------------------
console.log('\n4. HTTP-сервер и API');
// Подменяем интервал, чтобы планировщик не запустил автоскан во время проверок
saveSettings({ scanIntervalMin: 1440 });
const server = startServer();
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${PORT}`;
const j = async (url, opts) => {
  const res = await fetch(base + url, opts);
  return { status: res.status, body: await res.json() };
};
const jsonHeaders = { 'Content-Type': 'application/json' };

try {
  const idx = await fetch(base + '/');
  const idxHtml = await idx.text();
  check('главная страница отдаётся', idx.status === 200 && idxHtml.includes('Kufar Дом Трекер'));
  check(
    'переключатель профилей в шапке: активны «Дома», ссылка на «Участки» (порт 3790)',
    idxHtml.includes('id="profile-switch"') && idxHtml.includes('profile-switch-item active') &&
      idxHtml.includes('data-switch-key="land"') && idxHtml.includes('http://127.0.0.1:3790/') &&
      idxHtml.includes('Участки') && !idxHtml.includes('%PROFILE_'),
    idxHtml.slice(idxHtml.indexOf('profile-switch') - 30, idxHtml.indexOf('profile-switch') + 420),
  );
  const other = await j('/api/other-status');
  check(
    'GET /api/other-status: второй трекер — участки',
    other.status === 200 && other.body.key === 'land' && other.body.title === 'Kufar Участки Трекер' &&
      other.body.exe === 'KufarUchastki.exe' && other.body.url === 'http://127.0.0.1:3790/' &&
      typeof other.body.running === 'boolean',
    JSON.stringify(other.body),
  );
  const js = await fetch(base + '/app.js');
  const appJsSrc = await js.text();
  check('app.js отдаётся', js.status === 200 && appJsSrc.includes('initProfileSwitch') && appJsSrc.includes('/api/other-status'));
  check(
    'интерфейс: площадки IRR.BY и Domovita.by, фильтры и настройки сканирования',
    appJsSrc.includes("irr: 'IRR.BY'") && appJsSrc.includes("domovita: 'Domovita.by'") &&
      appJsSrc.includes("['kufar', 'realt', 'irr', 'domovita']") &&
      appJsSrc.includes('scanIrr') && appJsSrc.includes('scanDomovita') &&
      appJsSrc.includes('removedIrr') && appJsSrc.includes('removedDomovita'),
  );
  const css = await fetch(base + '/styles.css');
  const cssSrc = await css.text();
  check('styles.css отдаётся', css.status === 200 && cssSrc.includes('.profile-switch'));

  const st = await j('/api/state');
  check('GET /api/state', st.status === 200 && st.body.counts.active === scan1.fetched);
  check('в state есть регионы и типы', st.body.regions.length === 7 && st.body.houseTypes.length === 6);

  const list = await j('/api/listings?limit=300');
  check('GET /api/listings', list.status === 200 && list.body.total === scan1.fetched && list.body.items.length === scan1.fetched);
  const itemA = list.body.items.find((x) => x.ad_id === adA.ad_id);
  check('в списке есть вычисленные поля', itemA && 'change_usd' in itemA && 'price_per_m2_usd' in itemA && itemA.is_favorite === false);
  check('params_json не отдаётся в списке', itemA && !('params_json' in itemA));

  const changed = await j('/api/listings?changed=1&limit=200');
  check('фильтр «меняли цену»', changed.status === 200 && changed.body.items.some((x) => x.ad_id === adA.ad_id));
  const q = await j('/api/listings?status=all&q=' + encodeURIComponent('фейковый'));
  check('поиск по тексту', q.body.total === 1 && q.body.items[0].ad_id === FAKE_ID);
  const removedList = await j('/api/listings?status=removed');
  check('фильтр по снятым', removedList.body.items.some((x) => x.ad_id === FAKE_ID));
  const sorted = await j('/api/listings?sort=price_asc&limit=500');
  const pricesSorted = sorted.body.items.map((x) => x.price_usd ?? Infinity);
  check('сортировка по цене', pricesSorted.every((v, i) => i === 0 || pricesSorted[i - 1] <= v));

  // фильтры из настроек
  await j('/api/settings', { method: 'PUT', headers: jsonHeaders, body: JSON.stringify({ priceMaxUsd: 1, regions: [7] }) });
  const filtered = await j('/api/listings?limit=200');
  check('локальный фильтр цены применяется', filtered.body.total === 0 && filtered.body.filtersActive === true);
  const noFilters = await j('/api/listings?limit=200&nofilters=1');
  check('nofilters=1 игнорирует фильтры', noFilters.body.total === scan1.fetched);
  await j('/api/settings', { method: 'PUT', headers: jsonHeaders, body: JSON.stringify({ priceMaxUsd: null }) });

  const det = await j('/api/listings/' + adA.ad_id);
  check('GET /api/listings/:id', det.status === 200 && det.body.listing.ad_id === adA.ad_id);
  check('детали: история из 2 точек', det.body.history.length === 2);
  check('детали: события и параметры', det.body.events.length >= 1 && Array.isArray(det.body.params) && det.body.params.length > 0);
  const det404 = await j('/api/listings/1');
  check('несуществующее объявление → 404', det404.status === 404);

  const fav = await j('/api/favorites/' + adA.ad_id, { method: 'POST' });
  check('POST /api/favorites/:id', fav.status === 200 && fav.body.is_favorite === true);
  const favList = await j('/api/listings?favorites=1');
  check('избранное возвращается', favList.body.total === 1 && favList.body.items[0].ad_id === adA.ad_id && favList.body.items[0].is_favorite === true);
  const unfav = await j('/api/favorites/' + adA.ad_id, { method: 'DELETE' });
  check('DELETE /api/favorites/:id', unfav.status === 200 && unfav.body.is_favorite === false);

  const ev = await j('/api/events?limit=50');
  check('GET /api/events', ev.status === 200 && ev.body.items.some((e) => e.ad_id === FAKE_ID && e.type === 'removed'));
  const evDown = await j('/api/events?types=price_down&limit=50');
  check('события фильтруются по типу', evDown.body.items.length >= 1 && evDown.body.items.every((e) => e.type === 'price_down'));

  const sum = await j('/api/market/summary?scope=all');
  check('GET /api/market/summary', sum.status === 200 && sum.body.overall.count === scan1.fetched && sum.body.overall.median_usd > 0);
  check('разбивка по типам домов', sum.body.breakdown.length >= 1 && sum.body.breakdown[0].count > 0);
  check(
    'сводка: счётчики по площадкам (Kufar, Realt.by, IRR.BY, Domovita.by, дубли, всего, снято / продано)',
    sum.body.sources &&
      sum.body.sources.kufar + sum.body.sources.realt + sum.body.sources.irr + sum.body.sources.domovita === sum.body.sources.total &&
      sum.body.sources.total === sum.body.overall.count &&
      sum.body.sources.irr === 0 && sum.body.sources.domovita === 0 &&
      sum.body.sources.duplicates === 0 &&
      sum.body.sources.removed === 1 &&
      sum.body.sources.removedKufar === 1 &&
      sum.body.sources.removedRealt === 0 &&
      sum.body.sources.removedIrr === 0 && sum.body.sources.removedDomovita === 0,
    JSON.stringify(sum.body.sources),
  );
  const sumRem = await j('/api/market/summary?scope=rgn:7');
  check(
    'сводка по области: снятые / проданные учтены отдельно по площадкам',
    sumRem.body.sources && sumRem.body.sources.removed === 1 && sumRem.body.sources.removedKufar === 1 && sumRem.body.sources.removedRealt === 0 &&
      sumRem.body.sources.removedIrr === 0 && sumRem.body.sources.removedDomovita === 0,
    JSON.stringify(sumRem.body.sources),
  );
  const series = await j('/api/market/series?scope=rgn:7');
  check('GET /api/market/series', series.status === 200 && series.body.points.length >= 1 && series.body.points[0].median_usd_m2 > 0);
  const badSeries = await j('/api/market/series?scope=hack');
  check('некорректный scope → 400', badSeries.status === 400);

  const bad = await j('/api/settings', { method: 'PUT', headers: jsonHeaders, body: JSON.stringify({ regions: [] }) });
  check('пустые регионы отклоняются', bad.status === 400);
  const bad2 = await j('/api/settings', { method: 'PUT', headers: jsonHeaders, body: JSON.stringify({ priceMinUsd: 200000, priceMaxUsd: 100000 }) });
  check('min > max отклоняется', bad2.status === 400);
  const bad3 = await j('/api/settings', { method: 'PUT', headers: jsonHeaders, body: JSON.stringify({ scanIntervalMin: 1 }) });
  check('слишком малый интервал отклоняется', bad3.status === 400);
  const badArea = await j('/api/settings', { method: 'PUT', headers: jsonHeaders, body: JSON.stringify({ regions: [7], areas: [13] }) });
  check('город другой области отклоняется', badArea.status === 400);
  const badArea2 = await j('/api/settings', { method: 'PUT', headers: jsonHeaders, body: JSON.stringify({ areas: [999999] }) });
  check('несуществующий город/район отклоняется', badArea2.status === 400);
  const badFlag = await j('/api/settings', { method: 'PUT', headers: jsonHeaders, body: JSON.stringify({ scanIrr: 'yes' }) });
  check('некорректный флаг scanIrr отклоняется', badFlag.status === 400);
  const badFlag2 = await j('/api/settings', { method: 'PUT', headers: jsonHeaders, body: JSON.stringify({ scanDomovita: 1 }) });
  check('некорректный флаг scanDomovita отклоняется', badFlag2.status === 400);
  const good = await j('/api/settings', { method: 'PUT', headers: jsonHeaders, body: JSON.stringify({ houseTypes: ['1', '5'], sizeMin: 50, sizeMax: 300, notify: { priceDown: false } }) });
  check('настройки сохраняются', good.status === 200 && good.body.settings.houseTypes.join(',') === '1,5' && good.body.settings.sizeMin === 50 && good.body.settings.notify.priceDown === false);
  check('merge notify сохраняет остальные флаги', good.body.settings.notify.new === true);
  const filtered2 = await j('/api/listings?limit=500');
  check('фильтр по типу дома применяется', filtered2.body.items.every((x) => ['1', '5'].includes(String(x.house_type_code))) && filtered2.body.filtersActive === true);

  const tg = await j('/api/test-telegram', { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ token: '', chatId: '' }) });
  check('test-telegram без настроек → ok:false', tg.status === 200 && tg.body.ok === false && !!tg.body.error);

  const st2 = await j('/api/state');
  check('счётчики избранного/снятых в state', st2.body.counts.removed === 1 && st2.body.counts.favorites === 0);
  check(
    'счётчики по площадкам в state: Kufar + Realt.by + IRR.BY + Domovita.by = всего, снятые по площадкам',
    st2.body.counts.kufar + st2.body.counts.realt + st2.body.counts.irr + st2.body.counts.domovita === st2.body.counts.active &&
      st2.body.counts.kufar === st2.body.counts.active && st2.body.counts.realt === 0 &&
      st2.body.counts.irr === 0 && st2.body.counts.domovita === 0 &&
      st2.body.counts.removedKufar === 1 && st2.body.counts.removedRealt === 0 &&
      st2.body.counts.removedIrr === 0 && st2.body.counts.removedDomovita === 0 && st2.body.counts.duplicates === 0,
    JSON.stringify(st2.body.counts),
  );
  check('в state есть справочник городов/районов', st2.body.areasByRegion && st2.body.areasByRegion[4].length > 20);
  check('подпись географии в state', String(st2.body.geographyLabel).includes('Минск'));

  // --- 5. География: Могилёвская область + город Могилев ---------------------
  console.log('\n5. Выбор области и города: Могилёвская область + Могилев');
  const geo = await j('/api/settings', {
    method: 'PUT',
    headers: jsonHeaders,
    body: JSON.stringify({ regions: [4], areas: [13], houseTypes: [], sizeMin: null, sizeMax: null }),
  });
  check('настройки географии сохраняются', geo.status === 200 && geo.body.settings.regions.join(',') === '4' && geo.body.settings.areas.join(',') === '13');
  const stGeo = await j('/api/state');
  check('география в state: Могилёвская область · Могилев', stGeo.body.geographyLabel === 'Могилёвская область · Могилев', stGeo.body.geographyLabel);
  check('объявления из Минска скрыты из счётчиков', stGeo.body.counts.active === 0 && stGeo.body.counts.favorites === 0);
  const listGeo0 = await j('/api/listings?limit=50');
  check('список учитывает географию', listGeo0.body.total === 0 && listGeo0.body.geographyLabel === 'Могилёвская область · Могилев');
  const listGeoNoFilters = await j('/api/listings?limit=50&nofilters=1');
  check('nofilters не отключает географию', listGeoNoFilters.body.total === 0);
  const evGeo0 = await j('/api/events?limit=50');
  check('события учитывают географию', evGeo0.body.total === 0);
  const sumGeo0 = await j('/api/market/summary?scope=all');
  check('сводка рынка: область + город', sumGeo0.body.overall.count === 0 && sumGeo0.body.scopes.some((s) => s.key === 'ar:13'));
  const badScope = await j('/api/market/summary?scope=ar:999999');
  check('неизвестный ar-scope → 400', badScope.status === 400);
  const notifSettings = getSettings();
  const evLike = { house_type_code: '1', price_usd: 1000, size_m2: 100, plot_sotki: 10 };
  check(
    'фильтр уведомлений: событие в выбранной географии проходит',
    matchesSettingsFilters({ ...evLike, region_code: 4, area_code: 13 }, notifSettings) === true &&
      matchesSettingsFilters({ ...evLike, region_code: 4, area_code: 154 }, notifSettings) === false &&
      matchesSettingsFilters({ ...evLike, region_code: 7, area_code: 22 }, notifSettings) === false,
  );

  const scan3 = await runScan({ trigger: 'cli' });
  check('скан по городу Могилев успешен', scan3.ok, JSON.stringify(scan3));
  check('сканировался только город (не вся область)', scan3.fetched > 20 && scan3.fetched < 500, `fetched=${scan3.fetched}`);
  const cityRows = db.prepare("SELECT COUNT(*) AS c FROM listings WHERE status='active' AND region_code=4 AND area_code=13").get().c;
  check('все активные Могилёва сохранены с area_code=13', cityRows === scan3.fetched, `${cityRows} vs ${scan3.fetched}`);
  const otherRegionActive = db.prepare("SELECT COUNT(*) AS c FROM listings WHERE status='active' AND region_code=7").get().c;
  check('объявления других областей не тронуты', otherRegionActive === scan1.fetched, `${otherRegionActive} vs ${scan1.fetched}`);

  const listGeo = await j('/api/listings?limit=300');
  check(
    'список показывает город Могилев',
    listGeo.body.total === scan3.fetched && listGeo.body.items.length === scan3.fetched,
    `total=${listGeo.body.total} items=${listGeo.body.items.length} fetched=${scan3.fetched} filters="${listGeo.body.filtersDescription}"`,
  );
  check('в списке только Могилёв', listGeo.body.items.every((x) => x.region_code === 4 && x.area_code === 13 && x.district === 'Могилев'));
  const stGeo2 = await j('/api/state');
  check(
    'счётчики после скана: Могилев',
    stGeo2.body.counts.active === scan3.fetched && stGeo2.body.counts.totalInDb === scan1.fetched + scan3.fetched + 1,
    `active=${stGeo2.body.counts.active} fetched=${scan3.fetched} totalInDb=${stGeo2.body.counts.totalInDb}`,
  );
  const sumGeo = await j('/api/market/summary?scope=all');
  check('сводка рынка после скана', sumGeo.body.overall.count === scan3.fetched && sumGeo.body.overall.median_usd > 0);
  check(
    'scopes: «всё отслеживаемое» и город ar:13',
    sumGeo.body.scopes.length === 2 && sumGeo.body.scopes[0].key === 'all' && sumGeo.body.scopes[1].key === 'ar:13',
    JSON.stringify(sumGeo.body.scopes),
  );
  const sumAr = await j('/api/market/summary?scope=ar:13');
  check('сводка по городу ar:13', sumAr.body.overall.count === scan3.fetched);
  const evGeo = await j('/api/events?limit=300');
  check('лента событий — только Могилёв', evGeo.body.total > 0 && evGeo.body.items.every((e) => e.region_code === 4));
  const serAr = await j('/api/market/series?scope=ar:13');
  check('ряд динамики по городу сохранён', serAr.body.points.length === 1 && serAr.body.points[0].active_count === scan3.fetched);
  const serAll = await j('/api/market/series?scope=all');
  check('ряд «all» не смешивает старую и новую географию', serAll.body.points.length === 1 && serAll.body.points[0].active_count === scan3.fetched);
  // Избранное из другой области не пропадает при смене географии
  await j('/api/favorites/' + adA.ad_id, { method: 'POST' });
  const favs = await j('/api/listings?favorites=1');
  check('избранное из другой области остаётся доступным', favs.body.total === 1 && favs.body.items[0].ad_id === adA.ad_id && favs.body.items[0].region_code === 7);
  await j('/api/favorites/' + adA.ad_id, { method: 'DELETE' });

  // --- 6. Очистка базы по областям -------------------------------------------
  console.log('\n6. Очистка базы по областям');
  const dbStats = await j('/api/db/stats');
  const reg7 = dbStats.body.regions.find((r) => r.code === 7);
  const reg4 = dbStats.body.regions.find((r) => r.code === 4);
  check(
    'GET /api/db/stats: есть обе области',
    dbStats.status === 200 && reg7.listings === scan1.fetched + 1 && reg4.listings === scan3.fetched && reg4.current === true,
    JSON.stringify({ reg7, reg4 }),
  );
  check(
    'сведения о размере базы',
    dbStats.body.sizes.total > 0 && dbStats.body.totalListings === scan1.fetched + 1 + scan3.fetched,
    JSON.stringify(dbStats.body.sizes),
  );
  check(
    'оценка занимаемого места по областям',
    reg7.bytes > 0 && reg4.bytes > 0 && reg7.bytes + reg4.bytes <= dbStats.body.sizes.total,
    JSON.stringify({ reg7: reg7.bytes, reg4: reg4.bytes, total: dbStats.body.sizes.total }),
  );
  const badPurge1 = await j('/api/db/purge', { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ regions: [] }) });
  check('очистка без областей отклоняется', badPurge1.status === 400);
  const badPurge2 = await j('/api/db/purge', { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ regions: [999] }) });
  check('очистка с неизвестной областью отклоняется', badPurge2.status === 400);
  const purge = await j('/api/db/purge', { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ regions: [7] }) });
  check(
    'POST /api/db/purge удаляет выбранную область',
    purge.status === 200 && purge.body.ok && purge.body.deleted.listings === scan1.fetched + 1,
    JSON.stringify(purge.body),
  );
  check(
    'удалены связанные события/история/снимки Минска',
    purge.body.deleted.events > 0 && purge.body.deleted.history > 0 && purge.body.deleted.snapshots > 0,
    JSON.stringify(purge.body.deleted),
  );
  check('размер базы после очистки не больше', purge.body.sizeAfter <= purge.body.sizeBefore, `${purge.body.sizeBefore} -> ${purge.body.sizeAfter}`);
  const afterRows7 = db.prepare('SELECT COUNT(*) AS c FROM listings WHERE region_code = 7').get().c;
  const afterRows4 = db.prepare('SELECT COUNT(*) AS c FROM listings WHERE region_code = 4').get().c;
  const orphanEvents = db.prepare('SELECT COUNT(*) AS c FROM events e LEFT JOIN listings l ON l.ad_id = e.ad_id WHERE l.ad_id IS NULL').get().c;
  const orphanHistory = db.prepare('SELECT COUNT(*) AS c FROM price_history h LEFT JOIN listings l ON l.ad_id = h.ad_id WHERE l.ad_id IS NULL').get().c;
  const snap7 = db.prepare("SELECT COUNT(*) AS c FROM market_snapshots WHERE scope IN ('rgn:7')").get().c;
  check('данные Минска удалены, Могилёв на месте', afterRows7 === 0 && afterRows4 === scan3.fetched, `r7=${afterRows7} r4=${afterRows4}`);
  check(
    'не осталось осиротевших событий/истории и снимков Минска',
    orphanEvents === 0 && orphanHistory === 0 && snap7 === 0,
    `events=${orphanEvents} history=${orphanHistory} snaps=${snap7}`,
  );
  const stAfterPurge = await j('/api/state');
  check(
    'state после очистки: только Могилёв',
    stAfterPurge.body.counts.totalInDb === scan3.fetched && stAfterPurge.body.counts.active === scan3.fetched && stAfterPurge.body.counts.removed === 0,
    JSON.stringify(stAfterPurge.body.counts),
  );
  const listAfterPurge = await j('/api/listings?limit=300');
  check('список после очистки работает', listAfterPurge.body.total === scan3.fetched);
  const sumAfterPurge = await j('/api/market/summary?scope=all');
  check('сводка после очистки работает', sumAfterPurge.body.overall.count === scan3.fetched);
  const dbStats2 = await j('/api/db/stats');
  check(
    'stats после очистки: Минска нет',
    dbStats2.body.regions.find((r) => r.code === 7).listings === 0 && dbStats2.body.totalListings === scan3.fetched,
  );

  // --- 7. Realt.by: привязанный дубль, события, карточка Realt ------------------
  console.log('\n7. Realt.by: дубли, события, карточка Realt');
  const target = db
    .prepare("SELECT ad_id, price_usd, price_byn, size_m2, plot_sotki FROM listings WHERE region_code = 4 AND status = 'active' AND price_usd > 25000 ORDER BY ad_id LIMIT 1")
    .get();
  check('есть объявление Kufar для привязки дубля', !!target);
  const realtCode = 2563747;
  const realtUrl = `https://realt.by/mogilev-region/sale-cottages/object/${realtCode}/`;
  const realtsNow = new Date().toISOString();
  db.prepare(
    `INSERT INTO listing_sources (listing_id, source, source_id, url, subject, category, house_type, house_type_code,
        price_native, currency, initial_price_native, price_byn, price_usd, initial_price_byn, initial_price_usd,
        region, region_code, area_code, district, address, size_m2, plot_sotki, list_time, first_seen, last_seen, status,
        changes_count, params_json, match_score, match_dist, match_meta)
     VALUES (?, 'realt', ?, ?, 'Дом в Подбелье (Realt)', '11', 'Дом', '1',
        20000, 'USD', 25000, 60486, 20000, 75650, 25000, 'Могилёвская область', 4, 13, 'Могилев', 'Подбелье', ?, ?,
        '2026-11-20T10:00:00Z', ?, ?, 'active', 1, '[]', 1.7, 12, 'расстояние 12 м, описание 90%')`,
  ).run(target.ad_id, realtCode, realtUrl, target.size_m2, target.plot_sotki, realtsNow, realtsNow);
  db.prepare("INSERT INTO price_history (ad_id, ts, price_byn, price_usd, source, source_id) VALUES (?, ?, 75650, 25000, 'realt', ?)").run(
    target.ad_id,
    realtsNow,
    realtCode,
  );
  db.prepare(
    `INSERT INTO events (ts, type, ad_id, old_price_usd, new_price_usd, old_price_byn, new_price_byn, message, notified, source, source_id, currency, old_price_native, new_price_native)
     VALUES (?, 'price_down', ?, 25000, 20000, 75650, 60486, 'На Realt.by цена снижена: 25 000 $ → 20 000 $ (−20.0%)', 1, 'realt', ?, 'USD', 25000, 20000)`,
  ).run(realtsNow, target.ad_id, realtCode);

  const expectCheaper = 20000 < target.price_usd;
  const listLinked = await j('/api/listings?limit=300');
  check('дубль не считается отдельной карточкой в списке', listLinked.body.total === scan3.fetched, `total=${listLinked.body.total} fetched=${scan3.fetched}`);
  const itemLinked = listLinked.body.items.find((x) => x.ad_id === target.ad_id);
  const ls = itemLinked?.linked_sources?.[0];
  check(
    'в карточке Kufar есть привязанный Realt.by с ценой и разницей',
    !!ls &&
      ls.source === 'realt' && ls.source_id === realtCode && ls.url === realtUrl && ls.price_native === 20000 && ls.currency === 'USD' &&
      ls.price_differs === true && ls.price_direction === (expectCheaper ? 'cheaper' : 'more_expensive') && ls.is_active === true && ls.days_on_market >= 0,
    JSON.stringify(ls),
  );
  check(
    'разница цен посчитана в долларах от цены Kufar',
    Math.abs(ls.price_diff_usd - (20000 - target.price_usd)) < 0.01,
    JSON.stringify({ diff: ls?.price_diff_usd, base: target.price_usd }),
  );

  const detLinked = await j('/api/listings/' + target.ad_id);
  check(
    'карточка Kufar: дубль в sources с историей и событиями',
    detLinked.body.sources.length === 1 && detLinked.body.sources[0].source === 'realt' && detLinked.body.sources[0].history.length === 1 &&
      detLinked.body.sources[0].events.length === 1 && detLinked.body.sources[0].events[0].type === 'price_down',
    JSON.stringify(detLinked.body.sources.map((s) => ({ src: s.source, h: s.history.length, e: s.events.length }))),
  );
  check(
    'карточка Kufar: событие дубля в общей ленте с ссылкой на Realt.by',
    detLinked.body.events.some((e) => e.source === 'realt' && e.url === realtUrl && e.type === 'price_down'),
    JSON.stringify(detLinked.body.events),
  );
  check('основная история Kufar не смешивается с историей Realt.by', detLinked.body.history.every((h) => h.source === 'kufar'));

  const evRealt = await j('/api/events?types=price_down&limit=100');
  const evLink = evRealt.body.items.find((e) => e.ad_id === target.ad_id && e.source === 'realt');
  check(
    'событие Realt.by в ленте: источник, родная цена, ссылка, процент',
    !!evLink && evLink.url === realtUrl && evLink.currency === 'USD' && evLink.old_price_native === 25000 && evLink.new_price_native === 20000 && evLink.change_pct === -20,
    JSON.stringify(evLink),
  );
  const tgLinked = formatEventsMessage(evLink ? [evLink] : []).replace(/\u00a0/g, ' ');
  check(
    'Telegram: «На Realt.by цена снижена», валюта продавца и ссылка на Realt.by',
    tgLinked.includes('На Realt.by цена снижена') && tgLinked.includes('25 000 $') && tgLinked.includes('20 000 $') && tgLinked.includes(realtUrl),
    tgLinked,
  );
  const stLinked = await j('/api/state');
  check('счётчики дублей в state: withLinked и priceDiff', stLinked.body.counts.withLinked === 1 && stLinked.body.counts.priceDiff === 1, JSON.stringify(stLinked.body.counts));

  // Первичная карточка Realt.by (объявление есть только на Realt.by)
  const realtPrimaryCode = 4092067;
  const realtPrimaryId = realtAdId(realtPrimaryCode);
  const realtPrimaryUrl = `https://realt.by/mogilev-region/sale-cottages/object/${realtPrimaryCode}/`;
  const createdRealt = new Date(Date.now() - 5 * 24 * 3600 * 1000 - 3600 * 1000).toISOString();
  db.prepare(
    `INSERT INTO listings (ad_id, source, source_id, subject, url, category, house_type, house_type_code,
        price_byn, price_usd, price_native, currency, initial_price_byn, initial_price_usd, initial_price_native,
        region, region_code, area_code, district, address, rooms, size_m2, plot_sotki, lat, lon,
        list_time, first_seen, last_seen, status, changes_count, params_json)
     VALUES (?, 'realt', ?, 'Дом в Могилёве на Realt', ?, '11', 'Дом', '1',
        690000, 230000, 210000, 'EUR', 660000, 220000, 200000,
        'Могилёвская область', 4, 13, 'Могилев', 'ул. Тестовая, 1', '', 150, 8, 53.9, 30.33,
        ?, ?, ?, 'active', 1, '[]')`,
  ).run(realtPrimaryId, realtPrimaryCode, realtPrimaryUrl, createdRealt, realtsNow, realtsNow);
  db.prepare(
    "INSERT INTO price_history (ad_id, ts, price_byn, price_usd, source, source_id) VALUES (?, ?, 660000, 220000, 'realt', ?), (?, ?, 690000, 230000, 'realt', ?)",
  ).run(realtPrimaryId, createdRealt, realtPrimaryCode, realtPrimaryId, realtsNow, realtPrimaryCode);
  db.prepare(
    `INSERT INTO events (ts, type, ad_id, old_price_usd, new_price_usd, old_price_byn, new_price_byn, message, notified, source, source_id, currency, old_price_native, new_price_native)
     VALUES (?, 'price_up', ?, 220000, 230000, 660000, 690000, 'На Realt.by цена повышена: 200 000 € → 210 000 € (+5.0%)', 1, 'realt', ?, 'EUR', 200000, 210000)`,
  ).run(realtsNow, realtPrimaryId, realtPrimaryCode);

  const listRealt = await j('/api/listings?limit=300');
  check('карточка Realt.by добавлена в общий список', listRealt.body.total === scan3.fetched + 1, `total=${listRealt.body.total}`);
  const listOnlyKufar = await j('/api/listings?limit=300&source=kufar');
  check(
    'фильтр площадки: только Kufar (включая карточки с дублем)',
    listOnlyKufar.body.total === scan3.fetched && listOnlyKufar.body.items.every((x) => x.source !== 'realt'),
    `total=${listOnlyKufar.body.total}`,
  );
  const listOnlyRealt = await j('/api/listings?limit=300&source=realt');
  check(
    'фильтр площадки: только Realt.by (эксклюзив)',
    listOnlyRealt.body.total === 1 && listOnlyRealt.body.items.length === 1 && listOnlyRealt.body.items[0].ad_id === realtPrimaryId &&
      listOnlyRealt.body.items.every((x) => x.source === 'realt'),
    `total=${listOnlyRealt.body.total}`,
  );
  const listAllSrc = await j('/api/listings?limit=300&source=all');
  check('фильтр площадки: все вместе', listAllSrc.body.total === scan3.fetched + 1, `total=${listAllSrc.body.total}`);
  const itemRealt = listRealt.body.items.find((x) => x.ad_id === realtPrimaryId);
  check(
    'у карточки Realt.by: источник, родная валюта EUR, изменение в евро, срок продажи',
    !!itemRealt &&
      itemRealt.source === 'realt' && itemRealt.source_id === realtPrimaryCode && itemRealt.currency === 'EUR' &&
      itemRealt.price_native === 210000 && itemRealt.change_currency === 'eur' && itemRealt.change_native === 10000 && itemRealt.change_pct === 5 &&
      itemRealt.days_on_market >= 5 && Array.isArray(itemRealt.linked_sources) && itemRealt.linked_sources.length === 0,
    JSON.stringify(itemRealt && { src: itemRealt.source, cur: itemRealt.currency, ch: itemRealt.change_native, chc: itemRealt.change_currency, d: itemRealt.days_on_market }),
  );
  const detRealt = await j('/api/listings/' + realtPrimaryId);
  check(
    'детали карточки Realt.by: история 2 точки, событие со ссылкой Realt.by, sources пуст',
    detRealt.body.listing.source === 'realt' && detRealt.body.history.length === 2 && detRealt.body.sources.length === 0 &&
      detRealt.body.events[0]?.source === 'realt' && detRealt.body.events[0]?.url === realtPrimaryUrl && detRealt.body.events[0]?.currency === 'EUR',
    JSON.stringify({ hist: detRealt.body.history.length, ev: detRealt.body.events[0], sources: detRealt.body.sources.length }),
  );
  const evUp = await j('/api/events?types=price_up&limit=50');
  const evRealtUp = evUp.body.items.find((e) => e.ad_id === realtPrimaryId && e.source === 'realt');
  check(
    'событие повышения цены на Realt.by в ленте',
    !!evRealtUp && evRealtUp.url === realtPrimaryUrl && evRealtUp.currency === 'EUR' && evRealtUp.old_price_native === 200000 &&
      evRealtUp.new_price_native === 210000 && evRealtUp.change_pct === 5,
    JSON.stringify(evRealtUp),
  );
  const tgUp = formatEventsMessage(evRealtUp ? [evRealtUp] : []).replace(/\u00a0/g, ' ');
  check(
    'Telegram: «На Realt.by цена повышена» в евро и ссылка на объект',
    tgUp.includes('На Realt.by цена повышена') && tgUp.includes('200 000 €') && tgUp.includes('210 000 €') && tgUp.includes(realtPrimaryUrl),
    tgUp,
  );
  const stSrc = await j('/api/state');
  check(
    'счётчики по площадкам в state: Kufar, Realt.by (эксклюзив), дубли, всего',
    stSrc.body.counts.kufar === scan3.fetched && stSrc.body.counts.realt === 1 &&
      stSrc.body.counts.kufar + stSrc.body.counts.realt === stSrc.body.counts.active &&
      stSrc.body.counts.duplicates === 1 && stSrc.body.counts.removedKufar === 0 && stSrc.body.counts.removedRealt === 0,
    JSON.stringify(stSrc.body.counts),
  );
  const sumSrc = await j('/api/market/summary?scope=all');
  const ss = sumSrc.body.sources || {};
  check(
    'статистика по площадкам в сводке: Kufar, Realt.by, дубли, всего, снято / продано',
    ss.kufar === scan3.fetched && ss.realt === 1 && ss.total === scan3.fetched + 1 && ss.duplicates === 1 && ss.duplicatesCards === 1 &&
      ss.removed === 0 && ss.removedKufar === 0 && ss.removedRealt === 0,
    JSON.stringify(ss),
  );

  const evKufarNew = await j('/api/events?types=new&limit=5');
  check(
    'у событий Kufar ссылка ведёт на re.kufar.by',
    evKufarNew.body.items.length > 0 && evKufarNew.body.items.every((e) => e.source === 'kufar' && e.url === `https://re.kufar.by/vi/${e.ad_id}`),
    JSON.stringify(evKufarNew.body.items.map((e) => [e.source, e.url])),
  );

  // --- 7b. IRR.BY и Domovita.by: дубль IRR, первичные карточки, фильтры, события ---
  console.log('\n7b. IRR.BY и Domovita.by: дубли, события, карточки');
  const targetIrr = db
    .prepare(
      "SELECT ad_id, price_usd, price_byn, size_m2, plot_sotki FROM listings WHERE region_code = 4 AND status = 'active' AND price_usd > 25000 AND ad_id <> ? ORDER BY ad_id LIMIT 1",
    )
    .get(target.ad_id);
  check('есть второе объявление Kufar для привязки дубля IRR.BY', !!targetIrr);
  const now7b = new Date().toISOString();

  // Привязанный дубль IRR.BY к карточке Kufar (цена в BYN)
  const irrLinkCode = 16135574;
  const irrLinkUrl = `https://irr.by/ads/advert${irrLinkCode}`;
  db.prepare(
    `INSERT INTO listing_sources (listing_id, source, source_id, url, subject, category, house_type, house_type_code,
        price_native, currency, initial_price_native, price_byn, price_usd, initial_price_byn, initial_price_usd,
        region, region_code, area_code, district, address, size_m2, plot_sotki, list_time, first_seen, last_seen, status,
        changes_count, params_json, match_score, match_dist, match_meta)
     VALUES (?, 'irr', ?, ?, 'Дом в Зборске (IRR.BY)', 'houses', 'Дом', '1',
        60000, 'BYN', 66000, 60000, 20000, 66000, 22000, 'Могилёвская область', 4, 13, 'Могилев', 'Зборск', ?, ?,
        '2026-11-18T10:00:00Z', ?, ?, 'active', 1, '[]', 1.6, 15, 'расстояние 15 м, описание 85%')`,
  ).run(targetIrr.ad_id, irrLinkCode, irrLinkUrl, targetIrr.size_m2, targetIrr.plot_sotki, now7b, now7b);
  db.prepare("INSERT INTO price_history (ad_id, ts, price_byn, price_usd, source, source_id) VALUES (?, ?, 60000, 20000, 'irr', ?)").run(
    targetIrr.ad_id,
    now7b,
    irrLinkCode,
  );
  db.prepare(
    `INSERT INTO events (ts, type, ad_id, old_price_usd, new_price_usd, old_price_byn, new_price_byn, message, notified, source, source_id, currency, old_price_native, new_price_native)
     VALUES (?, 'price_down', ?, 22000, 20000, 66000, 60000, 'На IRR.BY цена снижена: 66 000 Br → 60 000 Br (−9.1%)', 1, 'irr', ?, 'BYN', 66000, 60000)`,
  ).run(now7b, targetIrr.ad_id, irrLinkCode);

  // Первичная карточка IRR.BY (объявление есть только на IRR.BY, цена в BYN)
  const irrPrimaryCode = 16130001;
  const irrPrimaryId = irrAdId(irrPrimaryCode);
  const irrPrimaryUrl = `https://irr.by/ads/advert${irrPrimaryCode}`;
  const createdIrr = new Date(Date.now() - 3 * 24 * 3600 * 1000 - 3600 * 1000).toISOString();
  db.prepare(
    `INSERT INTO listings (ad_id, source, source_id, subject, url, category, house_type, house_type_code,
        price_byn, price_usd, price_native, currency, initial_price_byn, initial_price_usd, initial_price_native,
        region, region_code, area_code, district, address, rooms, size_m2, plot_sotki, lat, lon,
        list_time, first_seen, last_seen, status, changes_count, params_json)
     VALUES (?, 'irr', ?, 'Дом в Могилёве на IRR.BY', ?, 'houses', 'Дом', '1',
        160000, 48000, 160000, 'BYN', 200000, 60000, 200000,
        'Могилёвская область', 4, 13, 'Могилев', 'ул. Ирр, 2', '3', 80, 10, 53.89, 30.32,
        ?, ?, ?, 'active', 1, '[]')`,
  ).run(irrPrimaryId, irrPrimaryCode, irrPrimaryUrl, createdIrr, now7b, now7b);
  db.prepare(
    "INSERT INTO price_history (ad_id, ts, price_byn, price_usd, source, source_id) VALUES (?, ?, 200000, 60000, 'irr', ?), (?, ?, 160000, 48000, 'irr', ?)",
  ).run(irrPrimaryId, createdIrr, irrPrimaryCode, irrPrimaryId, now7b, irrPrimaryCode);
  db.prepare(
    `INSERT INTO events (ts, type, ad_id, old_price_usd, new_price_usd, old_price_byn, new_price_byn, message, notified, source, source_id, currency, old_price_native, new_price_native)
     VALUES (?, 'price_down', ?, 60000, 48000, 200000, 160000, 'На IRR.BY цена снижена: 200 000 Br → 160 000 Br (−20.0%)', 1, 'irr', ?, 'BYN', 200000, 160000)`,
  ).run(now7b, irrPrimaryId, irrPrimaryCode);

  // Первичная карточка Domovita.by (родная валюта USD) + события new и price_down
  const dvPrimaryCode = 6640001;
  const dvPrimaryId = domovitaAdId(dvPrimaryCode);
  const dvPrimaryUrl = 'https://domovita.by/mogilev/houses/sale/dom-test';
  const createdDv = new Date(Date.now() - 4 * 24 * 3600 * 1000 - 3600 * 1000).toISOString();
  db.prepare(
    `INSERT INTO listings (ad_id, source, source_id, subject, url, category, house_type, house_type_code,
        price_byn, price_usd, price_native, currency, initial_price_byn, initial_price_usd, initial_price_native,
        region, region_code, area_code, district, address, rooms, size_m2, plot_sotki, lat, lon,
        list_time, first_seen, last_seen, status, changes_count, params_json)
     VALUES (?, 'domovita', ?, 'Дом в Могилёве на Domovita.by', ?, 'houses', 'Дом', '1',
        135000, 45000, 45000, 'USD', 150000, 50000, 50000,
        'Могилёвская область', 4, 13, 'Могилев', 'ул. Домовита, 3', '4', 95, 12, 53.88, 30.31,
        ?, ?, ?, 'active', 1, '[]')`,
  ).run(dvPrimaryId, dvPrimaryCode, dvPrimaryUrl, createdDv, now7b, now7b);
  db.prepare(
    "INSERT INTO price_history (ad_id, ts, price_byn, price_usd, source, source_id) VALUES (?, ?, 150000, 50000, 'domovita', ?), (?, ?, 135000, 45000, 'domovita', ?)",
  ).run(dvPrimaryId, createdDv, dvPrimaryCode, dvPrimaryId, now7b, dvPrimaryCode);
  db.prepare(
    `INSERT INTO events (ts, type, ad_id, old_price_usd, new_price_usd, old_price_byn, new_price_byn, message, notified, source, source_id, currency, old_price_native, new_price_native)
     VALUES (?, 'new', ?, NULL, 50000, NULL, 150000, 'Новое объявление на Domovita.by: Дом в Могилёве на Domovita.by — 50 000 $', 1, 'domovita', ?, 'USD', NULL, 50000)`,
  ).run(now7b, dvPrimaryId, dvPrimaryCode);
  db.prepare(
    `INSERT INTO events (ts, type, ad_id, old_price_usd, new_price_usd, old_price_byn, new_price_byn, message, notified, source, source_id, currency, old_price_native, new_price_native)
     VALUES (?, 'price_down', ?, 50000, 45000, 150000, 135000, 'На Domovita.by цена снижена: 50 000 $ → 45 000 $ (−10.0%)', 1, 'domovita', ?, 'USD', 50000, 45000)`,
  ).run(now7b, dvPrimaryId, dvPrimaryCode);

  const list7b = await j('/api/listings?limit=300');
  check(
    'список: карточки IRR.BY и Domovita.by добавлены, дубли не считаются отдельно',
    list7b.body.total === scan3.fetched + 3,
    `total=${list7b.body.total} fetched=${scan3.fetched}`,
  );
  const listOnlyKufar7b = await j('/api/listings?limit=300&source=kufar');
  check(
    'фильтр площадки: только Kufar не включает карточки IRR.BY и Domovita.by',
    listOnlyKufar7b.body.total === scan3.fetched && listOnlyKufar7b.body.items.every((x) => x.source === 'kufar'),
    `total=${listOnlyKufar7b.body.total}`,
  );
  const listIrr = await j('/api/listings?limit=300&source=irr');
  const itemIrr = listIrr.body.items?.[0];
  check(
    'фильтр площадки: только IRR.BY (эксклюзив)',
    listIrr.body.total === 1 && itemIrr?.ad_id === irrPrimaryId && itemIrr?.source === 'irr' && itemIrr?.source_id === irrPrimaryCode &&
      itemIrr?.currency === 'BYN' && itemIrr?.price_native === 160000 && itemIrr?.change_native === -40000 &&
      itemIrr?.change_currency === 'byn' && itemIrr?.change_pct === -20 && itemIrr?.linked_sources?.length === 0,
    JSON.stringify(itemIrr && { id: itemIrr.ad_id, src: itemIrr.source, cur: itemIrr.currency, ch: itemIrr.change_native, cc: itemIrr.change_currency, pct: itemIrr.change_pct }),
  );
  const listDv = await j('/api/listings?limit=300&source=domovita');
  const itemDv = listDv.body.items?.[0];
  check(
    'фильтр площадки: только Domovita.by (эксклюзив)',
    listDv.body.total === 1 && itemDv?.ad_id === dvPrimaryId && itemDv?.source === 'domovita' && itemDv?.source_id === dvPrimaryCode &&
      itemDv?.currency === 'USD' && itemDv?.price_native === 45000 && itemDv?.change_native === -5000 &&
      itemDv?.change_currency === 'usd' && itemDv?.change_pct === -10 && itemDv?.linked_sources?.length === 0,
    JSON.stringify(itemDv && { id: itemDv.ad_id, src: itemDv.source, cur: itemDv.currency, ch: itemDv.change_native, pct: itemDv.change_pct }),
  );
  const listAll7b = await j('/api/listings?limit=300&source=all');
  check(
    'фильтр площадки: все вместе (Kufar + Realt.by + IRR.BY + Domovita.by)',
    listAll7b.body.total === scan3.fetched + 3,
    `total=${listAll7b.body.total}`,
  );

  const itemLinkedIrr = list7b.body.items.find((x) => x.ad_id === targetIrr.ad_id);
  const lsIrr = itemLinkedIrr?.linked_sources?.find((s) => s.source === 'irr');
  check(
    'в карточке Kufar есть привязанный IRR.BY с ценой в BYN и разницей',
    !!lsIrr && lsIrr.source_id === irrLinkCode && lsIrr.url === irrLinkUrl && lsIrr.price_native === 60000 && lsIrr.currency === 'BYN' &&
      lsIrr.price_usd === 20000 && lsIrr.price_differs === true && lsIrr.price_direction === 'cheaper' && lsIrr.is_active === true &&
      Math.abs(lsIrr.price_diff_usd - (20000 - targetIrr.price_usd)) < 0.01,
    JSON.stringify(lsIrr),
  );
  const detLinkedIrr = await j('/api/listings/' + targetIrr.ad_id);
  const srcIrr = detLinkedIrr.body.sources?.find((s) => s.source === 'irr');
  check(
    'карточка Kufar: дубль IRR.BY с историей и событием, ссылка на IRR.BY',
    !!srcIrr && srcIrr.history.length === 1 && srcIrr.events.length === 1 && srcIrr.events[0].type === 'price_down' &&
      srcIrr.events[0].url === irrLinkUrl &&
      detLinkedIrr.body.events.some((e) => e.source === 'irr' && e.url === irrLinkUrl && e.type === 'price_down'),
    JSON.stringify(srcIrr && { h: srcIrr.history.length, ev: srcIrr.events }),
  );

  const detIrr = await j('/api/listings/' + irrPrimaryId);
  check(
    'детали карточки IRR.BY: история 2 точки, событие со ссылкой IRR.BY, sources пуст',
    detIrr.body.listing.source === 'irr' && detIrr.body.history.length === 2 && detIrr.body.sources.length === 0 &&
      detIrr.body.events[0]?.source === 'irr' && detIrr.body.events[0]?.url === irrPrimaryUrl && detIrr.body.events[0]?.currency === 'BYN',
    JSON.stringify({ hist: detIrr.body.history.length, ev: detIrr.body.events[0], sources: detIrr.body.sources.length }),
  );
  const detDv = await j('/api/listings/' + dvPrimaryId);
  check(
    'детали карточки Domovita.by: история 2 точки, события new/price_down со ссылкой Domovita.by, sources пуст',
    detDv.body.listing.source === 'domovita' && detDv.body.history.length === 2 && detDv.body.sources.length === 0 &&
      detDv.body.events.some((e) => e.type === 'new' && e.source === 'domovita' && e.url === dvPrimaryUrl) &&
      detDv.body.events.some((e) => e.type === 'price_down' && e.source === 'domovita' && e.url === dvPrimaryUrl && e.currency === 'USD'),
    JSON.stringify({ hist: detDv.body.history.length, ev: detDv.body.events.map((e) => [e.type, e.source, e.url]), sources: detDv.body.sources.length }),
  );

  const evDown7b = await j('/api/events?types=price_down&limit=100');
  const evIrrLink = evDown7b.body.items.find((e) => e.ad_id === targetIrr.ad_id && e.source === 'irr');
  check(
    'событие IRR.BY (дубль) в ленте: источник, родная цена BYN, ссылка, процент',
    !!evIrrLink && evIrrLink.url === irrLinkUrl && evIrrLink.currency === 'BYN' && evIrrLink.old_price_native === 66000 &&
      evIrrLink.new_price_native === 60000 && evIrrLink.change_pct === -9.1,
    JSON.stringify(evIrrLink),
  );
  const evIrrPrimary = evDown7b.body.items.find((e) => e.ad_id === irrPrimaryId && e.source === 'irr');
  check(
    'событие IRR.BY (своя карточка) в ленте: BYN, ссылка IRR.BY, −20%',
    !!evIrrPrimary && evIrrPrimary.url === irrPrimaryUrl && evIrrPrimary.currency === 'BYN' && evIrrPrimary.old_price_native === 200000 &&
      evIrrPrimary.new_price_native === 160000 && evIrrPrimary.change_pct === -20,
    JSON.stringify(evIrrPrimary),
  );
  const evDvDown = evDown7b.body.items.find((e) => e.ad_id === dvPrimaryId && e.source === 'domovita');
  check(
    'событие Domovita.by (price_down) в ленте: USD, ссылка Domovita.by, −10%',
    !!evDvDown && evDvDown.url === dvPrimaryUrl && evDvDown.currency === 'USD' && evDvDown.old_price_native === 50000 &&
      evDvDown.new_price_native === 45000 && evDvDown.change_pct === -10,
    JSON.stringify(evDvDown),
  );
  const evNew7b = await j('/api/events?types=new&limit=100');
  const evDvNew = evNew7b.body.items.find((e) => e.ad_id === dvPrimaryId && e.source === 'domovita');
  check(
    'событие new Domovita.by в ленте: ссылка Domovita.by, цена в USD',
    !!evDvNew && evDvNew.url === dvPrimaryUrl && evDvNew.currency === 'USD' && evDvNew.new_price_native === 50000 && evDvNew.new_price_usd === 50000,
    JSON.stringify(evDvNew),
  );

  const tgIrrLink = formatEventsMessage(evIrrLink ? [evIrrLink] : []).replace(/\u00a0/g, ' ');
  check(
    'Telegram: «На IRR.BY цена снижена» в рублях и ссылка на IRR.BY',
    tgIrrLink.includes('На IRR.BY цена снижена') && tgIrrLink.includes('66 000 Br') && tgIrrLink.includes('60 000 Br') && tgIrrLink.includes(irrLinkUrl),
    tgIrrLink,
  );
  const tgIrrPrimary = formatEventsMessage(evIrrPrimary ? [evIrrPrimary] : []).replace(/\u00a0/g, ' ');
  check(
    'Telegram: «На IRR.BY цена снижена» для своей карточки IRR.BY',
    tgIrrPrimary.includes('На IRR.BY цена снижена') && tgIrrPrimary.includes('200 000 Br') && tgIrrPrimary.includes('160 000 Br') && tgIrrPrimary.includes(irrPrimaryUrl),
    tgIrrPrimary,
  );
  const tgDvDown = formatEventsMessage(evDvDown ? [evDvDown] : []).replace(/\u00a0/g, ' ');
  check(
    'Telegram: «На Domovita.by цена снижена» в долларах и ссылка на Domovita.by',
    tgDvDown.includes('На Domovita.by цена снижена') && tgDvDown.includes('50 000 $') && tgDvDown.includes('45 000 $') && tgDvDown.includes(dvPrimaryUrl),
    tgDvDown,
  );
  const tgDvNew = formatEventsMessage(evDvNew ? [evDvNew] : []).replace(/\u00a0/g, ' ');
  check(
    'Telegram: «Новое объявление на Domovita.by» и ссылка на Domovita.by',
    tgDvNew.includes('Новое объявление на Domovita.by') && tgDvNew.includes('50 000 $') && tgDvNew.includes(dvPrimaryUrl),
    tgDvNew,
  );

  const st7b = await j('/api/state');
  check(
    'счётчики по площадкам в state: Kufar, Realt.by, IRR.BY, Domovita.by, дубли',
    st7b.body.counts.kufar === scan3.fetched && st7b.body.counts.realt === 1 && st7b.body.counts.irr === 1 && st7b.body.counts.domovita === 1 &&
      st7b.body.counts.kufar + st7b.body.counts.realt + st7b.body.counts.irr + st7b.body.counts.domovita === st7b.body.counts.active &&
      st7b.body.counts.active === scan3.fetched + 3 && st7b.body.counts.duplicates === 2 && st7b.body.counts.withLinked === 2 &&
      st7b.body.counts.priceDiff === 2 && st7b.body.counts.removedIrr === 0 && st7b.body.counts.removedDomovita === 0,
    JSON.stringify(st7b.body.counts),
  );
  const sum7b = await j('/api/market/summary?scope=all');
  const s7b = sum7b.body.sources || {};
  check(
    'статистика по площадкам в сводке: Kufar, Realt.by, IRR.BY, Domovita.by, дубли, всего',
    s7b.kufar === scan3.fetched && s7b.realt === 1 && s7b.irr === 1 && s7b.domovita === 1 && s7b.total === scan3.fetched + 3 &&
      s7b.duplicates === 2 && s7b.duplicatesCards === 2 && s7b.removed === 0 && s7b.removedIrr === 0 && s7b.removedDomovita === 0,
    JSON.stringify(s7b),
  );

  // Снятые карточки IRR.BY и Domovita.by: счётчики removedIrr / removedDomovita и фильтр по источнику
  const removedTs7b = new Date().toISOString();
  const irrRemovedCode = 16130002;
  const irrRemovedId = irrAdId(irrRemovedCode);
  const dvRemovedCode = 6640002;
  const dvRemovedId = domovitaAdId(dvRemovedCode);
  const insertRemoved7b = db.prepare(
    `INSERT INTO listings (ad_id, source, source_id, subject, url, category, house_type, house_type_code,
        price_byn, price_usd, price_native, currency, initial_price_byn, initial_price_usd, initial_price_native,
        region, region_code, area_code, district, address, rooms, size_m2, plot_sotki,
        list_time, first_seen, last_seen, removed_at, status, changes_count, params_json)
     VALUES (?, ?, ?, ?, ?, 'houses', 'Дом', '1', ?, ?, ?, ?, ?, ?, ?, 'Могилёвская область', 4, 13, 'Могилев', 'ул. Снятая', '3', 75, 8, ?, ?, ?, ?, 'removed', 0, '[]')`,
  );
  insertRemoved7b.run(
    irrRemovedId, 'irr', irrRemovedCode, 'Снятый дом на IRR.BY', `https://irr.by/ads/advert${irrRemovedCode}`,
    150000, 50000, 150000, 'BYN', 150000, 50000, 150000, createdIrr, createdIrr, removedTs7b, removedTs7b,
  );
  insertRemoved7b.run(
    dvRemovedId, 'domovita', dvRemovedCode, 'Снятый дом на Domovita.by', `https://domovita.by/mogilev/houses/sale/dom-removed`,
    120000, 40000, 40000, 'USD', 120000, 40000, 40000, createdDv, createdDv, removedTs7b, removedTs7b,
  );
  const stRemoved7b = await j('/api/state');
  check(
    'снятые IRR.BY и Domovita.by: removedIrr и removedDomovita в state, активные не изменились',
    stRemoved7b.body.counts.removed === 2 && stRemoved7b.body.counts.removedIrr === 1 && stRemoved7b.body.counts.removedDomovita === 1 &&
      stRemoved7b.body.counts.removedRealt === 0 && stRemoved7b.body.counts.removedKufar === 0 &&
      stRemoved7b.body.counts.active === scan3.fetched + 3,
    JSON.stringify(stRemoved7b.body.counts),
  );
  const sumRemoved7b = await j('/api/market/summary?scope=all');
  const sr7b = sumRemoved7b.body.sources || {};
  check(
    'снятые IRR.BY и Domovita.by: removedIrr и removedDomovita в сводке',
    sr7b.removed === 2 && sr7b.removedIrr === 1 && sr7b.removedDomovita === 1 && sr7b.removedRealt === 0 && sr7b.removedKufar === 0 &&
      sr7b.irr === 1 && sr7b.domovita === 1,
    JSON.stringify(sr7b),
  );
  const listRemovedIrr = await j('/api/listings?limit=300&status=removed&source=irr');
  check(
    'фильтр «снятые» + source=irr показывает только снятую карточку IRR.BY',
    listRemovedIrr.body.total === 1 && listRemovedIrr.body.items[0].ad_id === irrRemovedId && listRemovedIrr.body.items[0].status === 'removed',
    JSON.stringify(listRemovedIrr.body.items.map((x) => [x.ad_id, x.status, x.source])),
  );
  const listRemovedDv = await j('/api/listings?limit=300&status=removed&source=domovita');
  check(
    'фильтр «снятые» + source=domovita показывает только снятую карточку Domovita.by',
    listRemovedDv.body.total === 1 && listRemovedDv.body.items[0].ad_id === dvRemovedId && listRemovedDv.body.items[0].status === 'removed',
    JSON.stringify(listRemovedDv.body.items.map((x) => [x.ad_id, x.status, x.source])),
  );

  // Очистка области с привязанными дублями
  const purge4 = await j('/api/db/purge', { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ regions: [4] }) });
  check(
    'очистка области удаляет карточки Realt.by / IRR.BY / Domovita.by и привязанные дубли',
    purge4.status === 200 && purge4.body.ok && purge4.body.deleted.listings === scan3.fetched + 5 && purge4.body.deleted.sources === 2,
    JSON.stringify(purge4.body),
  );
  check('после очистки таблица дублей пуста', db.prepare('SELECT COUNT(*) AS c FROM listing_sources').get().c === 0);
} finally {
  server.close();
}

// --- 8. Завершение ------------------------------------------------------------
console.log('\n8. Завершение');
check('настройки фильтров сохранены в БД', getSettings().houseTypes.length === 0 && getSettings().regions.join(',') === '4');
toggleFavorite(adA.ad_id, true);
check('избранное пишется в БД', db.prepare('SELECT COUNT(*) AS c FROM favorites').get().c === 1);

try {
  db.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
} catch {
  /* на Windows файл может остаться занятым до выхода процесса — временная папка не критична */
}

// --- 9. Профиль «Участки» (land) ---------------------------------------------
console.log('\n9. Профиль «Участки» (land) — отдельный прогон на своей БД и порту');
const landTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kufar-land-test-'));
const landScript = path.join(path.dirname(fileURLToPath(import.meta.url)), 'smoke-land.js');
const landRes = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', landScript], {
  stdio: 'inherit',
  env: {
    ...process.env,
    KUFAR_PROFILE: 'land',
    KUFAR_DATA_DIR: landTmpDir,
    PORT: process.env.KUFAR_LAND_TEST_PORT || '3792',
  },
});
if (landRes.error) {
  failed++;
  console.error(`  ✗ не удалось запустить land-прогон: ${landRes.error.message}`);
} else if (landRes.status !== 0) {
  failed++;
  console.error(`  ✗ land-прогон завершился с кодом ${landRes.status}`);
}
try {
  fs.rmSync(landTmpDir, { recursive: true, force: true });
} catch {
  /* временная папка не критична */
}

console.log(failed ? `\nПРОВАЛЕНО проверок: ${failed}` : '\nВсе проверки пройдены ✅');
process.exit(failed ? 1 : 0);
