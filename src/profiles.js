/**
 * Профили приложения: один и тот же код работает как две независимые программы.
 *   houses — дома, дачи, коттеджи, таунхаусы (текущее поведение, порт 3789, база data/kufar.db);
 *   land   — земельные участки (порт 3790, база data-land/kufar.db).
 * Профиль выбирается переменной окружения KUFAR_PROFILE (по умолчанию houses).
 */

const DUP_HOUSE = {
  mode: 'house',
  maxDist: 200,
  sizeTol: { abs: 2, rel: 0.05 },
  landTol: { abs: 1, rel: 0.15 },
};

const DUP_LAND = {
  mode: 'land',
  maxDist: 100,
  sizeTol: null,
  landTol: { abs: 1, rel: 0.15 },
};

export const PROFILES = {
  houses: {
    key: 'houses',
    title: 'Kufar Дом Трекер',
    brandName: 'Kufar Дом Трекер',
    brandSub: 'история цен на дома, дачи и коттеджи',
    logo: '🏠',
    switchLabel: 'Дома',
    exeName: 'KufarTracker.exe',
    tgTitle: 'Kufar-трекер',
    itemTitle: 'Дом',
    itemName: 'дом',
    plural: 'дома',
    pluralDat: 'домам',
    unitShort: 'м²',
    unitAcc: 'м²',
    perUnitShort: '$/м²',
    perUnitLabel: '$ / м²',
    perUnitTitle: 'Медиана за м²',
    metricField: 'size_m2',
    hasHouseTypes: true,
    breakdown: 'houseTypes',
    breakdownTitle: 'Структура рынка по типу дома',
    breakdownColumn: 'Тип',
    port: 3789,
    dataDir: 'data',
    kufarCategory: '1020',
    realtCategories: [11, 13],
    realtCategoryLabels: { 11: 'дома и коттеджи', 13: 'дачи' },
    realtCategoryTail: { 11: 'cottages', 13: 'dachi' },
    realtObjectUrlTail: { 11: 'sale-cottages', 13: 'sale-dachi' },
    realtObjectType: { 1: '1', 2: '15', 3: '10', 4: '5', 12: '25' },
    houseTypes: [
      { code: '1', name: 'Дом' },
      { code: '5', name: 'Коттедж' },
      { code: '10', name: 'Дача' },
      { code: '15', name: 'Часть дома' },
      { code: '20', name: 'Прочее' },
      { code: '25', name: 'Таунхаус' },
    ],
    defaultHouseType: '',
    defaultHouseTypeCode: '',
    plotRanges: [],
    duplicate: DUP_HOUSE,
  },

  land: {
    key: 'land',
    title: 'Kufar Участки Трекер',
    brandName: 'Kufar Участки Трекер',
    brandSub: 'история цен на земельные участки',
    logo: '🌳',
    switchLabel: 'Участки',
    exeName: 'KufarUchastki.exe',
    tgTitle: 'Kufar Участки',
    itemTitle: 'Участок',
    itemName: 'участок',
    plural: 'участки',
    pluralDat: 'участкам',
    unitShort: 'сотка',
    unitAcc: 'сотку',
    perUnitShort: '$/сотка',
    perUnitLabel: '$ / сотка',
    perUnitTitle: 'Медиана за сотку',
    metricField: 'plot_sotki',
    hasHouseTypes: false,
    breakdown: 'plotRanges',
    breakdownTitle: 'Структура рынка по площади участка',
    breakdownColumn: 'Площадь',
    port: 3790,
    dataDir: 'data-land',
    kufarCategory: '1080',
    realtCategories: [14],
    realtCategoryLabels: { 14: 'участки' },
    realtCategoryTail: { 14: 'plots' },
    realtObjectUrlTail: { 14: 'sale-plots' },
    realtObjectType: {},
    houseTypes: [],
    defaultHouseType: 'Участок',
    defaultHouseTypeCode: '30',
    plotRanges: [
      { code: 'p0_10', name: 'до 10 соток', min: 0, max: 10 },
      { code: 'p10_20', name: '10–20 соток', min: 10, max: 20 },
      { code: 'p20_50', name: '20–50 соток', min: 20, max: 50 },
      { code: 'p50p', name: 'от 50 соток', min: 50, max: null },
    ],
    duplicate: DUP_LAND,
  },
};

/** Диапазон площади участка для профиля land (или null) */
export function plotRangeOf(sotki, profile = PROFILES.land) {
  const n = Number(sotki);
  if (!Number.isFinite(n) || n <= 0) return null;
  for (const r of profile.plotRanges || []) {
    if (n >= r.min && (r.max == null || n < r.max)) return r;
  }
  return null;
}

export function resolveProfile(value) {
  const key = String(value || 'houses').trim().toLowerCase();
  return PROFILES[key] || PROFILES.houses;
}

/** Второй профиль для переключателя «Дома ↔ Участки» */
export function otherProfile(p) {
  return p.key === 'land' ? PROFILES.houses : PROFILES.land;
}

/** Публичное описание профиля для интерфейса (без служебных карт площадок) */
export function publicProfile(p) {
  return {
    key: p.key,
    title: p.title,
    brandName: p.brandName,
    brandSub: p.brandSub,
    logo: p.logo,
    tgTitle: p.tgTitle,
    itemTitle: p.itemTitle,
    itemName: p.itemName,
    plural: p.plural,
    pluralDat: p.pluralDat,
    unitShort: p.unitShort,
    unitAcc: p.unitAcc,
    perUnitShort: p.perUnitShort,
    perUnitLabel: p.perUnitLabel,
    perUnitTitle: p.perUnitTitle,
    metricField: p.metricField,
    hasHouseTypes: p.hasHouseTypes,
    breakdown: p.breakdown,
    breakdownTitle: p.breakdownTitle,
    breakdownColumn: p.breakdownColumn,
    port: p.port,
    dataDir: p.dataDir,
  };
}
