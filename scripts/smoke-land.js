/**
 * Сквозной самотест профиля «Участки» (KUFAR_PROFILE=land) на временной БД.
 * Проверяет: профиль и нормализацию участков Kufar/Realt.by, дубли по участку,
 * скан, статистику за сотку, разбивку по диапазонам площади, фильтры, API и HTML.
 * Запуск: npm run smoke:land (или автоматически из scripts/smoke-test.js).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.KUFAR_PROFILE = 'land';
const ownTmp = !process.env.KUFAR_DATA_DIR;
const tmpDir = process.env.KUFAR_DATA_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'kufar-land-test-'));
process.env.KUFAR_DATA_DIR = tmpDir;
if (!process.env.PORT) process.env.PORT = '3792';

const { PROFILE, PORT, DB_PATH, DEFAULT_SETTINGS } = await import('../src/config.js');
const { plotRangeOf } = await import('../src/profiles.js');
const { getDb, saveSettings, getSettings, getMeta } = await import('../src/db.js');
const { normalizeAd } = await import('../src/kufar.js');
const {
  normalizeRealt, mapRealtGeo, buildKufarMatchIndex, buildRealtMatchIndex,
  findKufarDuplicate, findRealtDuplicate, matchMeta, realtAdId,
} = await import('../src/realt.js');
const { runScan } = await import('../src/scanner.js');
const { formatEventsMessage } = await import('../src/notify.js');
const { startServer } = await import('../src/server.js');

let failed = 0;
function check(name, cond, extra = '') {
  if (cond) console.log(`  ✓ ${name}`);
  else {
    failed++;
    console.error(`  ✗ ${name} ${extra}`);
  }
}

console.log('\n10. Профиль «Участки» (land): нормализация, дубли, скан, API');

// --- 10.1. Профиль и нормализация Kufar --------------------------------------
console.log('\n10.1. Профиль и нормализация участков');
check(
  'профиль land: название, порт, база, категории',
  PROFILE.key === 'land' && PROFILE.title === 'Kufar Участки Трекер' && PROFILE.port === 3790 &&
    PROFILE.dataDir === 'data-land' && PROFILE.kufarCategory === '1080' &&
    PROFILE.realtCategories.length === 1 && PROFILE.realtCategories[0] === 14 &&
    PROFILE.hasHouseTypes === false && PROFILE.breakdown === 'plotRanges' &&
    PROFILE.metricField === 'plot_sotki' && PROFILE.plotRanges.map((r) => r.code).join(',') === 'p0_10,p10_20,p20_50,p50p',
  JSON.stringify({ key: PROFILE.key, port: PROFILE.port, cat: PROFILE.kufarCategory, realt: PROFILE.realtCategories }),
);
check(
  'настройки по умолчанию: Могилёвская область + Могилев, без фильтров дома',
  DEFAULT_SETTINGS.regions.join(',') === '4' && DEFAULT_SETTINGS.areas.join(',') === '13' &&
    DEFAULT_SETTINGS.sizeMin === null && DEFAULT_SETTINGS.sizeMax === null && DEFAULT_SETTINGS.scanRealt === true &&
    DEFAULT_SETTINGS.scanIrr === true && DEFAULT_SETTINGS.scanDomovita === true,
);

const ad = {
  ad_id: 555001,
  subject: 'Участок 12 соток в Могилёве',
  ad_link: 'https://re.kufar.by/vi/555001',
  category: '1080',
  price_byn: '4000000',
  price_usd: '1300000',
  currency: 'BYR',
  list_time: '2026-12-01T10:00:00Z',
  images: [{ path: 'adim1/land.jpg' }],
  account_parameters: [{ p: 'address', v: 'Могилёвский р-н, д. Тестовая' }, { p: 'name', v: 'Пётр' }],
  ad_parameters: [
    { p: 'region', pl: 'Регион', v: 4, vl: 'Могилевская область' },
    { p: 'area', pl: 'Город / Район', v: '13', vl: 'Могилев' },
    { p: 'size_area', pl: 'Площадь участка, соток', v: 12.5, vl: '12.5' },
    { p: 'size', pl: 'Общая площадь, м²', v: 999, vl: '' },
    { p: 'rooms', pl: 'Комнат', v: '3', vl: '3' },
    { p: 'year_built', pl: 'Год постройки', v: 1990, vl: '1990' },
    { p: 'coordinates', pl: 'Координаты', v: [30.33, 53.9], vl: ['', ''] },
  ],
};
const n = normalizeAd(ad, 4);
check(
  'Kufar участок: категория 1080, тип «Участок», код 30',
  n.category === '1080' && n.house_type === 'Участок' && n.house_type_code === '30',
  JSON.stringify({ cat: n.category, ht: n.house_type, code: n.house_type_code }),
);
check(
  'Kufar участок: площадь в сотках, без дома/комнат/года',
  n.plot_sotki === 12.5 && n.size_m2 === null && n.rooms === '' && n.year_built === null && n.walls === '',
  JSON.stringify({ plot: n.plot_sotki, size: n.size_m2, rooms: n.rooms, year: n.year_built, walls: n.walls }),
);
check(
  'Kufar участок: цена, регион, координаты',
  n.price_usd === 13000 && n.price_byn === 40000 && n.region_code === 4 && n.area_code === 13 &&
    n.district === 'Могилев' && n.lat === 53.9 && n.lon === 30.33,
  JSON.stringify({ usd: n.price_usd, byn: n.price_byn, rgn: n.region_code, area: n.area_code, lat: n.lat, lon: n.lon }),
);

// --- 10.2. Нормализация Realt.by (участки) -----------------------------------
const realtObj = {
  code: 777001,
  title: 'Участок 25 соток в Могилёве',
  category: 14,
  objectType: 11,
  price: 15000,
  priceCurrency: 840,
  priceRates: { '840': 15000, '933': 45500 },
  areaLand: 25,
  areaTotal: 240,
  rooms: 5,
  buildingYear: 1995,
  levels: 2,
  createdAt: '2026-12-01T09:00:00Z',
  location: [30.33, 53.9],
  townName: 'Могилев',
  stateDistrictName: 'Могилевский',
  stateRegionName: 'Могилевская область',
  description: 'Ровный сухой участок рядом с лесом и рекой, свет и газ рядом',
  images: ['https://cdn.realt.by/img/land.jpg'],
  contactName: 'Иван',
  agencyName: 'Агентство',
};
const realtGeo = mapRealtGeo(realtObj, [4]);
const realtLand = normalizeRealt(realtObj, realtGeo);
const realtParams = JSON.parse(realtLand.params_json || '[]');
check(
  'Realt участок: категория 14, тип «Участок», ad_id из диапазона Realt',
  realtLand.category === '14' && realtLand.house_type === 'Участок' && realtLand.house_type_code === '30' &&
    realtLand.source === 'realt' && realtLand.source_id === 777001 && realtLand.ad_id === realtAdId(777001),
  JSON.stringify({ cat: realtLand.category, ht: realtLand.house_type, id: realtLand.ad_id, src: realtLand.source }),
);
check(
  'Realt участок: ссылка sale-plots/object/<code>/',
  realtLand.url === 'https://realt.by/mogilev-region/sale-plots/object/777001/',
  realtLand.url,
);
check(
  'Realt участок: areaLand → plot_sotki, без size_m2/комнат/года',
  realtLand.plot_sotki === 25 && realtLand.size_m2 === null && realtLand.rooms === '' &&
    realtLand.year_built === null,
  JSON.stringify({ plot: realtLand.plot_sotki, size: realtLand.size_m2, rooms: realtLand.rooms, year: realtLand.year_built }),
);
check(
  'Realt участок: в характеристиках только площадь участка (без дома/комнат/этажей/года)',
  realtParams.some((p) => p.pl === 'Площадь участка, соток' && p.v === 25) &&
    !realtParams.some((p) => ['Общая площадь, м²', 'Комнат', 'Этажей', 'Год постройки'].includes(p.pl)),
  JSON.stringify(realtParams.map((p) => p.pl)),
);
const realtNoTitle = normalizeRealt({ ...realtObj, title: '', headline: '' }, realtGeo);
check('Realt участок: заголовок по умолчанию «Участок, <город>»', realtNoTitle.subject === 'Участок, Могилев', realtNoTitle.subject);

// --- 10.3. Дубли участков: координаты ≤ 100 м + площадь участка + описание ---
const krow = {
  ad_id: 555010,
  lat: 53.9,
  lon: 30.33,
  plot_sotki: 10,
  size_m2: null,
  price_usd: 12000,
  subject: 'Участок 10 соток',
  body_short: 'ровный сухой участок рядом с лесом и рекой свет есть газ рядом',
};
const rrow = {
  ...realtLand,
  lat: 53.90054, // ~60 м севернее
  lon: 30.33,
  plot_sotki: 10.5,
  size_m2: null,
  body_short: 'Продаётся ровный сухой участок рядом с лесом и рекой свет есть газ рядом, торг возможен',
};
const kIndex = buildKufarMatchIndex([krow]);
const mLand = findKufarDuplicate(rrow, kIndex);
check(
  'дубль участка: ~60 м, площадь 10 vs 10.5, описание совпадает → найден',
  !!mLand && mLand.k.ad_id === 555010 && mLand.landOk === true && mLand.contain >= 0.6 && mLand.dist > 30 && mLand.dist < 100,
  JSON.stringify(mLand && { ad: mLand.k.ad_id, dist: mLand.dist, contain: mLand.contain, landOk: mLand.landOk }),
);
check(
  'дубль участка: разница size_m2 не мешает (требование size_m2 отключено)',
  !!findKufarDuplicate({ ...rrow, size_m2: 999 }, kIndex),
);
const rIndex = buildRealtMatchIndex([rrow]);
const mRev = findRealtDuplicate(krow, rIndex);
check(
  'обратный поиск дубля участка (Kufar → Realt.by)',
  !!mRev && mRev.k.ad_id === realtAdId(777001) && mRev.landOk === true && mRev.contain >= 0.6,
  JSON.stringify(mRev && { ad: mRev.k.ad_id, dist: mRev.dist, contain: mRev.contain, landOk: mRev.landOk }),
);
check(
  'описание дубля участка: «площадь участка совпадает»',
  !!mLand && matchMeta(mLand).includes('площадь участка совпадает') && !matchMeta(mLand).includes('площадь совпадает,'),
  mLand ? matchMeta(mLand) : '',
);
check(
  'дубль участка: площадь 10 vs 20 соток → не дубль',
  findKufarDuplicate({ ...rrow, plot_sotki: 20 }, kIndex) === null,
);
check(
  'дубль участка: дальше 100 м → не дубль',
  findKufarDuplicate({ ...rrow, lat: 53.9015 }, kIndex) === null,
);
check('дубль участка: порог расстояния профиля land — 100 м', PROFILE.duplicate.maxDist === 100 && PROFILE.duplicate.sizeTol === null);

// --- 10.4. Скан участков ------------------------------------------------------
const db = getDb();
const settings0 = getSettings();
check(
  'настройки в БД по умолчанию: Могилёвская область + Могилев',
  settings0.regions.join(',') === '4' && settings0.areas.join(',') === '13' && settings0.scanRealt === true,
  JSON.stringify({ regions: settings0.regions, areas: settings0.areas, scanRealt: settings0.scanRealt }),
);
const scan = await runScan({ trigger: 'cli' });
check('скан участков успешен', scan.ok, JSON.stringify(scan));
check('Kufar: найдены участки', scan.fetched > 0 && scan.new > 0, JSON.stringify({ fetched: scan.fetched, new: scan.new }));
const rowsAll = db.prepare('SELECT * FROM listings').all();
const kufarRows = rowsAll.filter((r) => r.source === 'kufar' && r.status === 'active');
const realtRows = rowsAll.filter((r) => r.source === 'realt' && r.status === 'active');
check('в БД есть активные карточки Kufar и Realt.by', kufarRows.length > 0 && realtRows.length > 0, `kufar=${kufarRows.length} realt=${realtRows.length}`);
check(
  'Kufar участки: category=1080, house_type=Участок/30, plot_sotki, без size_m2/комнат/года',
  kufarRows.every(
    (r) =>
      r.category === '1080' && r.house_type === 'Участок' && r.house_type_code === '30' &&
      r.size_m2 === null && r.rooms === '' && r.year_built === null,
  ) && kufarRows.some((r) => r.plot_sotki > 0),
  JSON.stringify(kufarRows.slice(0, 2).map((r) => ({ cat: r.category, ht: r.house_type, size: r.size_m2, plot: r.plot_sotki }))),
);
check(
  'Realt участки: category=14, sale-plots в ссылке, plot_sotki, без size_m2',
  realtRows.every(
    (r) =>
      r.category === '14' && r.house_type === 'Участок' && r.house_type_code === '30' &&
      r.size_m2 === null && String(r.url).includes('/sale-plots/object/'),
  ) && realtRows.some((r) => r.plot_sotki > 0),
  JSON.stringify(realtRows.slice(0, 2).map((r) => ({ cat: r.category, url: r.url, size: r.size_m2, plot: r.plot_sotki }))),
);
check('первый скан Realt.by отмечен realt_initialized=1', getMeta('realt_initialized') === '1', String(getMeta('realt_initialized')));
const realtNewEvents = db.prepare("SELECT COUNT(*) AS c FROM events WHERE type = 'new' AND source = 'realt'").get().c;
check('первый скан участков Realt.by без спама событиями «новое»', realtNewEvents === 0, `realtNew=${realtNewEvents}`);
const newKufarEvents = db.prepare("SELECT COUNT(*) AS c FROM events WHERE type = 'new' AND source = 'kufar'").get().c;
check('новые участки Kufar попали в события', newKufarEvents === kufarRows.length, `events=${newKufarEvents} rows=${kufarRows.length}`);

// Снимки рынка: общий и по диапазонам площади участка
const snapsAll = db.prepare("SELECT * FROM market_snapshots WHERE scope = 'all' AND house_type = ''").all();
const snapAll = snapsAll.at(-1);
const activeCount = rowsAll.filter((r) => r.status === 'active').length;
check(
  'снимок «all»: активных = числу уникальных карточек, медиана за сотку > 0',
  !!snapAll && snapAll.active_count === activeCount && snapAll.median_usd > 0 && snapAll.median_usd_m2 > 0,
  JSON.stringify(snapAll),
);
const rangeCodes = PROFILE.plotRanges.map((r) => r.code);
const snapTypes = db.prepare("SELECT DISTINCT house_type FROM market_snapshots WHERE scope = 'all'").all().map((r) => r.house_type);
check(
  'снимки участков разбиты только по диапазонам площади (+ общий)',
  snapTypes.every((t) => t === '' || rangeCodes.includes(t)),
  JSON.stringify(snapTypes),
);
const expectedByRange = new Map();
for (const r of rowsAll.filter((x) => x.status === 'active')) {
  const rg = plotRangeOf(r.plot_sotki, PROFILE);
  const code = rg ? rg.code : 'unknown';
  expectedByRange.set(code, (expectedByRange.get(code) || 0) + 1);
}
let snapRangeOk = true;
let snapRangeMsg = '';
for (const code of rangeCodes) {
  const row = db.prepare("SELECT * FROM market_snapshots WHERE scope = 'all' AND house_type = ? ORDER BY ts DESC LIMIT 1").get(code);
  const exp = expectedByRange.get(code) || 0;
  if (exp > 0) {
    if (!row || row.active_count !== exp || !(row.median_usd_m2 > 0)) {
      snapRangeOk = false;
      snapRangeMsg += ` ${code}: ${JSON.stringify(row)} exp=${exp}`;
    }
  } else if (row) {
    snapRangeOk = false;
    snapRangeMsg += ` ${code}: лишний снимок ${row.active_count}`;
  }
}
check('снимки по диапазонам площади: количество совпадает', snapRangeOk, snapRangeMsg);

// --- 10.5. HTTP-сервер и API участков ----------------------------------------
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
  const html = await idx.text();
  check(
    'главная страница участков: название, логотип, подпись участков, без плейсхолдеров и бренда домов',
    idx.status === 200 && html.includes('<title>Kufar Участки Трекер</title>') && html.includes('🌳') &&
      !html.includes('%PROFILE_') && html.includes('brand-name">Kufar Участки Трекер<') &&
      html.includes('brand-sub">история цен на земельные участки<') &&
      !html.includes('brand-name">Kufar Дом Трекер<'),
    html.slice(0, 300),
  );
  const switchHtml = html.slice(html.indexOf('id="profile-switch"'), html.indexOf('id="profile-switch"') + 520);
  check(
    'переключатель профилей в шапке: активны «Участки», ссылка на «Дома» (порт 3789)',
    html.includes('id="profile-switch"') && /profile-switch-item active[^>]*>🌳 Участки</.test(switchHtml) &&
      switchHtml.includes('data-switch-key="houses"') && switchHtml.includes('http://127.0.0.1:3789/') &&
      switchHtml.includes('🏠 Дома'),
    switchHtml,
  );
  const otherSt = await j('/api/other-status');
  check(
    'GET /api/other-status: второй трекер — дома',
    otherSt.status === 200 && otherSt.body.key === 'houses' && otherSt.body.title === 'Kufar Дом Трекер' &&
      otherSt.body.exe === 'KufarTracker.exe' && otherSt.body.url === 'http://127.0.0.1:3789/' &&
      typeof otherSt.body.running === 'boolean',
    JSON.stringify(otherSt.body),
  );
  const js = await fetch(base + '/app.js');
  check('app.js отдаётся', js.status === 200);

  const st = await j('/api/state');
  check(
    'GET /api/state: профиль land в ответе',
    st.status === 200 && st.body.profile && st.body.profile.key === 'land' &&
      st.body.profile.title === 'Kufar Участки Трекер' && st.body.profile.hasHouseTypes === false &&
      st.body.profile.breakdown === 'plotRanges' && st.body.profile.metricField === 'plot_sotki' &&
      st.body.profile.perUnitShort === '$/сотка',
    JSON.stringify(st.body.profile),
  );
  check(
    'state: справочник типов пуст, dataDir — папка участков, счётчики Kufar/Realt',
    Array.isArray(st.body.houseTypes) && st.body.houseTypes.length === 0 &&
      st.body.dataDir === tmpDir && st.body.counts.active === activeCount &&
      st.body.counts.kufar === kufarRows.length && st.body.counts.realt === realtRows.length,
    JSON.stringify({ types: st.body.houseTypes, dataDir: st.body.dataDir, counts: st.body.counts }),
  );
  check(
    'state: настройки без фильтров дома',
    st.body.settings.sizeMin === null && st.body.settings.sizeMax === null &&
      Array.isArray(st.body.settings.houseTypes) && st.body.settings.houseTypes.length === 0,
    JSON.stringify(st.body.settings),
  );

  const list = await j('/api/listings?limit=300&status=all&nofilters=1');
  check('GET /api/listings: все карточки участков', list.status === 200 && list.body.total === activeCount, `total=${list.body.total} active=${activeCount}`);
  const items = list.body.items.filter((x) => x.status === 'active');
  check(
    'список участков: «Участок», без size_m2/комнат/года, plot_sotki заполнен',
    list.body.items.every((x) => x.house_type === 'Участок' && x.size_m2 === null && x.rooms === '' && x.year_built === null) &&
      items.some((x) => x.plot_sotki > 0),
  );
  check(
    'цена за сотку: price_per_sotka_usd = price_usd/plot_sotki, price_per_m2_usd — то же поле',
    items.every((x) => {
      if (!(x.price_usd > 0 && x.plot_sotki > 0)) return x.price_per_sotka_usd === null;
      const exp = Math.round(x.price_usd / x.plot_sotki);
      return x.price_per_sotka_usd === exp && x.price_per_m2_usd === exp;
    }),
    JSON.stringify(items.slice(0, 3).map((x) => ({ p: x.price_usd, s: x.plot_sotki, pp: x.price_per_sotka_usd, pm: x.price_per_m2_usd }))),
  );
  const sortedPpm = await j('/api/listings?limit=300&sort=ppm_asc');
  const ppmVals = sortedPpm.body.items.map((x) => (x.price_per_sotka_usd == null ? Infinity : x.price_per_sotka_usd));
  check('сортировка по цене за сотку', ppmVals.every((v, i) => i === 0 || ppmVals[i - 1] <= v), JSON.stringify(ppmVals.slice(0, 10)));
  const sortedSize = await j('/api/listings?limit=300&sort=size_desc');
  const plotVals = sortedSize.body.items.map((x) => x.plot_sotki ?? -1);
  check('сортировка по площади участка (убывание)', plotVals.every((v, i) => i === 0 || plotVals[i - 1] >= v), JSON.stringify(plotVals.slice(0, 10)));

  const sum = await j('/api/market/summary?scope=all');
  check(
    'сводка участков: медиана цены и медиана за сотку',
    sum.status === 200 && sum.body.overall.count === activeCount && sum.body.overall.median_usd > 0 &&
      sum.body.overall.median_usd_m2 > 0 && sum.body.overall.avg_usd_m2 > 0,
    JSON.stringify(sum.body.overall),
  );
  check(
    'сводка участков: варианты разбивки — 4 диапазона площади',
    sum.body.types.length === 4 && sum.body.types.map((t) => t.code).join(',') === rangeCodes.join(',') &&
      sum.body.types.map((t) => t.name).join('|') === 'до 10 соток|10–20 соток|20–50 соток|от 50 соток',
    JSON.stringify(sum.body.types),
  );
  const sumBreakdown = sum.body.breakdown.reduce((n, b) => n + b.count, 0);
  check('разбивка по диапазонам: сумма равна общему числу объявлений', sumBreakdown === activeCount, `sum=${sumBreakdown} active=${activeCount}`);
  let bdOk = true;
  let bdMsg = '';
  for (const b of sum.body.breakdown) {
    const code = b.name === 'Площадь не указана' ? 'unknown' : PROFILE.plotRanges.find((r) => r.name === b.name)?.code;
    const exp = expectedByRange.get(code) || 0;
    if (!code || b.count !== exp || !(b.median_usd_m2 > 0)) {
      bdOk = false;
      bdMsg += ` ${b.name}: ${b.count} exp=${exp}`;
    }
  }
  check('разбивка по диапазонам: количество и медиана за сотку в каждой строке', bdOk, bdMsg);

  const knownBreakdown = sum.body.breakdown.find((b) => b.code !== 'unknown' && b.count > 0);
  const series = await j('/api/market/series?scope=all');
  check(
    'ряд динамики участков: цена за сотку сохранена',
    series.status === 200 && series.body.points.length >= 1 && series.body.points[0].median_usd_m2 > 0,
    JSON.stringify(series.body.points),
  );
  const seriesRange = await j('/api/market/series?scope=all&type=' + encodeURIComponent(knownBreakdown.code));
  check(
    'ряд динамики по диапазону площади',
    seriesRange.status === 200 && seriesRange.body.points.length >= 1 &&
      seriesRange.body.points[0].active_count === knownBreakdown.count,
    JSON.stringify(seriesRange.body),
  );
  const seriesBad = await j('/api/market/series?scope=all&type=bad');
  check('неизвестный диапазон площади → 400', seriesBad.status === 400);

  const ev = await j('/api/events?limit=100');
  const evItems = ev.body.items;
  check(
    'лента событий участков: house_type «Участок», plot_sotki, size_m2 = null',
    ev.status === 200 && evItems.length > 0 &&
      evItems.every((e) => e.house_type === 'Участок' && e.size_m2 === null) &&
      evItems.some((e) => e.plot_sotki > 0),
    JSON.stringify(evItems.slice(0, 3).map((e) => ({ t: e.type, ht: e.house_type, plot: e.plot_sotki, size: e.size_m2 }))),
  );
  const evReal = evItems.find((e) => e.type === 'new' && e.plot_sotki > 0);
  const tgReal = evReal ? formatEventsMessage([evReal]).replace(/\u00a0/g, ' ') : '';
  check(
    'Telegram (реальное событие): заголовок участков, «соток», без м²/комнат',
    !!evReal && tgReal.includes('Kufar Участки') && tgReal.includes('соток') &&
      !tgReal.includes('м²') && !tgReal.includes('комн.') && !tgReal.includes('Kufar Дом'),
    tgReal,
  );
  const synthEvent = {
    type: 'new', ad_id: 555001, subject: 'Участок 12 соток', house_type: 'Участок',
    plot_sotki: 12, size_m2: null, district: 'Могилев', region: 'Могилёвская область',
    region_code: 4, area_code: 13, currency: 'USD', new_price_native: 12000,
    new_price_usd: 12000, new_price_byn: 36000, url: 'https://re.kufar.by/vi/555001',
  };
  const tgSynth = formatEventsMessage([synthEvent]).replace(/\u00a0/g, ' ');
  check(
    'Telegram (участки): «Участок · 12 соток · Могилев» и своё название',
    tgSynth.includes('Kufar Участки') && tgSynth.includes('Участок · 12 соток · Могилев') &&
      !tgSynth.includes('м²') && !tgSynth.includes('комн.'),
    tgSynth,
  );

  // Фильтры участков: цена + площадь участка; тип дома и площадь дома игнорируются
  const set1 = await j('/api/settings', {
    method: 'PUT',
    headers: jsonHeaders,
    body: JSON.stringify({ houseTypes: ['1'], sizeMin: 100, sizeMax: 200, plotMin: 5, plotMax: 20 }),
  });
  check(
    'настройки участков: houseTypes/sizeMin/sizeMax игнорируются, plotMin/plotMax сохраняются',
    set1.status === 200 && set1.body.settings.houseTypes.length === 0 &&
      set1.body.settings.sizeMin === null && set1.body.settings.sizeMax === null &&
      set1.body.settings.plotMin === 5 && set1.body.settings.plotMax === 20,
    JSON.stringify(set1.body.settings),
  );
  const filtered = await j('/api/listings?limit=300');
  const expFiltered = items.filter((x) => x.plot_sotki >= 5 && x.plot_sotki <= 20).length;
  check(
    'фильтр по площади участка применяется (5–20 соток)',
    filtered.status === 200 && filtered.body.total === expFiltered && filtered.body.filtersActive === true &&
      filtered.body.items.every((x) => x.plot_sotki >= 5 && x.plot_sotki <= 20),
    JSON.stringify({ total: filtered.body.total, exp: expFiltered, desc: filtered.body.filtersDescription }),
  );
  check(
    'описание фильтров участков',
    String(filtered.body.filtersDescription).includes('площадь участка: 5–20 сот.') &&
      !String(filtered.body.filtersDescription).includes('м²') &&
      !String(filtered.body.filtersDescription).includes('типы:'),
    filtered.body.filtersDescription,
  );
  const evFiltered = await j('/api/events?limit=100');
  check(
    'события участков тоже фильтруются по площади участка',
    evFiltered.status === 200 && evFiltered.body.items.every((e) => e.plot_sotki >= 5 && e.plot_sotki <= 20),
    JSON.stringify(evFiltered.body.items.slice(0, 3).map((e) => e.plot_sotki)),
  );
  const badPlot = await j('/api/settings', { method: 'PUT', headers: jsonHeaders, body: JSON.stringify({ plotMin: 30, plotMax: 10 }) });
  check(
    'участки: plotMin > plotMax отклоняется',
    badPlot.status === 400 && String(badPlot.body.error || '').includes('площадь участка'),
    JSON.stringify(badPlot.body),
  );
  const reset = await j('/api/settings', {
    method: 'PUT',
    headers: jsonHeaders,
    body: JSON.stringify({ plotMin: null, plotMax: null, houseTypes: ['1', '5'], sizeMin: 50, sizeMax: 300 }),
  });
  check(
    'сброс фильтров участков; поля дома снова проигнорированы',
    reset.status === 200 && reset.body.settings.plotMin === null && reset.body.settings.plotMax === null &&
      reset.body.settings.houseTypes.length === 0 && reset.body.settings.sizeMin === null && reset.body.settings.sizeMax === null,
    JSON.stringify(reset.body.settings),
  );
  const listAfterReset = await j('/api/listings?limit=300');
  check('после сброса фильтров снова все участки', listAfterReset.body.total === activeCount && listAfterReset.body.filtersActive === false);

  const tg = await j('/api/test-telegram', { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ token: '', chatId: '' }) });
  check('test-telegram без настроек → ok:false', tg.status === 200 && tg.body.ok === false && !!tg.body.error);

  const firstKufar = items.find((x) => x.source === 'kufar');
  const fav = await j('/api/favorites/' + firstKufar.ad_id, { method: 'POST' });
  const favList = await j('/api/listings?favorites=1');
  check(
    'избранное участка',
    fav.status === 200 && fav.body.is_favorite === true && favList.body.total === 1 && favList.body.items[0].ad_id === firstKufar.ad_id,
  );
  await j('/api/favorites/' + firstKufar.ad_id, { method: 'DELETE' });

  const det = await j('/api/listings/' + firstKufar.ad_id);
  check(
    'карточка участка: характеристики, история, источник',
    det.status === 200 && det.body.listing.ad_id === firstKufar.ad_id && det.body.listing.house_type === 'Участок' &&
      det.body.listing.plot_sotki > 0 && det.body.listing.size_m2 === null && Array.isArray(det.body.params) &&
      det.body.history.length >= 1 && det.body.listing.price_per_sotka_usd === Math.round(det.body.listing.price_usd / det.body.listing.plot_sotki),
    JSON.stringify({ hist: det.body.history.length, plot: det.body.listing.plot_sotki, pps: det.body.listing.price_per_sotka_usd }),
  );

  const dbStats = await j('/api/db/stats');
  const reg4 = dbStats.body.regions.find((r) => r.code === 4);
  check(
    '/api/db/stats участков: данные в Могилёвской области',
    dbStats.status === 200 && reg4 && reg4.listings === activeCount && reg4.current === true,
    JSON.stringify(reg4),
  );

  // Скриншот-подобная проверка UI-исходников: подписи участков есть, жёстких «м²» в шаблоне настроек нет
  const appJs = await (await fetch(base + '/app.js')).text();
  check(
    'app.js использует профиль (участки, сотка, plot_sotki)',
    appJs.includes('hasHouseTypes') && appJs.includes("P().metricField === 'plot_sotki'") &&
      appJs.includes('plotMin') && appJs.includes('Площадь участка, соток'),
  );
} finally {
  server.close();
}

try {
  db.close();
  if (ownTmp) fs.rmSync(tmpDir, { recursive: true, force: true });
} catch {
  /* на Windows файл может остаться занятым до выхода процесса — временная папка не критична */
}

console.log(failed ? `\n[land] ПРОВАЛЕНО проверок: ${failed}` : '\n[land] Все проверки пройдены ✅');
process.exit(failed ? 1 : 0);
