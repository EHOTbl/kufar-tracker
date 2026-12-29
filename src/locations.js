// Справочник географии Kufar: области (rgn) → города, районы и «Другие города» (ar).
// Данные взяты из фильтра «Город / Район» на re.kufar.by (initialState.location).
// kind: city — город, district — район (для Минска — районы города), other — «Другие города» области.

export const REGIONS = [
  { code: 1, name: 'Брестская область' },
  { code: 2, name: 'Гомельская область' },
  { code: 3, name: 'Гродненская область' },
  { code: 4, name: 'Могилёвская область' },
  { code: 5, name: 'Минская область' },
  { code: 6, name: 'Витебская область' },
  { code: 7, name: 'Минск' },
];

export const REGION_NAME = Object.fromEntries(REGIONS.map((r) => [r.code, r.name]));

// Порядок внутри области — как на Kufar (сначала областной центр, затем остальные).
// ВАЖНО: id городов/районов уникальны по всей стране, поэтому принадлежность области однозначна.
export const REGION_AREAS = {
  1: [
    { id: 1, name: 'Брест', kind: 'city' },
    { id: 150, name: 'Брестский район', kind: 'district' },
    { id: 37, name: 'Барановичи', kind: 'city' },
    { id: 38, name: 'Береза', kind: 'city' },
    { id: 123, name: 'Белоозёрск', kind: 'city' },
    { id: 148, name: 'Высокое', kind: 'city' },
    { id: 48, name: 'Ганцевичи', kind: 'city' },
    { id: 159, name: 'Городище', kind: 'city' },
    { id: 147, name: 'Давид - Городок', kind: 'city' },
    { id: 49, name: 'Дрогичин', kind: 'city' },
    { id: 50, name: 'Жабинка', kind: 'city' },
    { id: 51, name: 'Иваново', kind: 'city' },
    { id: 52, name: 'Ивацевичи', kind: 'city' },
    { id: 53, name: 'Каменец', kind: 'city' },
    { id: 2, name: 'Кобрин', kind: 'city' },
    { id: 3, name: 'Лунинец', kind: 'city' },
    { id: 54, name: 'Ляховичи', kind: 'city' },
    { id: 55, name: 'Малорита', kind: 'city' },
    { id: 146, name: 'Микашевичи', kind: 'city' },
    { id: 4, name: 'Пинск', kind: 'city' },
    { id: 56, name: 'Пружаны', kind: 'city' },
    { id: 160, name: 'Ружаны', kind: 'city' },
    { id: 57, name: 'Столин', kind: 'city' },
    { id: 161, name: 'Телеханы', kind: 'city' },
    { id: 31, name: 'Другие города', kind: 'other' },
  ],
  2: [
    { id: 5, name: 'Гомель', kind: 'city' },
    { id: 152, name: 'Гомельский район', kind: 'district' },
    { id: 162, name: 'Большевик', kind: 'city' },
    { id: 128, name: 'Брагин', kind: 'city' },
    { id: 58, name: 'Буда-Кошелево', kind: 'city' },
    { id: 149, name: 'Василевичи', kind: 'city' },
    { id: 59, name: 'Ветка', kind: 'city' },
    { id: 60, name: 'Добруш', kind: 'city' },
    { id: 61, name: 'Ельск', kind: 'city' },
    { id: 62, name: 'Житковичи', kind: 'city' },
    { id: 6, name: 'Жлобин', kind: 'city' },
    { id: 63, name: 'Калинковичи', kind: 'city' },
    { id: 129, name: 'Корма', kind: 'city' },
    { id: 163, name: 'Костюковка', kind: 'city' },
    { id: 130, name: 'Лельчицы', kind: 'city' },
    { id: 131, name: 'Лоев', kind: 'city' },
    { id: 7, name: 'Мозырь', kind: 'city' },
    { id: 132, name: 'Октябрьский', kind: 'city' },
    { id: 64, name: 'Наровля', kind: 'city' },
    { id: 164, name: 'Паричи', kind: 'city' },
    { id: 65, name: 'Петриков', kind: 'city' },
    { id: 8, name: 'Речица', kind: 'city' },
    { id: 66, name: 'Рогачев', kind: 'city' },
    { id: 39, name: 'Светлогорск', kind: 'city' },
    { id: 165, name: 'Тереховка', kind: 'city' },
    { id: 166, name: 'Туров', kind: 'city' },
    { id: 167, name: 'Уваровичи', kind: 'city' },
    { id: 67, name: 'Хойники', kind: 'city' },
    { id: 68, name: 'Чечерск', kind: 'city' },
    { id: 32, name: 'Другие города', kind: 'other' },
  ],
  3: [
    { id: 9, name: 'Гродно', kind: 'city' },
    { id: 153, name: 'Гродненский район', kind: 'district' },
    { id: 168, name: 'Большая Берестовица', kind: 'city' },
    { id: 69, name: 'Березовка', kind: 'city' },
    { id: 133, name: 'Берестовица', kind: 'city' },
    { id: 40, name: 'Волковыск', kind: 'city' },
    { id: 134, name: 'Вороново', kind: 'city' },
    { id: 70, name: 'Дятлово', kind: 'city' },
    { id: 135, name: 'Зельва', kind: 'city' },
    { id: 71, name: 'Ивье', kind: 'city' },
    { id: 136, name: 'Кореличи', kind: 'city' },
    { id: 169, name: 'Красносельский', kind: 'city' },
    { id: 10, name: 'Лида', kind: 'city' },
    { id: 72, name: 'Мосты', kind: 'city' },
    { id: 170, name: 'Мир', kind: 'city' },
    { id: 73, name: 'Новогрудок', kind: 'city' },
    { id: 74, name: 'Островец', kind: 'city' },
    { id: 75, name: 'Ошмяны', kind: 'city' },
    { id: 171, name: 'Радунь', kind: 'city' },
    { id: 172, name: 'Россь', kind: 'city' },
    { id: 76, name: 'Свислочь', kind: 'city' },
    { id: 77, name: 'Скидель', kind: 'city' },
    { id: 11, name: 'Слоним', kind: 'city' },
    { id: 41, name: 'Сморгонь', kind: 'city' },
    { id: 78, name: 'Щучин', kind: 'city' },
    { id: 33, name: 'Другие города', kind: 'other' },
  ],
  4: [
    { id: 13, name: 'Могилев', kind: 'city' },
    { id: 154, name: 'Могилевский район', kind: 'district' },
    { id: 137, name: 'Белыничи', kind: 'city' },
    { id: 12, name: 'Бобруйск', kind: 'city' },
    { id: 79, name: 'Быхов', kind: 'city' },
    { id: 80, name: 'Глуск', kind: 'city' },
    { id: 42, name: 'Горки', kind: 'city' },
    { id: 138, name: 'Дрибин', kind: 'city' },
    { id: 173, name: 'Елизово', kind: 'city' },
    { id: 81, name: 'Кировск', kind: 'city' },
    { id: 82, name: 'Климовичи', kind: 'city' },
    { id: 83, name: 'Кличев', kind: 'city' },
    { id: 139, name: 'Краснополье', kind: 'city' },
    { id: 140, name: 'Круглое', kind: 'city' },
    { id: 84, name: 'Костюковичи', kind: 'city' },
    { id: 43, name: 'Кричев', kind: 'city' },
    { id: 85, name: 'Мстиславль', kind: 'city' },
    { id: 14, name: 'Осиповичи', kind: 'city' },
    { id: 86, name: 'Славгород', kind: 'city' },
    { id: 87, name: 'Чаусы', kind: 'city' },
    { id: 88, name: 'Чериков', kind: 'city' },
    { id: 89, name: 'Шклов', kind: 'city' },
    { id: 141, name: 'Хотимск', kind: 'city' },
    { id: 34, name: 'Другие города', kind: 'other' },
  ],
  5: [
    { id: 142, name: 'Минский район', kind: 'district' },
    { id: 91, name: 'Березино', kind: 'city' },
    { id: 15, name: 'Борисов', kind: 'city' },
    { id: 158, name: 'Боровляны', kind: 'city' },
    { id: 92, name: 'Вилейка', kind: 'city' },
    { id: 93, name: 'Воложин', kind: 'city' },
    { id: 174, name: 'Городея', kind: 'city' },
    { id: 94, name: 'Дзержинск', kind: 'city' },
    { id: 182, name: 'Ждановичи', kind: 'city' },
    { id: 44, name: 'Жодино', kind: 'city' },
    { id: 143, name: 'Заславль', kind: 'city' },
    { id: 175, name: 'Зеленый Бор', kind: 'city' },
    { id: 176, name: 'Ивенец', kind: 'city' },
    { id: 95, name: 'Клецк', kind: 'city' },
    { id: 96, name: 'Копыль', kind: 'city' },
    { id: 97, name: 'Крупки', kind: 'city' },
    { id: 98, name: 'Логойск', kind: 'city' },
    { id: 99, name: 'Любань', kind: 'city' },
    { id: 122, name: 'Марьина Горка', kind: 'city' },
    { id: 180, name: 'Мачулищи', kind: 'city' },
    { id: 16, name: 'Молодечно', kind: 'city' },
    { id: 100, name: 'Мядель', kind: 'city' },
    { id: 101, name: 'Несвиж', kind: 'city' },
    { id: 156, name: 'Плещеницы', kind: 'city' },
    { id: 157, name: 'Радошковичи', kind: 'city' },
    { id: 145, name: 'Руденск', kind: 'city' },
    { id: 17, name: 'Слуцк', kind: 'city' },
    { id: 102, name: 'Смолевичи', kind: 'city' },
    { id: 177, name: 'Смиловичи', kind: 'city' },
    { id: 45, name: 'Солигорск', kind: 'city' },
    { id: 178, name: 'Старобин', kind: 'city' },
    { id: 103, name: 'Старые Дороги', kind: 'city' },
    { id: 104, name: 'Столбцы', kind: 'city' },
    { id: 105, name: 'Узда', kind: 'city' },
    { id: 144, name: 'Фаниполь', kind: 'city' },
    { id: 106, name: 'Червень', kind: 'city' },
    { id: 35, name: 'Другие города', kind: 'other' },
  ],
  6: [
    { id: 18, name: 'Витебск', kind: 'city' },
    { id: 151, name: 'Витебский район', kind: 'district' },
    { id: 125, name: 'Бешенковичи', kind: 'city' },
    { id: 107, name: 'Барань', kind: 'city' },
    { id: 108, name: 'Браслав', kind: 'city' },
    { id: 155, name: 'Браславский район', kind: 'district' },
    { id: 109, name: 'Верхнедвинск', kind: 'city' },
    { id: 179, name: 'Ветрино', kind: 'city' },
    { id: 110, name: 'Глубокое', kind: 'city' },
    { id: 111, name: 'Городок', kind: 'city' },
    { id: 112, name: 'Докшицы', kind: 'city' },
    { id: 113, name: 'Дубровно', kind: 'city' },
    { id: 181, name: 'Коханово', kind: 'city' },
    { id: 114, name: 'Лепель', kind: 'city' },
    { id: 115, name: 'Лиозно', kind: 'city' },
    { id: 116, name: 'Миоры', kind: 'city' },
    { id: 117, name: 'Новолукомль', kind: 'city' },
    { id: 46, name: 'Новополоцк', kind: 'city' },
    { id: 19, name: 'Орша', kind: 'city' },
    { id: 20, name: 'Полоцк', kind: 'city' },
    { id: 47, name: 'Поставы', kind: 'city' },
    { id: 118, name: 'Россоны', kind: 'city' },
    { id: 119, name: 'Сенно', kind: 'city' },
    { id: 120, name: 'Толочин', kind: 'city' },
    { id: 126, name: 'Ушачи', kind: 'city' },
    { id: 121, name: 'Чашники', kind: 'city' },
    { id: 127, name: 'Шарковщина', kind: 'city' },
    { id: 124, name: 'Шумилино', kind: 'city' },
    { id: 36, name: 'Другие города', kind: 'other' },
  ],
  7: [
    { id: 22, name: 'Центральный', kind: 'district' },
    { id: 23, name: 'Советский', kind: 'district' },
    { id: 24, name: 'Первомайский', kind: 'district' },
    { id: 25, name: 'Партизанский', kind: 'district' },
    { id: 26, name: 'Заводской', kind: 'district' },
    { id: 27, name: 'Ленинский', kind: 'district' },
    { id: 28, name: 'Октябрьский', kind: 'district' },
    { id: 29, name: 'Московский', kind: 'district' },
    { id: 30, name: 'Фрунзенский', kind: 'district' },
  ],
};

export const AREA_BY_ID = new Map();
for (const [rgn, list] of Object.entries(REGION_AREAS)) {
  for (const a of list) AREA_BY_ID.set(a.id, { ...a, regionCode: Number(rgn) });
}

export const AREA_NAME = Object.fromEntries([...AREA_BY_ID].map(([id, a]) => [id, a.name]));

export function areasForRegion(regionCode) {
  return REGION_AREAS[Number(regionCode)] || [];
}

const normalizeAreaName = (name) =>
  String(name || '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/\s*-\s*/g, '-')
    .replace(/\s+/g, ' ')
    .trim();

/** Ищет id города/района Kufar по названию внутри области (для миграции старых данных) */
export function findAreaIdByName(regionCode, name) {
  const needle = normalizeAreaName(name);
  if (!needle) return null;
  const hit = areasForRegion(regionCode).find((a) => normalizeAreaName(a.name) === needle);
  return hit ? hit.id : null;
}

/** Id городов/районов, выбранных в настройках для конкретной области */
export function selectedAreasOfRegion(settings, regionCode) {
  const selected = new Set((settings.areas || []).map(Number));
  return areasForRegion(regionCode).filter((a) => selected.has(a.id));
}

/** Подпись выбранной географии: «Могилёвская область · Могилев» */
export function geographyLabel(settings) {
  const regions = [...(settings.regions || [])].sort((a, b) => a - b);
  if (!regions.length) return 'Вся Беларусь';
  const describeRegion = (rgn) => selectedAreasOfRegion(settings, rgn).map((a) => a.name);
  if (regions.length === 1) {
    const [rgn] = regions;
    const names = describeRegion(rgn);
    return names.length ? `${REGION_NAME[rgn]} · ${names.join(', ')}` : REGION_NAME[rgn];
  }
  const parts = regions.map((rgn) => {
    const names = describeRegion(rgn);
    const short = REGION_NAME[rgn].replace(' область', '');
    return names.length ? `${short}: ${names.join(', ')}` : short;
  });
  return parts.join('; ');
}

/** Название города/района для переключателей; для «Других городов» уточняем область */
export function areaLabel(areaId, { withRegion = false } = {}) {
  const a = AREA_BY_ID.get(Number(areaId));
  if (!a) return '';
  if (withRegion || a.name === 'Другие города') {
    return `${a.name} (${REGION_NAME[a.regionCode].replace(' область', '')})`;
  }
  return a.name;
}
