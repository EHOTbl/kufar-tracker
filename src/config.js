import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { REGIONS, REGION_NAME, AREA_BY_ID } from './locations.js';
import { PROFILES, resolveProfile, publicProfile } from './profiles.js';

export { REGIONS, REGION_NAME, PROFILES, resolveProfile, publicProfile };
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Профиль приложения: houses (дома) или land (участки). По умолчанию — дома.
export const PROFILE = resolveProfile(process.env.KUFAR_PROFILE);
export const PROFILE_KEY = PROFILE.key;

export const DATA_DIR = process.env.KUFAR_DATA_DIR || path.join(ROOT, PROFILE.dataDir);
export const DB_PATH = path.join(DATA_DIR, 'kufar.db');
export const PUBLIC_DIR = path.join(ROOT, 'public');

export const PORT = Number(process.env.PORT || PROFILE.port);
export const HOST = process.env.HOST || '127.0.0.1';

// Внутренний API, который использует сам сайт re.kufar.by
export const API_URL = 'https://api.kufar.by/search-api/v2/search/rendered-paginated';
export const HOUSES_CATEGORY = PROFILE.kufarCategory; // категория Kufar из профиля (дома 1020 / участки 1080)
export const IMAGE_BASE = 'https://rms.kufar.by/v1/gallery/';

// В API Kufar значения региона отличаются от алфавитного порядка
export const REGION_BY_NAME = {
  'Брестская область': 1,
  'Гомельская область': 2,
  'Гродненская область': 3,
  'Могилевская область': 4,
  'Могилёвская область': 4,
  'Минская область': 5,
  'Витебская область': 6,
  'Минск': 7,
};

export const HOUSE_TYPES = PROFILE.houseTypes.map((t) => ({ ...t }));

export const HOUSE_TYPE_NAME = Object.fromEntries(HOUSE_TYPES.map((t) => [t.code, t.name]));

export const MIN_INTERVAL_MIN = 10;
export const MAX_INTERVAL_MIN = 24 * 60;

// География по умолчанию: Могилёвская область, город Могилев (id 13 в Kufar).
export const DEFAULT_REGION_CODE = 4;
export const DEFAULT_AREA_IDS = [13];

export const DEFAULT_SETTINGS = {
  regions: [DEFAULT_REGION_CODE],
  areas: [...DEFAULT_AREA_IDS], // выбранные города/районы (id Kufar); пусто = вся область
  houseTypes: [], // пусто = все типы
  priceMinUsd: null,
  priceMaxUsd: null,
  sizeMin: null,
  sizeMax: null,
  plotMin: null,
  plotMax: null,
  onlyPriceDown: false, // показывать только объявления, цена которых ниже начальной
  onlyOwner: false, // показывать только объявления от собственника (без агентств и компаний)
  priceChangeMinUsd: 100, // минимальное изменение цены (USD), чтобы считать его изменением
  priceChangeMinByn: 300, // минимальное изменение цены (BYN)
  scanIntervalMin: 60,
  scanRealt: true, // сканировать также Realt.by и привязывать дубли к Kufar
  scanIrr: true, // сканировать также irr.by
  scanDomovita: true, // сканировать также domovita.by
  scanGohome: true, // сканировать также gohome.by
  scanRealty: true, // сканировать также realty.by (aria.by)
  telegramToken: '',
  telegramChatId: '',
  notify: { new: true, priceDown: true, priceUp: false, removed: false },
  backupEnabled: false, // раз в день сохранять архив базы
  backupYandexToken: '', // OAuth-токен Яндекс Диска (пусто — архив только в Telegram)
  backupTelegram: false, // отправлять архив файлом в Telegram
};

const toNumOrNull = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

export function normalizeSettings(input) {
  const s = { ...structuredClone(DEFAULT_SETTINGS), ...(input || {}) };

  const regions = Array.isArray(s.regions)
    ? [...new Set(s.regions.map(Number).filter((c) => REGION_NAME[c]))].sort((a, b) => a - b)
    : [];
  s.regions = regions.length ? regions : [...DEFAULT_SETTINGS.regions];

  // Города/районы оставляем только те, что относятся к выбранным областям
  const regionSet = new Set(s.regions);
  const rawAreas = Array.isArray(s.areas) ? s.areas : DEFAULT_SETTINGS.areas;
  s.areas = [
    ...new Set(rawAreas.map(Number).filter((id) => AREA_BY_ID.has(id) && regionSet.has(AREA_BY_ID.get(id).regionCode))),
  ].sort((a, b) => a - b);

  s.houseTypes = Array.isArray(s.houseTypes)
    ? [...new Set(s.houseTypes.map(String).filter((c) => HOUSE_TYPE_NAME[c]))]
    : [];

  for (const key of ['priceMinUsd', 'priceMaxUsd', 'sizeMin', 'sizeMax', 'plotMin', 'plotMax']) {
    s[key] = toNumOrNull(s[key]);
    if (s[key] !== null && s[key] < 0) s[key] = null;
  }
  // Для участков основной фильтр площади — площадь участка (plotMin/plotMax), «площадь дома» не используется
  if (PROFILE.metricField === 'plot_sotki') {
    s.sizeMin = null;
    s.sizeMax = null;
  }
  const swap = (a, b) => {
    if (s[a] !== null && s[b] !== null && s[a] > s[b]) [s[a], s[b]] = [s[b], s[a]];
  };
  swap('priceMinUsd', 'priceMaxUsd');
  swap('sizeMin', 'sizeMax');
  swap('plotMin', 'plotMax');

  s.scanIntervalMin = Math.min(
    MAX_INTERVAL_MIN,
    Math.max(MIN_INTERVAL_MIN, Math.round(toNumOrNull(s.scanIntervalMin) ?? DEFAULT_SETTINGS.scanIntervalMin)),
  );

  s.priceChangeMinUsd = Math.max(0, Math.round(toNumOrNull(s.priceChangeMinUsd) ?? DEFAULT_SETTINGS.priceChangeMinUsd));
  s.priceChangeMinByn = Math.max(0, Math.round(toNumOrNull(s.priceChangeMinByn) ?? DEFAULT_SETTINGS.priceChangeMinByn));

  // По умолчанию сканирование дополнительных площадок включено; выключается только явным false
  s.scanRealt = s.scanRealt !== false;
  s.scanIrr = s.scanIrr !== false;
  s.scanDomovita = s.scanDomovita !== false;
  s.scanGohome = s.scanGohome !== false;
  s.scanRealty = s.scanRealty !== false;

  s.onlyPriceDown = s.onlyPriceDown === true;
  s.onlyOwner = s.onlyOwner === true;

  s.telegramToken = String(s.telegramToken || '').trim();
  s.telegramChatId = String(s.telegramChatId || '').trim();

  s.backupEnabled = s.backupEnabled === true;
  s.backupYandexToken = String(s.backupYandexToken || '').trim();
  s.backupTelegram = s.backupTelegram === true;
  s.notify = { ...DEFAULT_SETTINGS.notify, ...(s.notify || {}) };
  for (const k of Object.keys(DEFAULT_SETTINGS.notify)) s.notify[k] = !!s.notify[k];

  return s;
}
