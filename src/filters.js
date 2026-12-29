import { AREA_BY_ID } from './locations.js';
import { PROFILE } from './config.js';

/**
 * Подходит ли объявление под выбранную географию (области + города/районы).
 * Если для области выбраны города/районы — учитываются только они; если не выбрано ничего — вся область.
 */
export function inGeography(l, s) {
  const regions = s.regions || [];
  const regionCode = Number(l.region_code);
  if (regions.length && !regions.includes(regionCode)) return false;
  const areaIds = (s.areas || [])
    .map(Number)
    .filter((id) => AREA_BY_ID.has(id) && AREA_BY_ID.get(id).regionCode === regionCode);
  if (areaIds.length) {
    if (l.area_code == null) return false;
    return areaIds.includes(Number(l.area_code));
  }
  return true;
}

/**
 * Подешевело ли объявление с начала наблюдения: текущая цена ниже начальной.
 * Сравниваем в валюте продавца (USD/BYN/EUR), чтобы колебания курса не считались снижением.
 */
export function isPriceDown(l) {
  if (!l) return false;
  const cur = String(l.currency || '').toUpperCase();
  const native = cur === 'USD' || cur === 'BYR' || cur === 'BYN' || cur === 'EUR';
  if (native && l.price_native != null && l.initial_price_native != null) {
    return Number(l.price_native) < Number(l.initial_price_native);
  }
  return l.price_usd != null && l.initial_price_usd != null && Number(l.price_usd) < Number(l.initial_price_usd);
}

/** Локальные фильтры (тип дома, цена, площадь, участок, сниженные, от хозяина) — без учёта географии */
export function matchesLocalFilters(l, s) {
  if (!l) return false;
  if (s.onlyPriceDown && !isPriceDown(l)) return false;
  if (s.onlyOwner && l.company_ad) return false;
  if (PROFILE.hasHouseTypes) {
    if (s.houseTypes && s.houseTypes.length) {
      if (!s.houseTypes.map(String).includes(String(l.house_type_code ?? ''))) return false;
    }
  }
  const price = l.price_usd ?? 0;
  if (s.priceMinUsd != null && !(price > 0 && price >= s.priceMinUsd)) return false;
  if (s.priceMaxUsd != null && !(price > 0 && price <= s.priceMaxUsd)) return false;
  if (PROFILE.hasHouseTypes) {
    if (s.sizeMin != null && !(l.size_m2 != null && l.size_m2 >= s.sizeMin)) return false;
    if (s.sizeMax != null && !(l.size_m2 != null && l.size_m2 <= s.sizeMax)) return false;
  }
  // Для участков plot_sotki — площадь участка (основной фильтр площади), для домов — «участок»
  if (s.plotMin != null && !(l.plot_sotki != null && l.plot_sotki >= s.plotMin)) return false;
  if (s.plotMax != null && !(l.plot_sotki != null && l.plot_sotki <= s.plotMax)) return false;
  return true;
}

/** Проверяет, подходит ли объявление под настройки: география + локальные фильтры */
export function matchesSettingsFilters(l, s) {
  return inGeography(l, s) && matchesLocalFilters(l, s);
}

/** Есть ли вообще активные локальные фильтры (кроме географии) */
export function hasLocalFilters(s) {
  return !!(
    (PROFILE.hasHouseTypes && s.houseTypes && s.houseTypes.length) ||
    s.priceMinUsd != null ||
    s.priceMaxUsd != null ||
    (PROFILE.hasHouseTypes && (s.sizeMin != null || s.sizeMax != null)) ||
    s.plotMin != null ||
    s.plotMax != null ||
    s.onlyPriceDown ||
    s.onlyOwner
  );
}

export function describeFilters(s) {
  const parts = [];
  if (PROFILE.hasHouseTypes && s.houseTypes && s.houseTypes.length) parts.push(`типы: ${s.houseTypes.join(', ')}`);
  if (s.priceMinUsd != null || s.priceMaxUsd != null) {
    parts.push(`цена: ${s.priceMinUsd != null ? s.priceMinUsd.toLocaleString('ru-RU') : '0'}–${s.priceMaxUsd != null ? s.priceMaxUsd.toLocaleString('ru-RU') : '∞'} $`);
  }
  if (PROFILE.hasHouseTypes && (s.sizeMin != null || s.sizeMax != null)) {
    parts.push(`площадь: ${s.sizeMin ?? '0'}–${s.sizeMax ?? '∞'} м²`);
  }
  if (s.plotMin != null || s.plotMax != null) {
    const label = PROFILE.hasHouseTypes ? 'участок' : 'площадь участка';
    parts.push(`${label}: ${s.plotMin ?? '0'}–${s.plotMax ?? '∞'} сот.`);
  }
  if (s.onlyPriceDown) parts.push('только сниженные в цене');
  if (s.onlyOwner) parts.push('только от хозяина');
  return parts.join(' · ');
}
