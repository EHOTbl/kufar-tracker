import { areasForRegion } from './locations.js';

/** Нормализация названий географии: регистр, ё→е, пробелы, дефисы */
export const normGeo = (s) =>
  String(s || '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[«»"'`]/g, '')
    .replace(/[.,]/g, ' ')
    .replace(/\s*-\s*/g, '-')
    .replace(/\s+/g, ' ')
    .trim();

/** «Могилевский р-н» / «Могилевский район» → «могилевский» */
export function stripDistrictWord(name) {
  return normGeo(name)
    .replace(/\s+(район|р-н)$/, '')
    .trim();
}

/** Код района Kufar по названию района («Могилевский р-н» → 154, «Осиповичский р-н» → Осиповичи) */
export function districtAreaCode(regionCode, districtName) {
  const region = Number(regionCode);
  const areas = areasForRegion(region);
  if (!areas.length) return null;
  const dist = stripDistrictWord(districtName);
  if (!dist) return null;
  if (region === 7) {
    const md = areas.find((a) => a.kind === 'district' && normGeo(a.name) === dist);
    return md ? md.id : null;
  }
  const d = areas.find((a) => a.kind === 'district' && stripDistrictWord(a.name) === dist);
  if (d) return d.id;
  // Районный центр: «Осиповичский» → «Осиповичи», «Глусский» → «Глуск», «Крупский» → «Крупки»
  const stem = dist.replace(/(ский|цкий|ской|ый|ий|ой)$/, '');
  if (stem.length >= 4) {
    const c = areas.find((a) => a.kind === 'city' && normGeo(a.name).startsWith(stem));
    if (c) return c.id;
  }
  return null;
}

/** Код города Kufar по названию (точное совпадение) */
export function cityAreaCode(regionCode, cityName) {
  const region = Number(regionCode);
  const city = normGeo(cityName);
  if (!city || region === 7) return null;
  const c = areasForRegion(region).find((a) => a.kind === 'city' && normGeo(a.name) === city);
  return c ? c.id : null;
}

/**
 * Код города/района Kufar по названию города и района (для irr.by и domovita.by).
 * Логика как у Realt.by: сначала город (точное совпадение), потом район,
 * затем районный центр по прилагательному («Осиповичский р-н» → «Осиповичи»),
 * иначе «Другие города» области.
 */
export function findAreaByNames(regionCode, { cityName = '', districtName = '' } = {}) {
  const region = Number(regionCode);
  const areas = areasForRegion(region);
  if (!areas.length) return null;

  // Минск: в Kufar районы города
  if (region === 7) return districtAreaCode(region, districtName);

  const c = cityAreaCode(region, cityName);
  if (c != null) return c;
  const d = districtAreaCode(region, districtName);
  if (d != null) return d;
  const other = areas.find((a) => a.kind === 'other');
  return other ? other.id : null;
}

/** Подходит ли гео объекта выбранной в настройках географии (области + города/районы) */
export function geoInSettings(geo, settings) {
  const region = Number(geo?.region_code);
  const regions = (settings?.regions || []).map(Number);
  if (!regions.includes(region)) return false;
  const selected = new Set((settings?.areas || []).map(Number));
  if (!selected.size) return true;
  const restricted = areasForRegion(region).some((a) => selected.has(a.id));
  if (!restricted) return true; // в этом регионе города/районы не выбирали — берём всю область
  return geo?.area_code != null && selected.has(Number(geo.area_code));
}

// Название области (как пишут площадки) → код области Kufar
const OBLAST_NAME = {
  брестская: 1,
  гомельская: 2,
  гродненская: 3,
  могилевская: 4,
  минская: 5,
  витебская: 6,
};

/** «МОГИЛЕВСКАЯ ОБЛАСТЬ» / «Могилевская обл.» → 4, «МИНСК» / «г. Минск» → 7 */
export function regionCodeFromOblastName(name) {
  const n = normGeo(name);
  if (!n) return null;
  if (/^(?:г\s+)?минск$/.test(n) || /^город минск$/.test(n)) return 7;
  const hit = Object.keys(OBLAST_NAME).find((k) => n.includes(k));
  return hit ? OBLAST_NAME[hit] : null;
}

/** Код области по слагу domovita: mogilevskaya-oblast → 4 (minsk без «-oblast» → 7) */
export function regionCodeFromDomovitaSlug(slug) {
  const s = String(slug || '').toLowerCase();
  if (!s) return null;
  if (s === 'minsk' || s === 'minsk-city') return 7;
  const map = {
    'brestskaya-oblast': 1,
    'gomelskaya-oblast': 2,
    'grodnenskaya-oblast': 3,
    'mogilevskaya-oblast': 4,
    'minskaya-oblast': 5,
    'vitebskaya-oblast': 6,
  };
  return map[s] || null;
}

// Транслитерация для слагов domovita.by (латиница сайта: й→yi, ё→e, ь/ъ опускаются)
const TRANSLIT = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'yi',
  к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f',
  х: 'h', ц: 'c', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
};

export function translitRu(name) {
  return String(name || '')
    .toLowerCase()
    .split('')
    .map((ch) => (ch in TRANSLIT ? TRANSLIT[ch] : /[a-z0-9-]/.test(ch) ? ch : ''))
    .join('')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

/** «Могилевский район» → mogilevskiyi-rayion (слаг района на domovita.by) */
export function domovitaDistrictSlug(kufarName) {
  const base = String(kufarName || '')
    .replace(/\s+(район|р-н)$/i, '')
    .trim();
  return `${translitRu(base)}-rayion`;
}

/** «Могилев» → mogilev (слаг города на domovita.by) */
export function domovitaCitySlug(name) {
  return translitRu(name);
}
