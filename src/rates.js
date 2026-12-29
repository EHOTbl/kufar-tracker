/**
 * Курс доллара НБРБ (официальный). Нужен для площадок, которые отдают цены только
 * в белорусских рублях (irr.by) или в BYN/USD без явной «родной» валюты.
 * Курс кэшируется в памяти на несколько часов; при сбое API используем последний известный.
 */
const TTL_MS = 6 * 60 * 60 * 1000;
let cached = { rate: null, ts: 0 };

const HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'application/json',
};

export async function getUsdRate({ force = false } = {}) {
  if (!force && cached.rate && Date.now() - cached.ts < TTL_MS) return cached.rate;
  try {
    const res = await fetch('https://api.nbrb.by/ExRates/Rates?Periodicity=0', {
      headers: HEADERS,
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const list = await res.json();
    const usd = Array.isArray(list) ? list.find((r) => String(r?.Cur_Abbreviation || '').toUpperCase() === 'USD') : null;
    const scale = Number(usd?.Cur_Scale) || 1;
    const rate = Number(usd?.Cur_OfficialRate) / scale;
    if (!(rate > 0)) throw new Error('в ответе нет курса USD');
    cached = { rate, ts: Date.now() };
    return rate;
  } catch (err) {
    if (cached.rate) return cached.rate;
    throw new Error(`Не удалось получить курс USD НБРБ: ${err?.message || err}`);
  }
}

/** Только для тестов/офлайн-проверок: зафиксировать курс без сетевого запроса */
export function setUsdRateForTests(rate) {
  cached = { rate: Number(rate) > 0 ? Number(rate) : null, ts: Date.now() };
}

export function resetUsdRateCache() {
  cached = { rate: null, ts: 0 };
}
