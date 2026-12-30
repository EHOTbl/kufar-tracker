/* Kufar Дом Трекер — клиентская часть (без зависимостей) */

// ---------------------------------------------------------------------------
// Утилиты
// ---------------------------------------------------------------------------

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const NBSP = '\u00A0';
const fmtInt = (n) => (n == null || !Number.isFinite(Number(n)) ? '—' : Math.round(Number(n)).toLocaleString('ru-RU'));
const fmtUsd = (n) => (n == null || !Number.isFinite(Number(n)) ? '—' : `${fmtInt(n)}${NBSP}$`);
const fmtByn = (n) => (n == null || !Number.isFinite(Number(n)) ? '—' : `${fmtInt(n)}${NBSP}Br`);
const fmtEur = (n) => (n == null || !Number.isFinite(Number(n)) ? '—' : `${fmtInt(n)}${NBSP}€`);
const fmtNum = (n, digits = 1) =>
  n == null || !Number.isFinite(Number(n))
    ? '—'
    : Number(n).toLocaleString('ru-RU', { maximumFractionDigits: digits, minimumFractionDigits: 0 });

/** Сумма в валюте продавца (USD / BYR-BYН / EUR) */
function fmtNativeMoney(n, currency) {
  if (n == null || !Number.isFinite(Number(n))) return '—';
  const c = String(currency || '').toUpperCase();
  if (c === 'BYR' || c === 'BYN') return fmtByn(n);
  if (c === 'EUR') return fmtEur(n);
  if (c === 'USD') return fmtUsd(n);
  return `${fmtInt(n)}${NBSP}${c}`;
}

function fmtMoneyByKey(n, key) {
  if (key === 'byn') return fmtByn(n);
  if (key === 'eur') return fmtEur(n);
  return fmtUsd(n);
}

const SOURCE_LABEL = { kufar: 'Kufar', realt: 'Realt.by', irr: 'IRR.BY', domovita: 'Domovita.by', gohome: 'GoHome.by', realty: 'Realty.by' };
const SOURCE_KEYS = ['kufar', 'realt', 'irr', 'domovita', 'gohome', 'realty'];
/** CSS-класс площадки (kufar / realt / irr / domovita) */
const sourceClass = (src) => (SOURCE_KEYS.includes(src) ? src : 'kufar');
const sourceLabel = (src) => SOURCE_LABEL[src] || 'Kufar';
const sourcePill = (src) =>
  `<span class="pill src ${sourceClass(src)}">${esc(sourceLabel(src))}</span>`;

const daysWord = (n) => {
  const v = Math.abs(Number(n)) || 0;
  const mod10 = v % 10;
  const mod100 = v % 100;
  if (mod10 === 1 && mod100 !== 11) return 'день';
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return 'дня';
  return 'дней';
};
const fmtSoldDays = (days) => (days == null ? '' : `продаётся ${fmtInt(days)} ${daysWord(days)}`);

/** Подпись разницы цен с другой площадкой: «на 5 000 $ дешевле (20%)» */
function priceDiffText(src) {
  if (src.price_diff_usd == null || !src.price_differs) return '';
  const cheaper = src.price_diff_usd < 0;
  const abs = Math.abs(src.price_diff_usd);
  const pct = src.price_diff_pct != null ? ` (${fmtNum(src.price_diff_pct, 1)}%)` : '';
  return `на ${fmtUsd(abs)} ${cheaper ? 'дешевле' : 'дороже'}${pct}`;
}

function prevRemovedPriceLabel(l) {
  const native = l?.prev_removed_price_native;
  const cur = l?.prev_removed_currency || l?.currency || '';
  if (native != null && Number(native) > 0) return fmtNativeMoney(native, cur);
  if (l?.prev_removed_price_usd != null && Number(l.prev_removed_price_usd) > 0) return fmtUsd(l.prev_removed_price_usd);
  return '';
}

function reappearedNote(l) {
  if (!l || l.status !== 'active') return '';
  const prev = prevRemovedPriceLabel(l);
  if (!prev) return '';
  const when = l.prev_removed_at ? `, снято ${fmtDate(l.prev_removed_at)}` : '';
  return `Вернулось в продажу · до снятия ${prev}${when}`;
}

const fmtDate = (iso, opts) =>
  iso ? new Date(iso).toLocaleDateString('ru-RU', opts || { day: 'numeric', month: 'short' }) : '—';
const fmtDateFull = (iso) =>
  iso ? new Date(iso).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' }) : '—';
const fmtTime = (iso) => (iso ? new Date(iso).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }) : '—');
const fmtDateTime = (iso) =>
  iso
    ? new Date(iso).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })
    : '—';

function timeAgo(iso) {
  if (!iso) return '—';
  const diff = Date.now() - Date.parse(iso);
  if (diff < 60000) return 'только что';
  const m = Math.floor(diff / 60000);
  if (m < 60) return `${m} мин назад`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} ч назад`;
  const d = Math.floor(h / 24);
  if (d === 1) return 'вчера';
  if (d < 30) return `${d} дн назад`;
  return fmtDate(iso, { day: 'numeric', month: 'short', year: 'numeric' });
}

async function api(path, opts) {
  const res = await fetch(path, {
    ...opts,
    headers: { 'Content-Type': 'application/json', ...(opts?.headers || {}) },
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok) throw new Error(data?.error || `Ошибка сервера (${res.status})`);
  return data;
}

function showToast(text, kind = 'ok') {
  const root = $('#toast-root');
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = text;
  root.appendChild(el);
  setTimeout(() => el.classList.add('hide'), 3200);
  setTimeout(() => el.remove(), 3700);
}

const COLORS = { accent: '#1d7a4c', down: '#15803d', up: '#c2410c', muted: '#7a8d83', blue: '#1d4ed8' };

// ---------------------------------------------------------------------------
// Состояние
// ---------------------------------------------------------------------------

const PREF_HIGHLIGHT_SOURCES = 'kufarTracker.highlightSources';

function loadPref(key, fallback) {
  try {
    const v = localStorage.getItem(key);
    return v === null ? fallback : v === '1';
  } catch {
    return fallback;
  }
}

function savePref(key, value) {
  try {
    localStorage.setItem(key, value ? '1' : '0');
  } catch {
    /* localStorage может быть недоступен — настройка останется на текущую сессию */
  }
}

const state = {
  tab: 'dashboard',
  info: null,
  dbStats: null,
  renderToken: 0,
  ui: {
    highlightSources: loadPref(PREF_HIGHLIGHT_SOURCES, true),
  },
  listings: {
    view: 'all', // all | fav | changed | new
    source: 'all', // all | kufar | realt | irr | domovita
    q: '',
    sort: 'newest',
    priceMin: '',
    priceMax: '',
    respectFilters: true,
    items: [],
    total: 0,
    limit: 60,
    loading: false,
    error: null,
    filtersActive: false,
    filtersDescription: '',
  },
  events: {
    type: '',
    source: '', // '', kufar, realt, irr, domovita, gohome, realty
    from: '', // YYYY-MM-DD, пусто — без ограничения
    to: '',
    respectFilters: true,
    items: [],
    total: 0,
    limit: 100,
    loading: false,
    error: null,
  },
  dash: { scope: 'all', type: '', metric: 'median_usd_m2', data: null, error: null },
  modal: { adId: null, data: null, currency: 'usd', loading: false, error: null },
};

let listReqId = 0;
let eventsReqId = 0;
let dashReqId = 0;

// Профиль приложения приходит с сервера (/api/state): дома (houses) или участки (land)
const DEFAULT_PROFILE = {
  key: 'houses',
  title: 'Kufar Дом Трекер',
  brandName: 'Kufar Дом Трекер',
  brandSub: 'история цен на дома, дачи и коттеджи',
  logo: '🏠',
  switchLabel: 'Дома',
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
  dataDir: 'data',
  port: 3789,
};
const P = () => state.info?.profile || DEFAULT_PROFILE;

/** Название, подзаголовок и логотип в шапке — из профиля */
function applyProfileChrome() {
  const p = state.info?.profile;
  if (!p) return;
  document.title = p.title;
  const nameEl = $('.brand-name');
  if (nameEl) nameEl.textContent = p.brandName;
  const subEl = $('.brand-sub');
  if (subEl) subEl.textContent = p.brandSub;
  const logoEl = $('.logo');
  if (logoEl) logoEl.textContent = p.logo;
}

/**
 * Переключатель «Дома ↔ Участки» в шапке: проверяет у своего сервера, запущен ли второй трекер,
 * и открывает его в этом же окне; если не запущен — подсказывает, какой exe запустить.
 */
function initProfileSwitch() {
  const box = $('#profile-switch');
  if (!box) return;
  box.addEventListener('click', async (e) => {
    const link = e.target.closest('a[data-switch-key]');
    if (!link) return;
    e.preventDefault();
    if (link.classList.contains('loading')) return;
    link.classList.add('loading');
    try {
      const info = await api('/api/other-status');
      if (info.running && info.url) {
        window.location.href = info.url;
        return;
      }
      const name = info.title || `${info.logo || ''} ${info.label || 'Второй трекер'}`.trim();
      showToast(`${name} сейчас не запущен. Запустите ${info.exe || 'второе приложение'} и нажмите ещё раз.`, 'error');
      link.classList.remove('loading');
    } catch (err) {
      showToast('Не удалось проверить второй трекер: ' + err.message, 'error');
      link.classList.remove('loading');
    }
  });
}

/** Биты характеристик (тип, площадь и т.п.) — для домов и участков по-разному */
function sizeBits(x) {
  const p = P();
  if (!p.hasHouseTypes) {
    return [x.house_type || p.itemTitle || null, x.plot_sotki ? `${fmtNum(x.plot_sotki, 0)} соток` : null].filter(Boolean);
  }
  return [
    x.house_type || null,
    x.size_m2 ? `${fmtNum(x.size_m2)} м²` : null,
    x.plot_sotki ? `${fmtNum(x.plot_sotki, 0)} сот.` : null,
  ].filter(Boolean);
}

/** Цена за единицу площади: для домов $/м² (size_m2), для участков $/сотка (plot_sotki) */
function perUnitValue(l) {
  return P().metricField === 'plot_sotki' ? (l.price_per_sotka_usd ?? l.price_per_m2_usd) : l.price_per_m2_usd;
}

/** Цена за единицу площади в карточке/модалке: «1 234 $/сотка» или «1 234 $/м²» */
function perUnitPriceHtml(l) {
  const v = perUnitValue(l);
  return v ? `${fmtInt(v)}${NBSP}${P().perUnitShort}` : '';
}

// ---------------------------------------------------------------------------
// Верхняя панель и опрос состояния
// ---------------------------------------------------------------------------

const REGION_NAMES = { 1: 'Брестская обл.', 2: 'Гомельская обл.', 3: 'Гродненская обл.', 4: 'Могилёвская обл.', 5: 'Минская обл.', 6: 'Витебская обл.', 7: 'Минск' };

function regionLabel(code) {
  const r = state.info?.regions?.find((x) => x.code === code);
  return r ? r.name : REGION_NAMES[code] || String(code);
}

function updateTopbar() {
  const info = state.info;
  if (!info) return;
  const dot = $('#scan-dot');
  const text = $('#scan-text');
  const btn = $('#btn-scan');
  const bar = $('#progress-bar');

  if (info.scanning && info.progress) {
    const p = info.progress;
    dot.className = 'dot scanning';
    const phase = p.phase === 'saving' ? 'сохраняю данные…' : 'загружаю объявления…';
    text.textContent = `Сканирую: ${fmtInt(p.fetched)} объявл., стр. ${fmtInt(p.pages)} · ${phase}`;
    btn.disabled = true;
    btn.textContent = 'Сканирую…';
    bar.hidden = false;
    bar.classList.add('indeterminate');
  } else {
    bar.hidden = true;
    btn.disabled = false;
    btn.textContent = 'Сканировать';
    const last = info.lastScan;
    if (!last) {
      dot.className = 'dot';
      text.textContent = 'Сканирований ещё не было';
    } else if (last.ok) {
      dot.className = 'dot ok';
      text.textContent = `Скан: ${timeAgo(last.finished_at)} · изменений: ${last.changed_count}, новых: ${last.new_count}`;
      text.title = `Длительность: ${(last.duration_ms / 1000).toFixed(1)} с, страниц: ${last.pages}, объявлений: ${last.fetched}`;
    } else {
      dot.className = 'dot error';
      text.textContent = `Ошибка скана (${timeAgo(last.finished_at)}): ${last.error || 'неизвестно'}`;
    }
  }

  const c = info.counts;
  const bListings = $('#tab-badge-listings');
  const bEvents = $('#tab-badge-events');
  if (bListings) bListings.textContent = c.matchingActive ? fmtInt(c.matchingActive) : '';
  if (bEvents) bEvents.textContent = c.drops7d ? `▼${c.drops7d}` : '';
  updateParseAlerts(info);
}

/** Баннер с предупреждениями о возможной поломке парсеров площадок */
function updateParseAlerts(info) {
  const box = $('#parse-alerts');
  if (!box) return;
  const alerts = Array.isArray(info?.parseAlerts) ? info.parseAlerts : [];
  if (!alerts.length) {
    box.hidden = true;
    box.innerHTML = '';
    return;
  }
  box.hidden = false;
  box.innerHTML = alerts
    .map((a) => `<div class="parse-alert" role="alert"><b>Проверка площадок:</b> ${esc(a.message)}</div>`)
    .join('');
}

async function refreshState() {
  state.info = await api('/api/state');
  applyProfileChrome();
  updateTopbar();
  return state.info;
}

async function pollState() {
  try {
    const prev = state.info;
    const info = await api('/api/state');
    state.info = info;
    applyProfileChrome();
    updateTopbar();
    const finishedNow = prev?.scanning && !info.scanning;
    const newRunFinished = prev?.lastScan?.id !== info.lastScan?.id && info.lastScan && !info.scanning && prev;
    if (finishedNow || newRunFinished) {
      if (state.tab !== 'settings' && !state.modal.adId) renderTab();
      if (info.lastScan?.ok && finishedNow) {
        const l = info.lastScan;
        showToast(`Скан завершён: новых ${l.new_count}, изменений цены ${l.changed_count}, снято ${l.removed_count}`);
      } else if (info.lastScan && !info.lastScan.ok && finishedNow) {
        showToast(`Ошибка сканирования: ${info.lastScan.error || 'неизвестно'}`, 'error');
      }
    }
  } catch {
    /* сервер недоступен — попробуем на следующем тике */
  }
}

async function triggerScan() {
  try {
    const r = await api('/api/scan', { method: 'POST' });
    if (r.busy) {
      showToast('Сканирование уже идёт — подождите');
    } else {
      showToast('Сканирование запущено…');
    }
    await refreshState();
  } catch (e) {
    showToast(e.message, 'error');
  }
}

// ---------------------------------------------------------------------------
// Графики (SVG)
// ---------------------------------------------------------------------------

let chartSeq = 0;

function renderLineChart(el, { points, valueFmt = (v) => fmtNum(v, 0), color = COLORS.accent, height = 270, emptyText = 'Нет данных' }) {
  if (!el) return;
  if (!points || !points.length) {
    el.innerHTML = `<div class="chart-empty">${esc(emptyText)}</div>`;
    return;
  }
  const W = 760;
  const H = height;
  const padL = 70;
  const padR = 20;
  const padT = 18;
  const padB = 34;

  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  let xMin = Math.min(...xs);
  let xMax = Math.max(...xs);
  if (xMin === xMax) {
    xMin -= 12 * 3600 * 1000;
    xMax += 12 * 3600 * 1000;
  }
  let yMin = Math.min(...ys);
  let yMax = Math.max(...ys);
  if (yMin === yMax) {
    const pad = Math.abs(yMin) * 0.04 || 1;
    yMin -= pad;
    yMax += pad;
  } else {
    const pad = (yMax - yMin) * 0.1;
    yMin -= pad;
    yMax += pad;
  }
  const sx = (v) => padL + ((v - xMin) / (xMax - xMin)) * (W - padL - padR);
  const sy = (v) => padT + (1 - (v - yMin) / (yMax - yMin)) * (H - padT - padB);

  let grid = '';
  let yLabels = '';
  const yTicks = 4;
  for (let i = 0; i <= yTicks; i++) {
    const val = yMin + ((yMax - yMin) * i) / yTicks;
    const yy = sy(val).toFixed(1);
    grid += `<line x1="${padL}" x2="${W - padR}" y1="${yy}" y2="${yy}" class="grid-line"/>`;
    yLabels += `<text x="${padL - 10}" y="${(Number(yy) + 4).toFixed(1)}" text-anchor="end" class="axis-label">${esc(valueFmt(val, true))}</text>`;
  }

  const count = points.length;
  const idxs = count <= 4 ? points.map((_, i) => i) : [...new Set([0, Math.round((count - 1) * 0.33), Math.round((count - 1) * 0.66), count - 1])];
  let xLabels = '';
  for (const i of idxs) {
    const p = points[i];
    const xx = sx(p.x).toFixed(1);
    let anchor = 'middle';
    if (count > 1 && i === 0) anchor = 'start';
    if (count > 1 && i === count - 1) anchor = 'end';
    xLabels += `<text x="${xx}" y="${H - 10}" text-anchor="${anchor}" class="axis-label">${esc(p.axisLabel || fmtDate(new Date(p.x).toISOString()))}</text>`;
  }

  const coords = points.map((p) => [sx(p.x), sy(p.y)]);
  const linePath = 'M' + coords.map((c) => `${c[0].toFixed(1)} ${c[1].toFixed(1)}`).join(' L ');
  const baseY = (H - padB).toFixed(1);
  const areaPath =
    count > 1
      ? `${linePath} L ${coords[count - 1][0].toFixed(1)} ${baseY} L ${coords[0][0].toFixed(1)} ${baseY} Z`
      : '';
  const gid = `grad-${++chartSeq}`;
  const rDot = count > 45 ? 2.4 : count > 20 ? 3.2 : 4.2;
  const dots = points
    .map((p, i) => {
      const title = `${p.label || ''}: ${valueFmt(p.y, false)}${p.sub ? ` (${p.sub})` : ''}`;
      return `<circle cx="${coords[i][0].toFixed(1)}" cy="${coords[i][1].toFixed(1)}" r="${rDot}" fill="${color}" stroke="#fff" stroke-width="1.6"><title>${esc(title)}</title></circle>`;
    })
    .join('');

  el.innerHTML = `
    <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet" class="chart" role="img" aria-label="График">
      <defs>
        <linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="${color}" stop-opacity="0.22"/>
          <stop offset="100%" stop-color="${color}" stop-opacity="0.02"/>
        </linearGradient>
      </defs>
      ${grid}
      ${yLabels}
      ${xLabels}
      ${areaPath ? `<path d="${areaPath}" fill="url(#${gid})"/>` : ''}
      <path d="${linePath}" fill="none" stroke="${color}" stroke-width="2.6" stroke-linejoin="round" stroke-linecap="round"/>
      ${dots}
    </svg>`;
}

// ---------------------------------------------------------------------------
// Значки изменений
// ---------------------------------------------------------------------------

function changeBadge(l) {
  if (!l.changes_count) return `<span class="chg none">без изменений</span>`;
  const deltaAbs = l.change_native != null ? l.change_native : l.change_usd;
  if (l.change_pct == null || deltaAbs == null) {
    return `<span class="chg flat">изменялась ${l.changes_count} раз</span>`;
  }
  const cls = deltaAbs < 0 ? 'down' : deltaAbs > 0 ? 'up' : 'flat';
  const arrow = deltaAbs < 0 ? '▼' : deltaAbs > 0 ? '▲' : '•';
  const sign = deltaAbs > 0 ? '+' : deltaAbs < 0 ? '−' : '';
  const delta =
    deltaAbs === 0 ? '' : ` · ${sign}${fmtMoneyByKey(Math.abs(deltaAbs), l.change_currency)}`;
  return `<span class="chg ${cls}" title="Изменение с начала отслеживания">${arrow} ${sign}${fmtNum(Math.abs(l.change_pct), 1)}%${delta}</span>`;
}

// ---------------------------------------------------------------------------
// Вкладка «Обзор»
// ---------------------------------------------------------------------------

function statCard(label, value, sub, tone = '') {
  return `<div class="stat ${tone}">
    <div class="stat-label">${esc(label)}</div>
    <div class="stat-value">${value}</div>
    <div class="stat-sub">${sub}</div>
  </div>`;
}

function eventMetaBits(e) {
  const p = P();
  const bits = p.hasHouseTypes
    ? [e.house_type, e.size_m2 ? `${fmtNum(e.size_m2)} м²` : null, e.plot_sotki ? `${fmtNum(e.plot_sotki, 0)} сот.` : null, e.district || e.region]
    : [e.house_type || p.itemTitle, e.plot_sotki ? `${fmtNum(e.plot_sotki, 0)} соток` : null, e.district || e.region];
  return bits.filter(Boolean).join(' · ');
}

const EVENT_LABELS = {
  new: { cls: 'new', text: 'Новое' },
  price_down: { cls: 'down', text: '▼ Снижена' },
  price_up: { cls: 'up', text: '▲ Повышена' },
  removed: { cls: 'removed', text: 'Снято / продано' },
  reappeared: { cls: 'reappeared', text: 'Снова в продаже' },
};

/** Нативная цена события (валюта продавца) с откатом на USD/BYN-поля старых событий */
function eventNative(e, which) {
  const cur = String(e.currency || '').toUpperCase();
  const nat = which === 'old' ? e.old_price_native : e.new_price_native;
  const usd = which === 'old' ? e.old_price_usd : e.new_price_usd;
  const byn = which === 'old' ? e.old_price_byn : e.new_price_byn;
  if (cur === 'BYR' || cur === 'BYN') {
    return { v: nat != null ? nat : byn, currency: 'BYR', hasCurrency: true };
  }
  if (cur === 'EUR') {
    return nat != null ? { v: nat, currency: 'EUR', hasCurrency: true } : { v: usd, currency: 'USD', hasCurrency: true };
  }
  if (cur === 'USD') return { v: nat != null ? nat : usd, currency: 'USD', hasCurrency: true };
  return { v: usd, currency: 'USD', hasCurrency: false };
}

function eventPriceLine(e) {
  const cur = String(e.currency || '').toUpperCase();
  if (e.type === 'price_down' || e.type === 'price_up') {
    // Показываем изменение в валюте продавца: USD, BYN (BYR) или EUR
    const oldP = eventNative(e, 'old');
    const newP = eventNative(e, 'new');
    const oldV = oldP.v;
    const newV = newP.v;
    const fmt = (v) => (oldP.hasCurrency ? fmtNativeMoney(v, oldP.currency) : fmtUsd(v));
    const pct =
      e.change_pct != null
        ? `<span class="ev-pct ${e.change_pct < 0 ? 'down' : 'up'}">${e.change_pct > 0 ? '+' : '−'}${fmtNum(Math.abs(e.change_pct), 1)}%</span>`
        : '';
    const delta = oldV != null && newV != null ? newV - oldV : null;
    const deltaStr = delta ? ` <span class="muted">(${delta > 0 ? '+' : '−'}${fmt(Math.abs(delta))})</span>` : '';
    return `<span class="old">${fmt(oldV)}</span> → <b>${fmt(newV)}</b> ${pct}${deltaStr}`;
  }
  if (e.type === 'removed') {
    const p = eventNative(e, 'old');
    const has = p.v > 0;
    const label = p.hasCurrency ? fmtNativeMoney(p.v, p.currency) : fmtUsd(p.v);
    return has ? `<span class="muted">Последняя цена: ${label}</span>` : `<span class="muted">Цена не указана</span>`;
  }
  const p = eventNative(e, 'new');
  if (!(p.v > 0)) return `<span class="muted">Цена не указана</span>`;
  if (p.hasCurrency && cur && cur !== 'USD') {
    return `<b>${fmtNativeMoney(p.v, p.currency)}</b>${e.new_price_usd > 0 ? ` <span class="muted">· ≈ ${fmtUsd(e.new_price_usd)}</span>` : ''}`;
  }
  return `<b>${fmtUsd(p.v)}</b> <span class="muted">· ${fmtByn(e.new_price_byn)}</span>`;
}

function eventRow(e) {
  const lab = EVENT_LABELS[e.type] || { cls: 'flat', text: e.type };
  const src = e.source || 'kufar';
  const srcName = src !== 'kufar' ? sourceLabel(src) : '';
  const img = e.image_url
    ? `<img class="ev-thumb" src="${esc(e.image_url)}" alt="" loading="lazy" style="width:72px;height:54px;object-fit:cover;border-radius:8px;flex:0 0 72px;background:var(--gray-bg)">`
    : `<div class="ev-thumb ev-thumb-empty" style="width:72px;height:54px;border-radius:8px;flex:0 0 72px;background:var(--gray-bg)"></div>`;
  const link = e.url ? `<a class="ev-open-link" href="${esc(e.url)}" target="_blank" rel="noopener" style="font-size:12px;margin-left:8px" onclick="event.stopPropagation()">Открыть</a>` : '';
  return `<div class="event-item" data-ad-id="${e.ad_id}" title="Открыть объявление" style="align-items:flex-start;gap:10px">
    ${img}
    <div class="ev-badge ${lab.cls}">${lab.text}${srcName ? `<span class="ev-src">${esc(srcName)}</span>` : ''}</div>
    <div class="ev-main">
      <div class="ev-title">${esc(e.subject || 'Без названия')}${link}</div>
      <div class="ev-meta">${esc(eventMetaBits(e))}${srcName ? ` · <span class="src-inline ${sourceClass(src)}">${esc(srcName)}</span>` : ''}</div>
      <div class="ev-price">${eventPriceLine(e)}</div>
    </div>
    <div class="ev-time">${timeAgo(e.ts)}<br><span class="muted">${fmtDateTime(e.ts)}</span></div>
  </div>`;
}

async function renderDashboard() {
  const token = ++state.renderToken;
  const reqId = ++dashReqId;
  const app = $('#app');
  if (!state.dash.data) {
    app.innerHTML = `<div class="loading-block">Считаю статистику рынка…</div>`;
  }
  const { scope, type } = state.dash;
  try {
    const [summary, series, events] = await Promise.all([
      api(`/api/market/summary?scope=${encodeURIComponent(scope)}`),
      api(`/api/market/series?scope=${encodeURIComponent(scope)}&type=${encodeURIComponent(type)}`),
      api('/api/events?limit=6&nofilters=1'),
    ]);
    if (token !== state.renderToken || reqId !== dashReqId || state.tab !== 'dashboard') return;
    if (!summary.scopes.some((s) => s.key === scope)) {
      state.dash.scope = summary.scopes.find((s) => s.key !== 'all')?.key || 'all';
      return renderDashboard();
    }
    state.dash.data = { summary, series, events, scope, type };
    state.dash.error = null;
  } catch (err) {
    if (token !== state.renderToken) return;
    state.dash.error = err.message;
    state.dash.data = null;
  }
  if (state.tab !== 'dashboard') return;
  paintDashboard();
}

function paintDashboard() {
  const app = $('#app');
  const D = state.dash;
  if (D.error && !D.data) {
    app.innerHTML = `<div class="card error-box">Не удалось загрузить статистику: ${esc(D.error)}</div>`;
    return;
  }
  const { summary, events } = D.data;
  const o = summary.overall;
  const S = summary.sources || {
    kufar: 0, realt: 0, irr: 0, domovita: 0, gohome: 0, realty: 0, total: 0, duplicates: 0, duplicatesCards: 0,
    removed: 0, removedKufar: 0, removedRealt: 0, removedIrr: 0, removedDomovita: 0, removedGohome: 0, removedRealty: 0,
  };
  const scopeLabel = summary.scopes.find((s) => s.key === D.scope)?.label || 'Все регионы';
  const hasFilters = state.info?.filtersActive;
  const p = P();

  app.innerHTML = `
    ${
      hasFilters
        ? `<div class="notice">В списке объявлений и уведомлениях действуют ваши фильтры: <b>${esc(state.info.filtersDescription)}</b>. Статистика рынка ниже считается по всем ${esc(p.pluralDat)} в выбранной географии (${esc(state.info.geographyLabel || '')}).</div>`
        : ''
    }
    <section class="stats-grid">
      ${statCard('Активных объявлений', fmtInt(o.count), `${esc(scopeLabel)} · обновлено ${timeAgo(summary.generatedAt)}`)}
      ${statCard('Медианная цена', fmtUsd(o.median_usd), `25–75%: ${fmtUsd(o.p25_usd)} – ${fmtUsd(o.p75_usd)}`)}
      ${statCard(p.perUnitTitle, `${fmtNum(o.median_usd_m2, 0)}${NBSP}${p.perUnitShort}`, `средняя: ${fmtNum(o.avg_usd_m2, 0)}${NBSP}${p.perUnitShort}`)}
      ${statCard('Снижений цены за 7 дней', `<span class="${summary.drops7d ? 'tone-down' : ''}">${fmtInt(summary.drops7d)}</span>`, 'в выбранной географии', 'down')}
      ${statCard('Новых за 24 часа', fmtInt(summary.new24h), 'впервые появились в выдаче')}
    </section>

    <section class="card src-stats-card">
      <div class="card-head">
        <div>
          <h2>Объявления по площадкам</h2>
          <p class="muted">${esc(scopeLabel)} · активные объявления; дубль одной карточки на нескольких площадках считается один раз</p>
        </div>
      </div>
      <div class="src-stats-grid">
        <div class="src-stat kufar">
          <div class="src-stat-label">Kufar</div>
          <div class="src-stat-value">${fmtInt(S.kufar)}</div>
          <div class="src-stat-sub">${S.duplicatesCardsKufar ? `из них с дублем: ${fmtInt(S.duplicatesCardsKufar)}` : 'карточки с Kufar'}${state.info?.sourceStatus?.kufar?.lastSeen ? ` · ${timeAgo(state.info.sourceStatus.kufar.lastSeen)}` : ''}</div>
        </div>
        ${[
          ['realt', 'Realt.by', S.realt],
          ['irr', 'IRR.BY', S.irr],
          ['domovita', 'Domovita.by', S.domovita],
          ['gohome', 'GoHome.by', S.gohome],
          ['realty', 'Realty.by', S.realty],
        ]
          .map(([key, label, value]) => {
            const dupCards = S.duplicatesCardsBySource?.[key] || 0;
            const sub = `свои карточки, без Kufar${dupCards ? ` · с дублем: ${fmtInt(dupCards)}` : ''}${state.info?.sourceStatus?.[key]?.lastSeen ? ` · ${timeAgo(state.info.sourceStatus[key].lastSeen)}` : ''}`;
            return `<div class="src-stat ${key}">
          <div class="src-stat-label">${label}</div>
          <div class="src-stat-value">${fmtInt(value)}</div>
          <div class="src-stat-sub">${sub}</div>
        </div>`;
          })
          .join('')}
        <div class="src-stat dup">
          <div class="src-stat-label">Дубли</div>
          <div class="src-stat-value">${fmtInt(S.duplicates)}</div>
          <div class="src-stat-sub">${
            S.duplicatesKufar || S.duplicatesExternal
              ? `с Kufar: ${fmtInt(S.duplicatesKufar ?? 0)} · между внешними: ${fmtInt(S.duplicatesExternal ?? 0)} · в «Всего» не удваиваются`
              : 'совпадения между площадками · в «Всего» не удваиваются'
          }</div>
        </div>
        <div class="src-stat total">
          <div class="src-stat-label">Всего</div>
          <div class="src-stat-value">${fmtInt(S.total)}</div>
          <div class="src-stat-sub">уникальных объектов в продаже</div>
        </div>
        <div class="src-stat removed">
          <div class="src-stat-label">Снято / продано</div>
          <div class="src-stat-value">${fmtInt(S.removed)}</div>
          <div class="src-stat-sub">Kufar: ${fmtInt(S.removedKufar)} · Realt.by: ${fmtInt(S.removedRealt)} · IRR.BY: ${fmtInt(S.removedIrr)} · Domovita.by: ${fmtInt(S.removedDomovita)} · GoHome.by: ${fmtInt(S.removedGohome ?? 0)} · Realty.by: ${fmtInt(S.removedRealty ?? 0)} · последняя цена сохранена</div>
        </div>
      </div>
    </section>

    <section class="card">
      <div class="card-head">
        <div>
          <h2>Динамика рынка</h2>
          <p class="muted" id="chart-sub"></p>
        </div>
        <div class="controls">
          <select id="dash-scope" class="select" title="Область / город / район">
            ${summary.scopes.map((s) => `<option value="${esc(s.key)}" ${s.key === D.scope ? 'selected' : ''}>${esc(s.label)}</option>`).join('')}
          </select>
          <select id="dash-type" class="select" title="${p.hasHouseTypes ? 'Тип дома' : 'Площадь участка'}">
            <option value="" ${D.type === '' ? 'selected' : ''}>${p.hasHouseTypes ? 'Все типы домов' : 'Все диапазоны площади'}</option>
            ${summary.types.map((t) => `<option value="${esc(t.code)}" ${D.type === t.code ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}
          </select>
          <div class="seg" id="dash-metric">
            <button type="button" data-metric="median_usd_m2" class="${D.metric === 'median_usd_m2' ? 'active' : ''}">${esc(p.perUnitLabel)}</button>
            <button type="button" data-metric="median_usd" class="${D.metric === 'median_usd' ? 'active' : ''}">Цена, $</button>
          </div>
        </div>
      </div>
      <div id="market-chart" class="chart-wrap"></div>
    </section>

    <div class="grid-2">
      <section class="card">
        <div class="card-head"><h2>${esc(p.breakdownTitle)}</h2></div>
        ${
          summary.breakdown.length
            ? `<table class="table">
                <thead><tr><th>${esc(p.breakdownColumn)}</th><th class="num">Объявлений</th><th class="num">Медиана, $</th><th class="num">Медиана, ${esc(p.perUnitShort)}</th></tr></thead>
                <tbody>
                  ${summary.breakdown
                    .map(
                      (b) => `<tr>
                        <td>${esc(b.name)}</td>
                        <td class="num">${fmtInt(b.count)} <span class="muted">· ${fmtNum(b.share, 1)}%</span></td>
                        <td class="num">${fmtUsd(b.median_usd)}</td>
                        <td class="num">${fmtNum(b.median_usd_m2, 0)}${NBSP}$</td>
                      </tr>`,
                    )
                    .join('')}
                </tbody>
              </table>`
            : `<div class="empty">Пока нет активных объявлений. Запустите сканирование.</div>`
        }
      </section>

      <section class="card">
        <div class="card-head">
          <h2>Последние изменения</h2>
          <button type="button" class="link-btn" data-action="goto-events">Все изменения →</button>
        </div>
        ${
          events.items.length
            ? `<div class="feed">${events.items.map(eventRow).join('')}</div>`
            : `<div class="empty">Событий пока нет. Они появятся после первых сканирований: новые объявления, снижения и повышения цен, снятие с продажи.</div>`
        }
      </section>
    </div>`;

  drawDashChart();
}

function drawDashChart() {
  const D = state.dash;
  if (!D.data) return;
  const { series, summary } = D.data;
  const metric = D.metric;
  const isPerM2 = metric === 'median_usd_m2';
  const p = P();
  const points = series.points
    .filter((p) => p[metric] != null)
    .map((p) => ({
      x: new Date(p.ts).getTime(),
      y: p[metric],
      label: new Date(p.ts).toLocaleString('ru-RU', {
        day: 'numeric',
        month: 'long',
        year: 'numeric',
        ...(series.mode === 'raw' ? { hour: '2-digit', minute: '2-digit' } : {}),
      }),
      sub: `${fmtInt(p.active_count)} объявл.`,
    }));
  // Если все точки за один день — на оси показываем время вместо даты
  const sameDay = points.length > 1 && points.every((p) => new Date(p.x).toDateString() === new Date(points[0].x).toDateString());
  if (sameDay) {
    for (const p of points) p.axisLabel = new Date(p.x).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  }

  const sub = $('#chart-sub');
  const scopeLabel = summary.scopes.find((s) => s.key === D.scope)?.label || '';
  const typeName = D.type ? summary.types.find((t) => t.code === D.type)?.name : '';
  if (sub) {
    const unitWord = p.hasHouseTypes ? 'м²' : 'сотку';
    const what = isPerM2 ? `медианная цена за ${unitWord}` : 'медианная цена предложения';
    let tail = '';
    if (points.length === 1) tail = ' · пока одна точка — график заполнится после следующих сканирований';
    else if (points.length > 1) {
      const first = points[0].y;
      const last = points[points.length - 1].y;
      const diff = first > 0 ? ((last - first) / first) * 100 : 0;
      tail = ` · за период: ${diff > 0 ? '+' : diff < 0 ? '−' : ''}${fmtNum(Math.abs(diff), 1)}%`;
    }
    sub.textContent = `${what[0].toUpperCase() + what.slice(1)}: ${scopeLabel}${typeName ? ` · ${typeName}` : ''}${tail}`;
  }

  renderLineChart($('#market-chart'), {
    points,
    color: isPerM2 ? COLORS.accent : COLORS.blue,
    valueFmt: (v) => (isPerM2 ? `${fmtNum(v, 0)}${NBSP}${p.perUnitShort}` : fmtUsd(v)),
    emptyText: 'Данных пока нет — запустите сканирование кнопкой вверху.',
  });

  $$('#dash-metric button').forEach((b) => b.classList.toggle('active', b.dataset.metric === metric));
}

// ---------------------------------------------------------------------------
// Вкладка «Объявления»
// ---------------------------------------------------------------------------

function listSorts() {
  const p = P();
  return [
    ['newest', 'Сначала новые (по дате подачи)'],
    ['price_asc', 'Цена: сначала дешевле'],
    ['price_desc', 'Цена: сначала дороже'],
    ['ppm_asc', `Цена за ${p.hasHouseTypes ? 'м²' : 'сотку'}: дешевле`],
    ['ppm_desc', `Цена за ${p.hasHouseTypes ? 'м²' : 'сотку'}: дороже`],
    ['change_asc', 'Сильнее всего подешевели'],
    ['change_desc', 'Сильнее всего подорожали'],
    ['first_seen_desc', 'Недавно добавлены в трекер'],
    ['size_desc', p.hasHouseTypes ? 'Площадь: больше' : 'Площадь участка: больше'],
  ];
}

const LIST_VIEWS = [
  ['all', 'Все'],
  ['fav', '★ Избранные'],
  ['changed', 'Меняли цену'],
  ['new', 'Новые за 24 ч'],
];

const SOURCE_FILTERS = [
  ['all', 'Все вместе', 'Показывать объявления всех площадок'],
  ['kufar', 'Только Kufar', 'Показывать только карточки Kufar (включая карточки с дублями на других площадках)'],
  ['realt', 'Только Realt.by', 'Показывать карточки Realt.by: без Kufar, включая дубли между внешними площадками'],
  ['irr', 'Только IRR.BY', 'Показывать карточки IRR.BY: без Kufar, включая дубли между внешними площадками'],
  ['domovita', 'Только Domovita.by', 'Показывать карточки Domovita.by: без Kufar, включая дубли между внешними площадками'],
  ['gohome', 'Только GoHome.by', 'Показывать карточки GoHome.by: без Kufar, включая дубли между внешними площадками'],
  ['realty', 'Только Realty.by', 'Показывать карточки Realty.by (aria.by): без Kufar, включая дубли между внешними площадками'],
];

function renderListings() {
  const app = $('#app');
  const L = state.listings;
  app.innerHTML = `
    <section class="card toolbar-card">
      <div class="toolbar">
        <input type="search" id="l-q" class="input search" placeholder="Поиск: название, район, адрес…" value="${esc(L.q)}" autocomplete="off">
        <div class="price-range" style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
          <span class="muted" style="font-size:12px;white-space:nowrap">Цена, $</span>
          <input type="number" id="l-price-min" class="input" placeholder="от" min="0" inputmode="numeric" value="${esc(L.priceMin)}" style="width:96px">
          <span class="muted">—</span>
          <input type="number" id="l-price-max" class="input" placeholder="до" min="0" inputmode="numeric" value="${esc(L.priceMax)}" style="width:96px">
        </div>
        <select id="l-sort" class="select" title="Сортировка">
          ${listSorts().map(([v, t]) => `<option value="${v}" ${L.sort === v ? 'selected' : ''}>${esc(t)}</option>`).join('')}
        </select>
        <label class="check ${L.view === 'fav' ? 'disabled' : ''}" title="Скрывать объявления, не подходящие под фильтры из настроек">
          <input type="checkbox" id="l-respect" ${L.respectFilters ? 'checked' : ''} ${L.view === 'fav' ? 'disabled' : ''}>
          <span>Мои фильтры</span>
        </label>
        <label class="check" title="Подсвечивать карточки: эксклюзив другой площадки, только Kufar и дубли на двух и более площадках">
          <input type="checkbox" id="l-highlight" ${state.ui.highlightSources ? 'checked' : ''}>
          <span>Выделять источники</span>
        </label>
        <button type="button" class="btn ghost small" id="l-reset" data-action="reset-listings" title="Сбросить поиск и фильтры списка">Сбросить</button>
        <button type="button" class="btn ghost small" id="l-export" data-action="export-csv" title="Скачать текущий список (CSV для Excel)">Экспорт CSV</button>
      </div>
      <div class="chips" id="l-chips">
        ${LIST_VIEWS.map(
          ([v, t]) => `<button type="button" class="chip ${L.view === v ? 'active' : ''}" data-lview="${v}">${t}</button>`,
        ).join('')}
        <span class="toolbar-note" id="l-note"></span>
      </div>
      <div class="chips source-chips" id="l-source">
        <span class="chips-label">Площадка:</span>
        ${SOURCE_FILTERS.map(
          ([v, t, title]) =>
            `<button type="button" class="chip src-chip ${v} ${L.source === v ? 'active' : ''}" data-lsource="${v}" title="${esc(title)}">${t}</button>`,
        ).join('')}
      </div>
    </section>
    <div id="l-list" class="list"></div>
    <div class="more-row">
      <button type="button" class="btn ghost" id="l-more" data-action="load-more" hidden>Показать ещё</button>
    </div>`;

  loadListings();
}

function buildListParams(offset) {
  const L = state.listings;
  const p = new URLSearchParams({ limit: String(L.limit), offset: String(offset), sort: L.sort });
  if (L.view === 'fav') {
    p.set('favorites', '1');
  } else {
    p.set('status', 'active');
    if (L.view === 'changed') p.set('changed', '1');
    if (L.view === 'new') p.set('newDays', '1');
    if (!L.respectFilters) p.set('nofilters', '1');
  }
  if (L.q.trim()) p.set('q', L.q.trim());
  if (L.source && L.source !== 'all') p.set('source', L.source);
  if (L.priceMin !== '' && L.priceMin != null && Number(L.priceMin) >= 0) p.set('priceMin', String(L.priceMin));
  if (L.priceMax !== '' && L.priceMax != null && Number(L.priceMax) >= 0) p.set('priceMax', String(L.priceMax));
  return p;
}




async function unlinkDuplicate(btn) {
  const mainId = Number(btn?.dataset?.mainId);
  const source = String(btn?.dataset?.source || '');
  const sourceId = Number(btn?.dataset?.sourceId);
  if (!mainId || !source || !Number.isFinite(sourceId)) return;
  const label = sourceLabel(source);
  if (!confirm(`Разъединить дубль ${label}? Объявление станет отдельной карточкой и больше не будет автоматически склеиваться с этой.`)) return;
  try {
    btn.disabled = true;
    await api('/api/listings/' + mainId + '/unlink-duplicate', { method: 'POST', body: JSON.stringify({ source, source_id: sourceId }) });
    showToast('Дубль разъединён');
    await openModal(mainId);
    refreshState().catch(() => {});
    if (state.tab === 'listings') loadListings(false);
  } catch (err) {
    showToast('Не удалось разъединить: ' + err.message, 'error');
  } finally {
    btn.disabled = false;
  }
}
async function saveUserNote(btn) {
  const adId = Number(btn?.dataset?.id);
  if (!adId) return;
  const note = String(document.getElementById('user-note')?.value || '').trim();
  const status = String(document.getElementById('user-status')?.value || '').trim();
  try {
    btn.disabled = true;
    await api('/api/listings/' + adId + '/user', { method: 'POST', body: JSON.stringify({ note, status }) });
    if (state.modal?.data?.listing) {
      state.modal.data.listing.user_note = note;
      state.modal.data.listing.user_status = status;
    }
    const inList = state.listings.items.find((x) => x.ad_id === adId);
    if (inList) { inList.user_note = note; inList.user_status = status; }
    showToast('Сохранено');
    renderModal();
    paintListings(false);
  } catch (err) {
    showToast('Не удалось сохранить: ' + err.message, 'error');
  } finally {
    btn.disabled = false;
  }
}
function exportListingsCsv() {
  const p = buildListParams(0);
  p.delete('limit');
  p.delete('offset');
  p.set('limit', '5000');
  const url = '/api/export.csv?' + p.toString();
  window.location.href = url;
}
async function loadListings(append = false) {
  const L = state.listings;
  const reqId = ++listReqId;
  const offset = append ? L.items.length : 0;
  L.loading = true;
  const listEl = $('#l-list');
  if (listEl && !append) listEl.innerHTML = `<div class="loading-block">Загружаю объявления…</div>`;
  try {
    const data = await api('/api/listings?' + buildListParams(offset).toString());
    if (reqId !== listReqId) return;
    L.items = append ? [...L.items, ...data.items] : data.items;
    L.total = data.total;
    L.filtersActive = data.filtersActive;
    L.filtersDescription = data.filtersDescription;
    L.error = null;
  } catch (err) {
    if (reqId !== listReqId) return;
    L.error = err.message;
  }
  L.loading = false;
  paintListings(append);
}

/** Компактная строка о дубле на другой площадке для списка объявлений */
function linkedLine(s, l) {
  const label = sourceLabel(s.source);
  const price = s.price_native != null ? fmtNativeMoney(s.price_native, s.currency) : fmtUsd(s.price_usd);
  const bits = [];
  if (s.is_active) {
    if (s.price_differs) {
      const dir = s.price_diff_usd < 0 ? 'cheaper' : 'more';
      bits.push(`<span class="linked-diff ${dir}">${priceDiffText(s)}</span>`);
    } else {
      bits.push(`<span class="linked-same">есть на ${esc(label)}</span>`);
    }
  } else {
    bits.push('<span class="muted">снято / продано · последняя цена</span>');
  }
  const sold = s.is_active && s.days_on_market != null ? ` · ${fmtSoldDays(s.days_on_market)}` : '';
  const posted = s.list_time ? ` · подано ${fmtDate(s.list_time, { day: 'numeric', month: 'short', year: 'numeric' })}` : '';
  return `<div class="l-linked ${s.is_active ? '' : 'removed-src'}">
    <span class="src-inline ${sourceClass(s.source)}">${esc(label)}</span>
    <span class="linked-price">${esc(price)}</span>
    ${bits.join(' ')}
    <span class="muted">${esc(posted)}${esc(sold)}</span>
    ${s.url ? `<a href="${esc(s.url)}" target="_blank" rel="noopener" class="linked-open">открыть ↗</a>` : ''}
  </div>`;
}

/** Активные дубли карточки на других площадках */
function activeLinkedOf(l) {
  return (Array.isArray(l.linked_sources) ? l.linked_sources : []).filter((s) => s.is_active);
}

/**
 * Тип карточки для подсветки: эксклюзив другой площадки, только Kufar,
 * дубль с основной карточкой Kufar ('dup') или с основной внешней площадкой ('dup-ext').
 */
function highlightKind(l) {
  const src = sourceClass(l.source);
  if (activeLinkedOf(l).length) return src === 'kufar' ? 'dup' : 'dup-ext';
  return src === 'kufar' ? 'kufar' : src;
}

/** Площадки, на которых есть объект: основная + активные дубли (без повторов, по порядку) */
function cardSourceLabels(l) {
  const labels = [sourceLabel(sourceClass(l.source)), ...activeLinkedOf(l).map((s) => sourceLabel(sourceClass(s.source)))];
  return [...new Set(labels)];
}

function sourceHighlightPill(kind, l) {
  if (kind === 'dup' || kind === 'dup-ext') {
    const labels = cardSourceLabels(l);
    return `<span class="pill hl-badge ${kind}" title="Один объект на ${esc(labels.join(' и '))}">дубль ${esc(labels.join(' + '))}</span>`;
  }
  if (kind !== 'kufar') {
    const label = sourceLabel(kind);
    return `<span class="pill hl-badge ${kind}" title="Объявление есть только на ${esc(label)}">эксклюзив ${esc(label)}</span>`;
  }
  return '<span class="pill hl-badge kufar" title="Объявление есть только на Kufar">только Kufar</span>';
}

/** Сравнение с медианой рынка (город/район или область + тип объекта) */
function marketLine(l) {
  const m = l.market;
  if (!m) return '';
  const p = P();
  const where = m.scope === 'area' ? 'городу/району' : 'области';
  const title = `Медиана по ${where} и типу объекта (${fmtInt(m.count)} объявл.)${m.label ? `: ${m.label}` : ''}`;
  const unit = perUnitValue(l);
  let median;
  let value;
  let suffix;
  if (unit && m.median_usd_m2 > 0) {
    median = m.median_usd_m2;
    value = unit;
    suffix = p.perUnitShort;
  } else if (l.price_usd > 0 && m.median_usd > 0) {
    median = m.median_usd;
    value = l.price_usd;
    suffix = '$';
  } else return '';
  const pct = Math.round(((value - median) / median) * 1000) / 10;
  const cls = pct < -3 ? 'down' : pct > 3 ? 'up' : 'flat';
  const diff =
    Math.abs(pct) < 0.5
      ? 'на уровне рынка'
      : pct < 0
        ? `ниже рынка на ${fmtNum(Math.abs(pct), 1)}%`
        : `выше рынка на ${fmtNum(pct, 1)}%`;
  return `<div class="l-market" title="${esc(title)}"><span class="muted">Рынок${m.label ? ` · ${esc(m.label)}` : ''}:</span> ${fmtInt(median)}${NBSP}${esc(suffix)} · <span class="mkt ${cls}">${diff}</span></div>`;
}

function listingCard(l) {
  const p = P();
  const bits = [
    ...sizeBits(l),
    p.hasHouseTypes && l.rooms ? `${l.rooms} комн.` : null,
    p.hasHouseTypes && l.year_built ? `${l.year_built} г.` : null,
  ].filter(Boolean);
  const place = [l.region, l.district].filter(Boolean).join(', ');
  const img = l.image_url
    ? `<img loading="lazy" src="${esc(l.image_url)}" alt="" onerror="this.closest('.thumb').classList.add('noimg');this.remove()">`
    : '';
  const src = sourceClass(l.source);
  const linked = Array.isArray(l.linked_sources) ? l.linked_sources : [];
  const diffSrcs = linked.filter((s) => s.is_active && s.price_differs);
  const isRemoved = l.status === 'removed';
  const sold = !isRemoved ? fmtSoldDays(l.days_on_market) : '';
  const hlOn = state.ui.highlightSources;
  const hlKind = highlightKind(l);
  const hlClass = hlOn ? `hl-on hl-${hlKind}` : '';
  return `<article class="listing ${isRemoved ? 'removed' : ''} ${hlClass} ${diffSrcs.length ? 'has-price-diff' : ''}" data-id="${l.ad_id}" data-hl="${hlKind}">
    <div class="thumb ${l.image_url ? '' : 'noimg'}">${img}<span class="thumb-ph">${esc(p.logo)}</span></div>
    <div class="l-main">
      <div class="l-title-row">
        <span class="l-title">${esc(l.subject || 'Без названия')}</span>
        ${hlOn ? sourceHighlightPill(hlKind, l) : sourcePill(src)}
        ${l.is_new && !isRemoved ? '<span class="pill new">новое</span>' : ''}
        ${isRemoved ? `<span class="pill removed">снято / продано ${fmtDate(l.removed_at)}</span>` : ''}
        ${diffSrcs
          .map(
            (d) =>
              `<span class="pill price-diff" title="Цена на ${esc(sourceLabel(d.source))} отличается от цены на ${esc(sourceLabel(src))}">⇄ ${esc(sourceLabel(d.source))}: ${esc(priceDiffText(d))}</span>`,
          )
          .join('')}
      </div>
      <div class="l-meta">${esc(bits.join(' · '))}</div>
      <div class="l-place">📍 ${esc(place)}${l.address ? ` · ${esc(l.address)}` : ''}</div>
      <div class="l-sub">На ${esc(sourceLabel(src))} с ${fmtDate(l.list_time, { day: 'numeric', month: 'short', year: 'numeric' })}${sold ? ` · ${esc(sold)}` : ''} · в трекере ${timeAgo(l.first_seen)}</div>
      ${marketLine(l)}
      ${l.user_status || l.user_note ? `<div class=\"l-user-meta\">${l.user_status ? `<span class=\"pill user-status ${esc(l.user_status)}\">${esc(({new:'Новое',call:'Позвонить',fit:'Подходит',later:'Подумать',no:'Не подходит',hide:'Скрыто'})[l.user_status] || l.user_status)}</span>` : ''}${l.user_note ? `<span class=\"l-user-note\" title=\"${esc(l.user_note)}\">${esc(l.user_note)}</span>` : ''}</div>` : ''}
      ${linked.map((s) => linkedLine(s, l)).join('')}
    </div>
    <div class="l-price">
      ${isRemoved && l.price_usd > 0 ? '<div class="p-last-tag">последняя цена</div>' : ''}
      <div class="p-usd">${l.price_usd > 0 ? fmtUsd(l.price_usd) : isRemoved ? 'Последняя цена не указана' : 'Цена не указана'}</div>
      ${l.price_usd > 0 ? `<div class="p-byn">${fmtByn(l.price_byn)}${perUnitValue(l) ? ` · ${perUnitPriceHtml(l)}` : ''}</div>` : ''}
      <div class="l-chg">${changeBadge(l)}</div>
    </div>
    <button type="button" class="star ${l.is_favorite ? 'on' : ''}" data-action="fav" data-id="${l.ad_id}" title="${l.is_favorite ? 'Убрать из избранного' : 'В избранное'}" aria-label="В избранное">${l.is_favorite ? '★' : '☆'}</button>
  </article>`;
}

function paintListings(append) {
  const L = state.listings;
  if (state.tab !== 'listings') return;
  const listEl = $('#l-list');
  if (!listEl) return;

  if (L.error) {
    listEl.innerHTML = `<div class="card error-box">Не удалось загрузить список: ${esc(L.error)}</div>`;
  } else if (!L.items.length) {
    let msg = 'Ничего не найдено.';
    if (L.view === 'fav') msg = 'В избранном пока пусто. Нажмите ☆ у объявления, чтобы следить за ним.';
    else if (L.view === 'changed') msg = 'Пока ни одно объявление не меняло цену. Трекер запомнит изменения, как только они появятся.';
    else if (L.view === 'new') msg = 'За последние 24 часа новых объявлений не найдено.';
    else if (L.q.trim()) msg = 'По вашему запросу ничего не найдено.';
    else if (L.source === 'kufar') msg = 'Объявлений Kufar в выбранной географии не найдено.';
    else if (L.source && L.source !== 'all') msg = `На ${sourceLabel(L.source)} нет объявлений в выбранной географии.`;
    else if (L.filtersActive) msg = `По вашим фильтрам (${L.filtersDescription}) ничего не найдено. Снимите галочку «Мои фильтры» или измените настройки.`;
    else if (state.info && !state.info.counts.total) msg = 'База пока пуста — запустите сканирование кнопкой «Сканировать» вверху.';
    listEl.innerHTML = `<div class="card empty big">${esc(msg)}</div>`;
  } else {
    const html = L.items.map(listingCard).join('');
    if (append) listEl.insertAdjacentHTML('beforeend', html);
    else listEl.innerHTML = html;
  }

  const note = $('#l-note');
  if (note) {
    let text = `Найдено: ${fmtInt(L.total)}${L.total > L.items.length ? ` · показано ${fmtInt(L.items.length)}` : ''}`;
    if (L.source && L.source !== 'all') text += ` · только ${sourceLabel(L.source)}`;
    if (L.view !== 'fav' && state.info?.geographyLabel) text += ` · ${state.info.geographyLabel}`;
    if (L.view !== 'fav' && state.info?.counts) {
      const c = state.info.counts;
      if (c.kufar != null) {
        text += ` · Kufar: ${fmtInt(c.kufar)} · Realt.by: ${fmtInt(c.realt)} · IRR.BY: ${fmtInt(c.irr ?? 0)} · Domovita.by: ${fmtInt(c.domovita ?? 0)} · GoHome.by: ${fmtInt(c.gohome ?? 0)} · Realty.by: ${fmtInt(c.realty ?? 0)} · дублей: ${fmtInt(c.duplicates ?? 0)}`;
        if (c.priceDiff) text += ` (цена отличается у ${fmtInt(c.priceDiff)})`;
      } else if (c.withLinked) {
        text += ` · также на других площадках: ${fmtInt(c.withLinked)}`;
        if (c.priceDiff) text += ` (цена отличается у ${fmtInt(c.priceDiff)})`;
      }
    }
    if (L.filtersActive) text += ` · по фильтрам: ${L.filtersDescription}`;
    note.textContent = text;
  }
  const more = $('#l-more');
  if (more) more.hidden = L.items.length >= L.total || !!L.error;
}

// ---------------------------------------------------------------------------
// Вкладка «Изменения»
// ---------------------------------------------------------------------------

const EVENT_FILTERS = [
  ['', 'Все события'],
  ['price_down', '▼ Снижение цены'],
  ['price_up', '▲ Повышение цены'],
  ['new', 'Новые объявления'],
  ['removed', 'Снятые с продажи'],
];

function renderEvents() {
  const E = state.events;
  const app = $('#app');
  app.innerHTML = `
    <section class="card toolbar-card">
      <div class="chips" id="e-chips">
        ${EVENT_FILTERS.map(
          ([v, t]) => `<button type="button" class="chip ${E.type === v ? 'active' : ''}" data-etype="${v}">${t}</button>`,
        ).join('')}
        <span class="date-range" id="e-dates">
          <label class="date-field">С <input class="input date" type="date" id="e-from" value="${esc(E.from)}" max="${esc(E.to || '9999-12-31')}"></label>
          <label class="date-field">по <input class="input date" type="date" id="e-to" value="${esc(E.to)}" min="${esc(E.from || '0001-01-01')}"></label>
          <button type="button" class="btn ghost small" data-action="e-reset-dates" id="e-reset-dates" ${E.from || E.to ? '' : 'hidden'}>Сбросить даты</button>
        </span>
        <label class="e-source-field" title="Показывать события только выбранной площадки">Площадка:
          <select class="select" id="e-source">
            <option value="" ${E.source ? '' : 'selected'}>Все</option>
            ${SOURCE_KEYS.map((k) => `<option value="${k}" ${E.source === k ? 'selected' : ''}>${esc(SOURCE_LABEL[k])}</option>`).join('')}
          </select>
        </label>
        <label class="check" title="Скрывать события по объявлениям, не подходящим под фильтры из настроек">
          <input type="checkbox" id="e-respect" ${E.respectFilters ? 'checked' : ''}>
          <span>Мои фильтры</span>
        </label>
        <span class="toolbar-note" id="e-note"></span>
      </div>
    </section>
    <section class="card feed-card"><div id="e-feed"></div></section>`;
  loadEvents();
}

async function loadEvents() {
  const E = state.events;
  const reqId = ++eventsReqId;
  const feed = $('#e-feed');
  if (feed && !E.items.length) feed.innerHTML = `<div class="loading-block">Загружаю события…</div>`;
  const p = new URLSearchParams({ limit: String(E.limit) });
  if (E.type) p.set('types', E.type);
  if (E.source) p.set('source', E.source);
  if (E.from) p.set('from', E.from);
  if (E.to) p.set('to', E.to);
  if (!E.respectFilters) p.set('nofilters', '1');
  try {
    const data = await api('/api/events?' + p.toString());
    if (reqId !== eventsReqId) return;
    E.items = data.items;
    E.total = data.total;
    E.error = null;
  } catch (err) {
    if (reqId !== eventsReqId) return;
    E.error = err.message;
  }
  paintEvents();
}

function paintEvents() {
  const E = state.events;
  if (state.tab !== 'events') return;
  const feed = $('#e-feed');
  if (!feed) return;
  if (E.error) {
    feed.innerHTML = `<div class="error-box">Не удалось загрузить события: ${esc(E.error)}</div>`;
  } else if (!E.items.length) {
    feed.innerHTML = `<div class="empty big">Событий пока нет. Трекер запишет сюда новые объявления, изменения цен и снятие с продажи — как только они появятся после очередных сканирований.</div>`;
  } else {
    // группируем по дням
    const groups = [];
    for (const e of E.items) {
      const key = fmtDateFull(e.ts);
      let g = groups[groups.length - 1];
      if (!g || g.key !== key) {
        g = { key, items: [] };
        groups.push(g);
      }
      g.items.push(e);
    }
    feed.innerHTML = groups
      .map(
        (g) => `<div class="feed-day"><div class="feed-day-title">${esc(g.key)}</div>${g.items.map(eventRow).join('')}</div>`,
      )
      .join('');
  }
  const note = $('#e-note');
  if (note) {
    const geo = state.info?.geographyLabel ? ` · ${state.info.geographyLabel}` : '';
    note.textContent = `Событий: ${fmtInt(E.total)}${E.total > E.items.length ? ` · показано последние ${fmtInt(E.items.length)}` : ''}${geo}`;
  }
}

// ---------------------------------------------------------------------------
// Вкладка «Настройки»
// ---------------------------------------------------------------------------

const AREA_KIND_LABELS = { city: 'Города', district: 'Районы', other: 'Другие города' };

function fmtBytes(n) {
  if (n == null || !Number.isFinite(Number(n))) return '—';
  const v = Number(n);
  if (v < 1024) return `${v} Б`;
  if (v < 1024 * 1024) return `${(v / 1024).toLocaleString('ru-RU', { maximumFractionDigits: 1 })} КБ`;
  return `${(v / (1024 * 1024)).toLocaleString('ru-RU', { maximumFractionDigits: 1 })} МБ`;
}

/** Что сейчас отмечено для удаления: области, число объявлений и оценка освобождаемого места */
function dbPurgeSelection() {
  const codes = $$('input[name="purgeRegion"]:checked').map((cb) => Number(cb.value));
  const byCode = new Map((state.dbStats?.regions || []).map((r) => [r.code, r]));
  const picked = codes.map((c) => byCode.get(c)).filter(Boolean);
  return {
    codes,
    picked,
    listings: picked.reduce((a, r) => a + (r.listings || 0), 0),
    sources: picked.reduce((a, r) => a + (r.sources || 0), 0),
    bytes: picked.reduce((a, r) => a + (r.bytes || 0), 0),
  };
}

/** Блок очистки базы: выбор областей, данные которых нужно удалить */
function renderDbPurgeBox(stats) {
  if (!stats) return '<div class="muted">Загрузка сведений о базе…</div>';
  if (stats.error) return `<div class="error-box">Не удалось получить сведения о базе: ${esc(stats.error)}</div>`;
  const rows = (stats.regions || [])
    .map((r) => {
      const has = r.listings > 0 || r.sources > 0;
      const srcBits = r.sources
        ? ` + ${fmtInt(r.sources)} дубл. с других площадок${r.sourcesActive != null ? ` (в продаже ${fmtInt(r.sourcesActive)})` : ''}`
        : '';
      const meta = has
        ? `${fmtInt(r.listings)} объявл.${srcBits}${r.listings ? ` (активных ${fmtInt(r.active)})` : ''} · ≈ ${fmtBytes(r.bytes)}`
        : 'нет данных';
      return `<label class="check db-region ${has ? '' : 'disabled'}" title="${has ? esc(r.name) : 'В базе нет данных этой области'}">
        <input type="checkbox" name="purgeRegion" value="${r.code}" ${has ? '' : 'disabled'}>
        <span>${esc(r.name)} <span class="muted">— ${meta}${r.current ? ' · отслеживается сейчас' : ''}</span></span>
      </label>`;
    })
    .join('');
  return `
    <div class="db-summary">
      Сейчас база занимает <b>${fmtBytes(stats.sizes.total)}</b> · объявлений в базе: <b>${fmtInt(stats.totalListings)}</b>${stats.totalSources ? ` · привязанных дублей с других площадок: <b>${fmtInt(stats.totalSources)}</b>` : ''}
      ${stats.sizes.wal > 1024 * 1024 ? `<span class="muted">(из них журнал WAL: ${fmtBytes(stats.sizes.wal)})</span>` : ''}
    </div>
    <div class="group-label" style="margin-top:14px">Области, данные которых можно удалить <span class="muted">— указано, сколько места занимает каждая</span></div>
    <div class="check-grid cols-2 db-region-list">${rows}</div>
    <div class="db-estimate" id="db-purge-estimate"></div>
    <div class="row-actions">
      <button type="button" class="btn danger" data-action="purge-regions" id="btn-purge-regions" disabled>Удалить данные выбранных областей</button>
      <button type="button" class="btn ghost small" data-action="select-other-regions">Отметить все, кроме отслеживаемых</button>
    </div>
    <p class="muted small db-purge-note">Удаляются объявления, привязанные дубли с других площадок, история цен, события, избранное и снимки рынка выбранных областей; настройки и другие области остаются. После удаления файл базы сжимается (VACUUM). Оценка освобождаемого места приблизительная. Отменить действие нельзя.</p>`;
}

function updatePurgeButton() {
  const sel = dbPurgeSelection();
  const btn = $('#btn-purge-regions');
  if (btn) btn.disabled = sel.codes.length === 0;
  const est = $('#db-purge-estimate');
  if (est) {
    if (!sel.picked.length) {
      est.innerHTML = '<span class="muted">Отметьте области — покажу, сколько объявлений удалится и сколько места освободится.</span>';
    } else {
      const total = state.dbStats?.sizes?.total || 0;
      const srcBits = sel.sources ? ` и ${fmtInt(sel.sources)} дубл. с других площадок` : '';
      est.innerHTML = `Будет удалено: <b>${fmtInt(sel.listings)}</b> объявл.${srcBits} · освободится <b>≈ ${fmtBytes(sel.bytes)}</b>${total ? ` из ${fmtBytes(total)}` : ''}`;
    }
  }
}

async function refreshDbStats() {
  try {
    state.dbStats = await api('/api/db/stats');
  } catch (err) {
    state.dbStats = { error: err.message };
  }
  const box = $('#db-purge-box');
  if (box) box.innerHTML = renderDbPurgeBox(state.dbStats);
  updatePurgeButton();
}

async function purgeSelectedRegions() {
  if (state.info?.scanning) {
    showToast('Идёт сканирование — дождитесь окончания', 'error');
    return;
  }
  const sel = dbPurgeSelection();
  const codes = sel.codes;
  if (!codes.length) return;
  const names = sel.picked.map((r) => r.name.replace(' область', '')).join(', ');
  const current = new Set(state.info?.settings?.regions || []);
  const touchesCurrent = codes.some((c) => current.has(c));
  const srcBits = sel.sources ? ` и привязанных дублей с других площадок: ${fmtInt(sel.sources)}` : '';
  const msg =
    `Удалить из базы данные областей: ${names}?\n\n` +
    `Будет удалено объявлений: ${fmtInt(sel.listings)}${srcBits} (вместе с историей цен, событиями, избранным и снимками рынка).\n` +
    `Сейчас база занимает ${fmtBytes(state.dbStats?.sizes?.total)}; после удаления и сжатия освободится примерно ${fmtBytes(sel.bytes)}.\n` +
    (touchesCurrent ? 'Внимание: среди них есть область, которая отслеживается сейчас — её объявления исчезнут до следующего сканирования.\n' : '') +
    'Отменить это действие нельзя.';
  if (!window.confirm(msg)) return;
  const btn = $('#btn-purge-regions');
  if (btn) btn.disabled = true;
  try {
    const res = await api('/api/db/purge', { method: 'POST', body: JSON.stringify({ regions: codes }) });
    showToast(`Удалено объявлений: ${fmtInt(res.deleted.listings)} · база: ${fmtBytes(res.sizeBefore)} → ${fmtBytes(res.sizeAfter)} (освободилось ${fmtBytes(Math.max(0, res.sizeBefore - res.sizeAfter))})`);
    await refreshState();
    await refreshDbStats();
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    updatePurgeButton();
  }
}

function areaKindTitle(regionCode, kind) {
  if (kind === 'district') return Number(regionCode) === 7 ? 'Районы Минска' : 'Районы';
  return AREA_KIND_LABELS[kind] || 'Прочее';
}

/** Список городов/районов области с чекбоксами (группами: города, районы, другие города) */
function renderAreaPicker(regionCode, selectedIds) {
  const list = state.info?.areasByRegion?.[regionCode] || [];
  const selected = new Set((selectedIds || []).map(Number));
  const html = ['city', 'district', 'other']
    .map((kind) => {
      const items = list.filter((a) => a.kind === kind);
      if (!items.length) return '';
      return `<div class="area-group">
        <div class="area-group-label">${esc(areaKindTitle(regionCode, kind))}</div>
        <div class="check-grid cols-3">
          ${items
            .map(
              (a) =>
                `<label class="check"><input type="checkbox" name="areas" value="${a.id}" ${selected.has(a.id) ? 'checked' : ''}> <span>${esc(a.name)}</span></label>`,
            )
            .join('')}
        </div>
      </div>`;
    })
    .join('');
  return html || '<div class="muted">Для этой области нет списка городов и районов — сканируется вся область.</div>';
}

/** Строка о последнем архиве в облако */
function backupStatusHtml(st) {
  if (!st) return '<span class="muted">архив ещё не делали</span>';
  if (!st.ok) return `<span class="error-text">✕ ошибка ${esc(timeAgo(st.ts))}: ${esc(st.error || '')}</span>`;
  const sizeBits = st.size ? ` (${fmtBytes(st.size)})` : '';
  const delBits = st.deleted ? ` · удалено старых: ${fmtInt(st.deleted)}` : '';
  return `<span class="ok-text">✓ архив ${esc(timeAgo(st.ts))}: ${esc(st.file || '')}${sizeBits}${delBits}</span>`;
}

async function backupNowFromForm() {
  const btn = $('#btn-backup-now');
  const resEl = $('#backup-result');
  const tokenEl = document.querySelector('input[name="backupYandexToken"]');
  const token = tokenEl ? tokenEl.value.trim() : '';
  const tgEl = document.querySelector('input[name="backupTelegram"]');
  const toTelegram = !!(tgEl && tgEl.checked);
  if (!token && !toTelegram) {
    showToast('Укажите OAuth-токен Яндекс Диска или отметьте отправку в Telegram', 'error');
    if (tokenEl) tokenEl.focus();
    return;
  }
  if (btn) btn.disabled = true;
  if (resEl) resEl.textContent = 'Сохраняю архив в облако…';
  try {
    const res = await api('/api/backup/now', { method: 'POST', body: JSON.stringify({ token, telegram: toTelegram }) });
    if (resEl) resEl.innerHTML = backupStatusHtml(res);
    if (res.ok) showToast(`Архив сохранён: ${res.file}`);
    else showToast('Не удалось сохранить архив: ' + (res.error || 'неизвестно'), 'error');
    refreshState().catch(() => {});
  } catch (err) {
    if (resEl) resEl.innerHTML = backupStatusHtml({ ok: false, ts: new Date().toISOString(), error: err.message });
    showToast(err.message, 'error');
  } finally {
    if (btn) btn.disabled = false;
  }
}

function renderSettings() {
  const info = state.info;
  if (!info) return;
  const s = info.settings;
  const selectedRegion = s.regions[0] || (info.regions[0] && info.regions[0].code);
  const app = $('#app');
  const p = P();
  const last = info.lastScan;
  const introText = p.hasHouseTypes
    ? 'Трекер сканирует все объявления о продаже домов, дач, коттеджей, таунхаусов и частей домов в выбранной области, городе или районе — на Kufar и (если включено) на Realt.by, irr.by, domovita.by, gohome.by и realty.by. Один и тот же объект с разных площадок показывается одной карточкой: основной считается карточка Kufar, а объявление с другой площадки прикрепляется к ней. Дополнительные фильтры ограничивают то, что показывается в списке, попадает в события и уведомления; на сбор данных они не влияют.'
    : 'Трекер сканирует все объявления о продаже земельных участков в выбранной области, городе или районе — на Kufar и (если включено) на Realt.by, irr.by, domovita.by, gohome.by и realty.by. Один и тот же участок с разных площадок показывается одной карточкой: основной считается карточка Kufar, а объявление с другой площадки прикрепляется к ней. Дополнительные фильтры ограничивают то, что показывается в списке, попадает в события и уведомления; на сбор данных они не влияют.';
  const realtHint = p.hasHouseTypes
    ? 'дома, коттеджи, дачи и таунхаусы в выбранной географии; дубли с Kufar объединяются в одну карточку'
    : 'участки в выбранной географии; дубли с Kufar объединяются в одну карточку';
  const irrHint = p.hasHouseTypes
    ? 'дома, дачи, коттеджи и таунхаусы в выбранной географии; дубли с Kufar объединяются в одну карточку'
    : 'участки в выбранной географии; дубли с Kufar объединяются в одну карточку';
  const dvHint = p.hasHouseTypes
    ? 'дома, дачи и коттеджи в выбранной географии; дубли с Kufar объединяются в одну карточку'
    : 'участки в выбранной географии; дубли с Kufar объединяются в одну карточку';
  const ghHint = p.hasHouseTypes
    ? 'дома, коттеджи, дачи и дома в деревне в выбранной географии; дубли с Kufar объединяются в одну карточку'
    : 'участки в выбранной географии; дубли с Kufar объединяются в одну карточку';
  const rtHint = p.hasHouseTypes
    ? 'дома, коттеджи и дачи в выбранной географии; дубли с Kufar объединяются в одну карточку'
    : 'участки в выбранной географии; дубли с Kufar объединяются в одну карточку';
  const tg = info.telegramStatus;
  const tgStatus = tg
    ? tg.ok
      ? `<span class="ok-text">✓ последнее сообщение отправлено ${esc(timeAgo(tg.ts))}</span>`
      : `<span class="error-text">✕ ошибка ${esc(timeAgo(tg.ts))}: ${esc(tg.error || '')}</span>`
    : '<span class="muted">ещё не отправляли</span>';

  app.innerHTML = `
    <form id="settings-form" class="settings" autocomplete="off" novalidate>
      <section class="card">
        <h2>Что отслеживать</h2>
        <p class="muted">${esc(introText)}</p>

        <div class="field-group">
          <div class="group-label">Площадки</div>
          <label class="check"><input type="checkbox" name="scanRealt" ${s.scanRealt !== false ? 'checked' : ''}> <span>Сканировать <b>Realt.by</b> <span class="muted">— ${esc(realtHint)}</span></span></label>
          <label class="check"><input type="checkbox" name="scanIrr" ${s.scanIrr !== false ? 'checked' : ''}> <span>Сканировать <b>irr.by</b> <span class="muted">— ${esc(irrHint)}</span></span></label>
          <label class="check"><input type="checkbox" name="scanDomovita" ${s.scanDomovita !== false ? 'checked' : ''}> <span>Сканировать <b>domovita.by</b> <span class="muted">— ${esc(dvHint)}</span></span></label>
          <label class="check"><input type="checkbox" name="scanGohome" ${s.scanGohome !== false ? 'checked' : ''}> <span>Сканировать <b>gohome.by</b> <span class="muted">— ${esc(ghHint)}</span></span></label>
          <label class="check"><input type="checkbox" name="scanRealty" ${s.scanRealty !== false ? 'checked' : ''}> <span>Сканировать <b>realty.by</b> (aria.by) <span class="muted">— ${esc(rtHint)}</span></span></label>
        </div>

        <div class="field-group">
          <div class="group-label">Область</div>
          <div class="field-row">
            <select class="select" id="set-region" name="region" aria-label="Область">
              ${info.regions
                .map((r) => `<option value="${r.code}" ${Number(selectedRegion) === r.code ? 'selected' : ''}>${esc(r.name)}</option>`)
                .join('')}
            </select>
            <span class="muted small">Сейчас отслеживается: <b>${esc(info.geographyLabel || '')}</b></span>
          </div>
        </div>

        <div class="field-group">
          <div class="group-label">Город / район <span class="muted">— можно выбрать несколько; если ничего не отмечено, сканируется вся область</span></div>
          <div id="set-areas" class="area-picker">${renderAreaPicker(selectedRegion, s.areas)}</div>
          <div class="row-actions">
            <button type="button" class="btn ghost small" data-action="clear-areas">Снять выбор (вся область)</button>
          </div>
        </div>

        ${
          p.hasHouseTypes
            ? `<div class="field-group">
          <div class="group-label">Тип дома <span class="muted">— если ничего не выбрано, отслеживаются все типы</span></div>
          <div class="check-grid cols-3">
            ${info.houseTypes
              .map(
                (t) => `<label class="check"><input type="checkbox" name="houseTypes" value="${esc(t.code)}" ${s.houseTypes.includes(t.code) ? 'checked' : ''}> <span>${esc(t.name)}</span></label>`,
              )
              .join('')}
          </div>
        </div>`
            : ''
        }

        <div class="field-group">
          <div class="group-label">Фильтры <span class="muted">— пустое поле означает «без ограничения»</span></div>
          <div class="range-grid">
            <div class="range"><span class="range-label">Цена, $</span><input class="input" type="number" name="priceMinUsd" min="0" step="1000" placeholder="от" value="${s.priceMinUsd ?? ''}"><span class="range-dash">—</span><input class="input" type="number" name="priceMaxUsd" min="0" step="1000" placeholder="до" value="${s.priceMaxUsd ?? ''}"></div>
            ${
              p.hasHouseTypes
                ? `<div class="range"><span class="range-label">Площадь, м²</span><input class="input" type="number" name="sizeMin" min="0" step="5" placeholder="от" value="${s.sizeMin ?? ''}"><span class="range-dash">—</span><input class="input" type="number" name="sizeMax" min="0" step="5" placeholder="до" value="${s.sizeMax ?? ''}"></div>`
                : ''
            }
            <div class="range"><span class="range-label">${p.hasHouseTypes ? 'Участок, соток' : 'Площадь участка, соток'}</span><input class="input" type="number" name="plotMin" min="0" step="1" placeholder="от" value="${s.plotMin ?? ''}"><span class="range-dash">—</span><input class="input" type="number" name="plotMax" min="0" step="1" placeholder="до" value="${s.plotMax ?? ''}"></div>
          </div>
          <div class="check-grid cols-2">
            <label class="check"><input type="checkbox" name="onlyPriceDown" ${s.onlyPriceDown ? 'checked' : ''}> <span>Только сниженные в цене <span class="muted">— цена ниже начальной</span></span></label>
            <label class="check"><input type="checkbox" name="onlyOwner" ${s.onlyOwner ? 'checked' : ''}> <span>Только от хозяина <span class="muted">— без агентств и компаний</span></span></label>
          </div>
        </div>
      </section>

      <section class="card">
        <h2>Расписание сканирования</h2>
        <div class="field-row">
          <label class="inline-field">Сканировать каждые
            <input class="input narrow" type="number" name="scanIntervalMin" min="${info.minIntervalMin}" max="${info.maxIntervalMin}" step="5" value="${s.scanIntervalMin}" required>
            минут
          </label>
        </div>
        <div class="field-row" style="margin-top:10px">
          <label class="inline-field">Минимальное изменение цены, чтобы считать его изменением:
            <input class="input narrow" type="number" name="priceChangeMinUsd" min="0" step="1" value="${s.priceChangeMinUsd ?? 100}"> $ /
            <input class="input narrow" type="number" name="priceChangeMinByn" min="0" step="1" value="${s.priceChangeMinByn ?? 300}"> BYN
          </label>
        </div>
        <p class="muted">Пока трекер запущен, он сам сканирует Kufar, Realt.by, irr.by, domovita.by, gohome.by и realty.by по расписанию. Минимум — ${info.minIntervalMin} минут, чтобы не создавать лишнюю нагрузку на площадки. Сейчас: ${last ? `последний скан ${esc(fmtDateTime(last.started_at))} (${last.ok ? 'успешно' : 'ошибка'}), страниц: ${last.pages}, объявлений: ${fmtInt(last.fetched)}` : 'сканирований ещё не было'}.</p>
        <p class="muted">Разово просканировать можно в любой момент кнопкой «Сканировать» вверху. Если трекер не запущен, а скан нужен по расписанию Windows — подойдёт команда <code>npm run scan</code>.</p>
      </section>

      <section class="card">
        <h2>Уведомления в Telegram <span class="muted">— необязательно</span></h2>
        <p class="muted">Создайте бота через <b>@BotFather</b> и скопируйте токен. Напишите своему боту любое сообщение (иначе он не сможет писать вам первым) и узнайте свой chat_id, например, через бота <b>@userinfobot</b>.</p>
        <div class="field-row">
          <label class="grow">Токен бота
            <input class="input" type="text" name="telegramToken" placeholder="123456789:AA…" value="${esc(s.telegramToken)}" spellcheck="false">
          </label>
          <label>Chat ID
            <input class="input" type="text" name="telegramChatId" placeholder="123456789" value="${esc(s.telegramChatId)}" spellcheck="false">
          </label>
        </div>
        <div class="check-grid cols-2">
          <label class="check"><input type="checkbox" name="notify_new" ${s.notify.new ? 'checked' : ''}> <span>Новые объявления по моим фильтрам</span></label>
          <label class="check"><input type="checkbox" name="notify_priceDown" ${s.notify.priceDown ? 'checked' : ''}> <span>Снижение цены</span></label>
          <label class="check"><input type="checkbox" name="notify_priceUp" ${s.notify.priceUp ? 'checked' : ''}> <span>Повышение цены</span></label>
          <label class="check"><input type="checkbox" name="notify_removed" ${s.notify.removed ? 'checked' : ''}> <span>Снятие с продажи</span></label>
        </div>
        <div class="row-actions">
          <button type="button" class="btn ghost" data-action="test-telegram" id="btn-test-tg">Проверить Telegram</button>
          <span id="tg-result" class="muted">${tgStatus}</span>
        </div>
      </section>

      <section class="card">
        <h2>Архив базы <span class="muted">— необязательно</span></h2>
        <p class="muted">Трекер может раз в день сохранять копию базы. Архив — это цельный файл базы на момент сохранения. Его можно отправлять в Telegram (файлом в чат, где работает бот) и/или на Яндекс Диск. На Диске в папке <code>kufar-tracker</code> хранятся последние 14 архивов, более старые удаляются автоматически.</p>
        <label class="check"><input type="checkbox" name="backupTelegram" ${s.backupTelegram ? 'checked' : ''}> <span>Отправлять архив файлом в Telegram (нужны бот и чат из блока выше)</span></label>
        <div class="field-row">
          <label class="grow">OAuth-токен Яндекс Диска (не нужен, если архив только в Telegram)
            <input class="input" type="password" name="backupYandexToken" placeholder="y0_Ag…" value="${esc(s.backupYandexToken)}" spellcheck="false" autocomplete="off">
          </label>
        </div>
        <label class="check"><input type="checkbox" name="backupEnabled" ${s.backupEnabled ? 'checked' : ''}> <span>Сохранять архив каждый день</span></label>
        <div class="row-actions">
          <button type="button" class="btn ghost" data-action="backup-now" id="btn-backup-now">Сделать архив сейчас</button>
          <a class="btn ghost" href="/api/backup/download">Скачать копию БД</a>
          <span id="backup-result">${backupStatusHtml(info.backupStatus)}</span>
        </div>
        <p class="muted small">Где взять токен: создайте приложение на oauth.yandex.ru с доступом к Диску (права cloud_api:disk.read и cloud_api:disk.write) и получите токен по ссылке вида https://oauth.yandex.ru/authorize?response_type=token&client_id=ВАШ_CLIENT_ID. Токен хранится только в локальной базе.</p>
      </section>

      <section class="card">
        <h2>База данных</h2>
        <p class="muted">Объявления хранятся в одном файле <code>${esc(p.dataDir)}/kufar.db</code>. Если какие-то области вам больше не нужны, их данные можно удалить — база уменьшится, а остальные области и настройки останутся нетронутыми.</p>
        <div id="db-purge-box">${renderDbPurgeBox(state.dbStats)}</div>
      </section>

      <div class="save-bar">
        <button type="submit" class="btn primary big" id="btn-save-settings">Сохранить настройки</button>
        <span class="muted" id="save-hint">После смены области или города трекер при следующем сканировании начнёт собирать данные по новой географии; уже собранная история сохраняется.</span>
        <span class="error-text" id="save-error"></span>
      </div>
    </form>`;
  refreshDbStats();
}

function collectSettingsForm() {
  const form = $('#settings-form');
  const fd = new FormData(form);
  const numOrNull = (name) => {
    const v = fd.get(name);
    if (v === null || String(v).trim() === '') return null;
    return Number(v);
  };
  const region = Number(fd.get('region'));
  const p = P();
  const payload = {
    regions: region ? [region] : state.info.settings.regions,
    areas: fd.getAll('areas').map(Number),
    priceMinUsd: numOrNull('priceMinUsd'),
    priceMaxUsd: numOrNull('priceMaxUsd'),
    plotMin: numOrNull('plotMin'),
    plotMax: numOrNull('plotMax'),
    onlyPriceDown: fd.get('onlyPriceDown') === 'on',
    onlyOwner: fd.get('onlyOwner') === 'on',
    scanIntervalMin: Number(fd.get('scanIntervalMin')),
    priceChangeMinUsd: numOrNull('priceChangeMinUsd'),
    priceChangeMinByn: numOrNull('priceChangeMinByn'),
    scanRealt: fd.get('scanRealt') === 'on',
    scanIrr: fd.get('scanIrr') === 'on',
    scanDomovita: fd.get('scanDomovita') === 'on',
    scanGohome: fd.get('scanGohome') === 'on',
    scanRealty: fd.get('scanRealty') === 'on',
    telegramToken: String(fd.get('telegramToken') || ''),
    telegramChatId: String(fd.get('telegramChatId') || ''),
    backupEnabled: fd.get('backupEnabled') === 'on',
    backupTelegram: fd.get('backupTelegram') === 'on',
    backupYandexToken: String(fd.get('backupYandexToken') || ''),
    notify: {
      new: fd.get('notify_new') === 'on',
      priceDown: fd.get('notify_priceDown') === 'on',
      priceUp: fd.get('notify_priceUp') === 'on',
      removed: fd.get('notify_removed') === 'on',
    },
  };
  if (p.hasHouseTypes) {
    payload.houseTypes = fd.getAll('houseTypes').map(String);
    payload.sizeMin = numOrNull('sizeMin');
    payload.sizeMax = numOrNull('sizeMax');
  }
  return payload;
}

async function saveSettingsFromForm(e) {
  e.preventDefault();
  const btn = $('#btn-save-settings');
  const errEl = $('#save-error');
  errEl.textContent = '';
  const payload = collectSettingsForm();
  btn.disabled = true;
  try {
    const res = await api('/api/settings', { method: 'PUT', body: JSON.stringify(payload) });
    state.info.settings = res.settings;
    await refreshState();
    showToast('Настройки сохранены');
    renderSettings();
  } catch (err) {
    errEl.textContent = err.message;
    showToast(err.message, 'error');
    btn.disabled = false;
  }
}

async function testTelegramFromForm() {
  const form = $('#settings-form');
  if (!form) return;
  const fd = new FormData(form);
  const result = $('#tg-result');
  const btn = $('#btn-test-tg');
  btn.disabled = true;
  result.textContent = 'Отправляю тестовое сообщение…';
  try {
    const res = await api('/api/test-telegram', {
      method: 'POST',
      body: JSON.stringify({ token: fd.get('telegramToken') || '', chatId: fd.get('telegramChatId') || '' }),
    });
    if (res.ok) {
      result.innerHTML = '<span class="ok-text">✓ сообщение отправлено — проверьте Telegram</span>';
      showToast('Тестовое сообщение отправлено');
    } else {
      result.innerHTML = `<span class="error-text">✕ ${esc(res.error || 'не удалось отправить')}</span>`;
    }
    refreshState().catch(() => {});
  } catch (err) {
    result.innerHTML = `<span class="error-text">✕ ${esc(err.message)}</span>`;
  }
  btn.disabled = false;
}

// ---------------------------------------------------------------------------
// Карточка объявления (модальное окно)
// ---------------------------------------------------------------------------

const SKIP_PARAMS = new Set(['type', 'category', 'coordinates', 'remuneration_type', 'address_tags_yandex']);

function formatParamValue(v) {
  if (v === null || v === undefined) return '';
  if (Array.isArray(v)) return v.join(', ');
  if (typeof v === 'boolean') return v ? 'да' : 'нет';
  if (typeof v === 'object') return '';
  return String(v);
}

async function openListing(adId) {
  state.modal = { adId, data: null, currency: 'usd', loading: true, error: null };
  document.body.classList.add('modal-open');
  renderModal();
  try {
    const data = await api('/api/listings/' + adId);
    if (state.modal.adId !== adId) return;
    state.modal.data = data;
    state.modal.loading = false;
    renderModal();
  } catch (err) {
    if (state.modal.adId !== adId) return;
    state.modal.loading = false;
    state.modal.error = err.message;
    renderModal();
  }
}

function closeModal() {
  state.modal = { adId: null, data: null, currency: 'usd', loading: false, error: null };
  document.body.classList.remove('modal-open');
  $('#modal-root').innerHTML = '';
}

function historyToPoints(history, currencyKey) {
  const pts = (history || [])
    .map((h) => ({
      x: new Date(h.ts).getTime(),
      y: currencyKey === 'usd' ? h.price_usd : h.price_byn,
      label: new Date(h.ts).toLocaleString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' }),
    }))
    .filter((p) => p.y != null);
  // Если все точки за один день — подписываем ось временем
  if (pts.length > 1 && pts.every((p) => new Date(p.x).toDateString() === new Date(pts[0].x).toDateString())) {
    for (const p of pts) p.axisLabel = new Date(p.x).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  }
  return pts;
}

/** Первая (начальная) цена карточки в валюте продавца */
function initialPriceLabel(l) {
  const cur = String(l.currency || '').toUpperCase();
  if (l.initial_price_native != null) return fmtNativeMoney(l.initial_price_native, cur || 'USD');
  if (cur === 'BYR' || cur === 'BYN') return fmtByn(l.initial_price_byn);
  return fmtUsd(l.initial_price_usd);
}

/** Строка таблицы «Изменения цены» — в валюте события (у дубля с другой площадки она своя) */
function priceEventRow(e, fallbackCurrency, fallbackSource) {
  const cur = String(e.currency || fallbackCurrency || '').toUpperCase();
  const hasNative = e.old_price_native != null || e.new_price_native != null;
  const bynCur = cur === 'BYR' || cur === 'BYN';
  const oldV = hasNative ? e.old_price_native : bynCur ? e.old_price_byn : e.old_price_usd;
  const newV = hasNative ? e.new_price_native : bynCur ? e.new_price_byn : e.new_price_usd;
  const fmt = (v) => (hasNative ? fmtNativeMoney(v, cur) : bynCur ? fmtByn(v) : fmtUsd(v));
  const diff = oldV != null && newV != null ? newV - oldV : null;
  const pct = oldV > 0 && diff != null ? (diff / oldV) * 100 : null;
  const src = e.source || fallbackSource || 'kufar';
  const srcName = src !== 'kufar' ? sourceLabel(src) : '';
  return `<tr>
    <td>${esc(fmtDateTime(e.ts))}${srcName ? ` <span class="src-inline ${sourceClass(src)}">${esc(srcName)}</span>` : ''}</td>
    <td>${oldV == null ? '—' : fmt(oldV)}</td>
    <td>${newV == null ? '—' : `<b>${fmt(newV)}</b>`}</td>
    <td class="num">${diff == null ? '—' : `<span class="${diff < 0 ? 'tone-down' : diff > 0 ? 'tone-up' : ''}">${diff > 0 ? '+' : diff < 0 ? '−' : ''}${fmt(Math.abs(diff))}${pct != null ? ` (${pct > 0 ? '+' : '−'}${fmtNum(Math.abs(pct), 1)}%)` : ''}</span>`}</td>
  </tr>`;
}

/** Блок привязанного дубля с другой площадки в карточке объявления */
function linkedSourceBlock(s, idx, currencyKey, mainAdId) {
  const label = sourceLabel(s.source);
  const price = s.price_native != null ? fmtNativeMoney(s.price_native, s.currency) : fmtUsd(s.price_usd);
  const active = s.is_active;
  const diffText = priceDiffText(s);
  let diffHtml = '';
  if (diffText) {
    const cls = s.price_diff_usd < 0 ? 'cheaper' : 'more';
    diffHtml = `<span class="linked-diff ${cls}">На ${esc(label)} ${esc(diffText)}</span>`;
  } else if (s.price_usd > 0) {
    diffHtml = `<span class="linked-same">Есть на ${esc(label)} · цена совпадает</span>`;
  }
  const cur = String(s.currency || '').toUpperCase();
  const extraPrice =
    cur !== 'USD' && s.price_usd > 0
      ? ` · <span class="muted">≈ ${fmtUsd(s.price_usd)}</span>`
      : cur === 'USD' && s.price_byn > 0
        ? ` · <span class="muted">${fmtByn(s.price_byn)}</span>`
        : '';
  const priceEvents = (s.events || []).filter((e) => ['price_down', 'price_up', 'reappeared'].includes(e.type));
  const hist = s.history || [];
  const bits = [...sizeBits(s), s.address || null].filter(Boolean);
  return `<div class="linked-block ${active ? '' : 'removed-src'}">
    <div class="linked-head">
      <div class="linked-head-left">
        <span class="src-inline ${sourceClass(s.source)}">${esc(label)}</span>
        ${active ? '' : '<span class="src-inline last-price">последняя цена</span>'}
        <span class="linked-price-big">${esc(price)}</span>
        ${extraPrice}
        ${active ? '' : `<span class="pill removed">снято / продано${s.removed_at ? ` ${fmtDate(s.removed_at)}` : ''}</span>`}
      </div>
      <div class="linked-head-right">${diffHtml}</div>
    </div>
    ${bits.length ? `<div class="linked-meta">${esc(bits.join(' · '))}</div>` : ''}
    <div class="linked-meta">
      На ${esc(label)} с ${esc(fmtDateFull(s.list_time))}${s.days_on_market != null ? ` · ${esc(fmtSoldDays(s.days_on_market))}` : ''} · в трекере с ${esc(fmtDateFull(s.first_seen))}${s.changes_count ? ` · изменений цены: ${fmtInt(s.changes_count)}` : ''}
    </div>
    ${reappearedNote(s) ? `<div class="l-reappeared">${esc(reappearedNote(s))}</div>` : ''}
    <div class="linked-actions">
      ${s.url ? `<a class="btn ghost small" href="${esc(s.url)}" target="_blank" rel="noopener">Открыть на ${esc(label)} ↗</a>` : ''}
      ${mainAdId ? `<button type="button" class="btn ghost small danger-text" data-action="unlink-duplicate" data-main-id="${mainAdId}" data-source="${esc(s.source)}" data-source-id="${esc(String(s.source_id))}">Не дубль</button>` : ''}
      ${s.match_meta ? `<span class="muted small">Дубль определён автоматически: ${esc(s.match_meta)}</span>` : ''}
    </div>
    ${
      hist.length
        ? `<div class="linked-history">
            <div class="group-label">История цены на ${esc(label)} <span class="muted">— точек: ${fmtInt(hist.length)}${hist.length === 1 ? ' (цена пока не менялась)' : ''}</span></div>
            ${hist.length > 1 ? `<div class="chart-wrap linked-chart" data-src-idx="${idx}"></div>` : ''}
          </div>`
        : ''
    }
    ${
      priceEvents.length
        ? `<table class="table compact linked-table">
            <thead><tr><th>Когда</th><th>Было</th><th>Стало</th><th class="num">Изменение</th></tr></thead>
            <tbody>${priceEvents.map((e) => priceEventRow(e, s.currency, s.source)).join('')}</tbody>
          </table>`
        : ''
    }
    ${s.body_short ? `<details class="linked-desc"><summary>Описание с ${esc(label)}</summary><p class="body-text">${esc(s.body_short)}</p></details>` : ''}
  </div>`;
}

function renderModal() {
  const root = $('#modal-root');
  const M = state.modal;
  if (!M.adId) {
    root.innerHTML = '';
    return;
  }
  const wrap = (inner) => `<div class="modal-backdrop" data-backdrop="1"><div class="modal" role="dialog" aria-modal="true">${inner}</div></div>`;

  if (M.loading) {
    root.innerHTML = wrap(`<div class="loading-block">Загружаю карточку объявления…</div>`);
    return;
  }
  if (M.error) {
    root.innerHTML = wrap(`<div class="error-box">Не удалось загрузить объявление: ${esc(M.error)}</div><div class="modal-foot"><button type="button" class="btn ghost" data-action="close-modal">Закрыть</button></div>`);
    return;
  }

  const p = P();
  const { listing: l, params, history, events, sources = [] } = M.data;
  const src = sourceClass(l.source);
  const srcLabel = sourceLabel(src);
  const chg = changeBadge(l);
  const mainSrcId = Number(l.source_id ?? l.ad_id);
  // В основной таблице — только изменения цены самой карточки; изменения дублей показаны в их блоках
  const priceEvents = events.filter(
    (e) =>
      ['price_down', 'price_up', 'reappeared'].includes(e.type) &&
      (e.source || 'kufar') === src &&
      Number(e.source_id ?? e.ad_id) === mainSrcId,
  );
  const linkedEventsCount = sources.reduce(
    (n, s) => n + (s.events || []).filter((e) => ['price_down', 'price_up', 'reappeared'].includes(e.type)).length,
    0,
  );
  const visibleParams = params.filter((p) => !SKIP_PARAMS.has(p.p) && formatParamValue(p.v) !== '');
  const mapUrl = l.lat && l.lon ? `https://yandex.by/maps/?pt=${l.lon},${l.lat}&z=15&l=map` : null;
  const img = l.image_url
    ? `<img src="${esc(l.image_url)}" alt="" onerror="this.closest('.modal-media').classList.add('noimg');this.remove()">`
    : '';
  const priceFmt = M.currency === 'usd' ? fmtUsd : fmtByn;
  const histPoints = historyToPoints(history, M.currency);
  const curUpper = String(l.currency || '').toUpperCase();
  const eurExtra =
    curUpper === 'EUR' && l.price_native != null
      ? `<span class="byn">${fmtNativeMoney(l.price_native, l.currency)}</span>`
      : '';
  const activeSources = sources.filter((s) => s.is_active);
  const diffList = activeSources.filter((s) => s.price_differs);
  const sameList = activeSources.filter((s) => !s.price_differs && s.price_usd > 0);
  const sameLabels = [...new Set(sameList.map((s) => sourceLabel(s.source)))];
  const sold = l.status === 'active' ? fmtSoldDays(l.days_on_market) : '';

  root.innerHTML = wrap(`
    <button type="button" class="modal-close" data-action="close-modal" aria-label="Закрыть">✕</button>
    <div class="modal-head">
      <div class="modal-media ${l.image_url ? '' : 'noimg'}">${img}<span class="thumb-ph big">${esc(p.logo)}</span></div>
      <div class="modal-info">
        <div class="modal-pills">
          ${sourcePill(src)}
          ${l.house_type ? `<span class="pill">${esc(l.house_type)}</span>` : ''}
          ${l.status === 'removed' ? `<span class="pill removed">снято / продано ${fmtDate(l.removed_at)}</span>` : `<span class="pill ok">в продаже</span>`}
          ${l.is_new && l.status !== 'removed' ? '<span class="pill new">новое</span>' : ''}
          ${diffList
            .map((s) => `<span class="pill price-diff" title="Цена на ${esc(sourceLabel(s.source))} отличается от цены на ${esc(sourceLabel(src))}">⇄ ${esc(sourceLabel(s.source))}: ${esc(priceDiffText(s))}</span>`)
            .join('')}
          ${sameLabels.length ? `<span class="pill same-price">также на ${esc(sameLabels.join(', '))} — цена совпадает</span>` : ''}
        </div>
        <h2 class="modal-title">${esc(l.subject || 'Без названия')}</h2>
        <div class="modal-place">📍 ${esc([l.region, l.district].filter(Boolean).join(', '))}${l.address ? ` · ${esc(l.address)}` : ''}
          ${mapUrl ? ` · <a href="${mapUrl}" target="_blank" rel="noopener">на карте ↗</a>` : ''}
        </div>
        <div class="modal-price">
          ${l.status === 'removed' && (l.price_usd > 0 || l.price_native > 0) ? '<span class="modal-last-tag">последняя цена</span>' : ''}
          ${l.price_usd > 0
            ? `<span class="big">${fmtUsd(l.price_usd)}</span>
               ${eurExtra}
               <span class="byn">${fmtByn(l.price_byn)}</span>
               ${perUnitValue(l) ? `<span class="ppm">${perUnitPriceHtml(l)}</span>` : ''}`
            : l.price_native > 0
              ? `<span class="big">${fmtNativeMoney(l.price_native, l.currency)}</span>`
              : `<span class="big">${l.status === 'removed' ? 'Последняя цена не указана' : 'Цена не указана'}</span>`}
        </div>
        <div class="modal-chg">${chg}${l.changes_count ? `<span class="muted"> · первая цена ${esc(initialPriceLabel(l))} · последнее изменение ${esc(fmtDateTime(l.last_change_at))}</span>` : ''}${l.status === 'removed' && (l.price_usd > 0 || l.price_native > 0) ? `<span class="muted"> · снято / продано ${esc(fmtDateFull(l.removed_at))}</span>` : ''}</div>
        ${reappearedNote(l) ? `<div class="l-reappeared modal-reappeared">${esc(reappearedNote(l))}</div>` : ''}
        <div class="modal-actions">
          <a class="btn primary" href="${esc(l.url)}" target="_blank" rel="noopener">Открыть на ${esc(srcLabel)} ↗</a>
          <button type="button" class="btn ghost ${l.is_favorite ? 'on' : ''}" id="modal-fav-btn" data-action="fav" data-id="${l.ad_id}">${l.is_favorite ? '★ В избранном' : '☆ В избранное'}</button>
        </div>
        <div class="user-note-box">
          <div class="user-note-row">
            <label class="user-note-label">Статус
              <select id="user-status" class="input small">
                ${[['','Без статуса'],['new','Новое'],['call','Позвонить'],['fit','Подходит'],['later','Подумать'],['no','Не подходит'],['hide','Скрыто']].map(([v,t]) => `<option value="${v}" ${(l.user_status||'')===v?'selected':''}>${t}</option>`).join('')}
              </select>
            </label>
            <button type="button" class="btn ghost small" data-action="save-user-note" data-id="${l.ad_id}">Сохранить</button>
          </div>
          <label class="user-note-label">Заметка
            <textarea id="user-note" class="input user-note-input" rows="2" placeholder="Например: созвониться завтра, торг до 95к...">${esc(l.user_note || '')}</textarea>
          </label>
        </div>
        <div class="modal-dates muted">
          На ${esc(srcLabel)} с ${esc(fmtDateFull(l.list_time))}${sold ? ` · ${esc(sold)}` : ''} · в трекере с ${esc(fmtDateFull(l.first_seen))} · последняя проверка ${esc(fmtDateTime(l.last_seen))}
          ${l.seller ? `<br>Продавец: ${esc(l.seller)}${l.company_ad ? ' (компания)' : ''}` : ''}
        </div>
      </div>
    </div>
    <div class="modal-body">
      ${
        sources.length
          ? `<section class="modal-section linked-section">
              <h3>Также на ${esc(sourceLabel(sources[0].source))}</h3>
              ${sources.map((s, i) => linkedSourceBlock(s, i, M.currency, l.ad_id)).join('')}
            </section>`
          : ''
      }

      <section class="modal-section">
        <div class="sec-head">
          <h3>История цены${src !== 'kufar' ? ` на ${esc(srcLabel)}` : ''}</h3>
          <div class="seg" id="hist-cur">
            <button type="button" data-cur="usd" class="${M.currency === 'usd' ? 'active' : ''}">USD</button>
            <button type="button" data-cur="byn" class="${M.currency === 'byn' ? 'active' : ''}">BYN</button>
          </div>
        </div>
        <div id="hist-chart" class="chart-wrap"></div>
        <p class="muted small" id="hist-hint"></p>
      </section>

      ${
        priceEvents.length
          ? `<section class="modal-section">
              <h3>Изменения цены</h3>
              <table class="table compact">
                <thead><tr><th>Когда</th><th>Было</th><th>Стало</th><th class="num">Изменение</th></tr></thead>
                <tbody>${priceEvents.map((e) => priceEventRow(e, l.currency, src)).join('')}</tbody>
              </table>
            </section>`
          : `<section class="modal-section"><h3>Изменения цены</h3><p class="muted">${
              linkedEventsCount
                ? `Цена основной карточки не менялась; изменения цены на другой площадке показаны в блоке выше.`
                : `Цена не менялась с начала отслеживания (${esc(fmtDateFull(l.first_seen))}).`
            }</p></section>`
      }

      <section class="modal-section">
        <h3>Характеристики</h3>
        <dl class="params">
          ${visibleParams.map((p) => `<div class="param"><dt>${esc(p.pl)}</dt><dd>${esc(formatParamValue(p.v))}</dd></div>`).join('')}
        </dl>
      </section>

      ${
        l.body_short
          ? `<section class="modal-section"><h3>Описание</h3><p class="body-text">${esc(l.body_short)}</p></section>`
          : ''
      }
    </div>`);

  // График истории цены основной карточки
  const histEl = $('#hist-chart');
  const hint = $('#hist-hint');
  renderLineChart(histEl, {
    points: histPoints,
    color: M.currency === 'usd' ? COLORS.accent : COLORS.blue,
    valueFmt: (v) => (M.currency === 'usd' ? fmtUsd(v) : fmtByn(v)),
    emptyText: 'Нет данных о цене',
  });
  if (hint) {
    if (history.length === 0) hint.textContent = '';
    else if (history.length === 1) {
      hint.textContent = `Это первая зафиксированная цена (${priceFmt(histPoints[0]?.y)}). Трекер сохраняет историю с ${fmtDateFull(l.first_seen)}; новые точки появятся, если продавец изменит цену.`;
    } else {
      hint.textContent = `Точек в истории: ${history.length}. Наведите курсор на точку, чтобы увидеть дату и цену.`;
    }
  }
  // Графики истории цены привязанных дублей
  $$('.linked-chart').forEach((el) => {
    const s = sources[Number(el.dataset.srcIdx)];
    if (!s) return;
    renderLineChart(el, {
      points: historyToPoints(s.history, M.currency),
      color: COLORS.blue,
      height: 200,
      valueFmt: (v) => (M.currency === 'usd' ? fmtUsd(v) : fmtByn(v)),
      emptyText: 'Нет данных о цене',
    });
  });
}

// ---------------------------------------------------------------------------
// Избранное
// ---------------------------------------------------------------------------

async function handleFavClick(btn) {
  const id = Number(btn.dataset.id);
  const currently = btn.classList.contains('on');
  const next = !currently;
  try {
    const res = await api('/api/favorites/' + id, { method: next ? 'POST' : 'DELETE' });
    $$(`[data-action="fav"][data-id="${id}"]`).forEach((b) => {
      b.classList.toggle('on', res.is_favorite);
      if (b.id === 'modal-fav-btn') b.textContent = res.is_favorite ? '★ В избранном' : '☆ В избранное';
      else {
        b.textContent = res.is_favorite ? '★' : '☆';
        b.title = res.is_favorite ? 'Убрать из избранного' : 'В избранное';
      }
    });
    for (const l of state.listings.items) if (l.ad_id === id) l.is_favorite = res.is_favorite;
    if (state.modal.data?.listing?.ad_id === id) state.modal.data.listing.is_favorite = res.is_favorite;
    showToast(res.is_favorite ? 'Добавлено в избранное' : 'Убрано из избранного');
    if (state.tab === 'listings' && state.listings.view === 'fav' && !res.is_favorite) loadListings();
    refreshState().catch(() => {});
  } catch (err) {
    showToast(err.message, 'error');
  }
}

// ---------------------------------------------------------------------------
// Глобальные обработчики
// ---------------------------------------------------------------------------

document.addEventListener('click', (e) => {
  const target = e.target instanceof Element ? e.target : null;
  if (!target) return;

  // Клик по фону модального окна
  if (target.matches('[data-backdrop]')) {
    closeModal();
    return;
  }

  const actionEl = target.closest('[data-action]');
  if (actionEl) {
    const action = actionEl.dataset.action;
    if (action === 'scan') return void triggerScan();
    if (action === 'fav') {
      e.stopPropagation();
      return void handleFavClick(actionEl);
    }
    if (action === 'close-modal') return void closeModal();
    if (action === 'goto-events') {
      state.tab = 'events';
      return void renderTab();
    }
    if (action === 'load-more') return void loadListings(true);
    if (action === 'export-csv') return void exportListingsCsv();
    if (action === 'reset-listings') {
      const L = state.listings;
      L.view = 'all';
      L.source = 'all';
      L.q = '';
      L.sort = 'newest';
      L.priceMin = '';
      L.priceMax = '';
      L.respectFilters = true;
      saveListingsPrefs();
      return void renderListings();
    }
    if (action === 'save-user-note') return void saveUserNote(actionEl);
    if (action === 'unlink-duplicate') return void unlinkDuplicate(actionEl);
    if (action === 'test-telegram') return void testTelegramFromForm();
    if (action === 'backup-now') return void backupNowFromForm();
    if (action === 'purge-regions') return void purgeSelectedRegions();
    if (action === 'select-other-regions') {
      const current = new Set(state.info?.settings?.regions || []);
      $$('input[name="purgeRegion"]').forEach((cb) => {
        if (!cb.disabled) cb.checked = !current.has(Number(cb.value));
      });
      updatePurgeButton();
      return;
    }
    if (action === 'clear-areas') {
      $$('#set-areas input[name="areas"]').forEach((cb) => {
        cb.checked = false;
      });
      return;
    }
    if (action === 'e-reset-dates') {
      state.events.from = '';
      state.events.to = '';
      const fromEl = $('#e-from');
      const toEl = $('#e-to');
      if (fromEl) fromEl.value = '';
      if (toEl) toEl.value = '';
      if (fromEl) fromEl.removeAttribute('max');
      if (toEl) toEl.removeAttribute('min');
      const resetEl = $('#e-reset-dates');
      if (resetEl) resetEl.hidden = true;
      loadEvents();
      return;
    }
  }

  const tabEl = target.closest('[data-tab]');
  if (tabEl) {
    state.tab = tabEl.dataset.tab;
    renderTab();
    return;
  }

  const metricEl = target.closest('[data-metric]');
  if (metricEl) {
    state.dash.metric = metricEl.dataset.metric;
    drawDashChart();
    return;
  }

  const curEl = target.closest('[data-cur]');
  if (curEl) {
    state.modal.currency = curEl.dataset.cur;
    renderModal();
    return;
  }

  const lviewEl = target.closest('[data-lview]');
  if (lviewEl) {
    state.listings.view = lviewEl.dataset.lview;
    $$('#l-chips [data-lview]').forEach((b) => b.classList.toggle('active', b === lviewEl));
    const respect = $('#l-respect');
    if (respect) {
      respect.disabled = state.listings.view === 'fav';
      respect.closest('.check')?.classList.toggle('disabled', state.listings.view === 'fav');
    }
    saveListingsPrefs();
    loadListings();
    return;
  }

  const lsrcEl = target.closest('[data-lsource]');
  if (lsrcEl) {
    state.listings.source = lsrcEl.dataset.lsource;
    $$('#l-source [data-lsource]').forEach((b) => b.classList.toggle('active', b === lsrcEl));
    saveListingsPrefs();
    loadListings();
    return;
  }

  const etypeEl = target.closest('[data-etype]');
  if (etypeEl) {
    state.events.type = etypeEl.dataset.etype;
    $$('#e-chips [data-etype]').forEach((b) => b.classList.toggle('active', b === etypeEl));
    loadEvents();
    return;
  }

  // Клик по объявлению или событию — открыть карточку
  const listingEl = target.closest('.listing');
  if (listingEl && !target.closest('a, button, input, select')) {
    return void openListing(Number(listingEl.dataset.id));
  }
  const eventEl = target.closest('.event-item');
  if (eventEl && !target.closest('a, button')) {
    return void openListing(Number(eventEl.dataset.adId));
  }
});

document.addEventListener('change', (e) => {
  const t = e.target;
  if (!(t instanceof HTMLElement)) return;
  if (t.id === 'dash-scope') {
    state.dash.scope = t.value;
    state.dash.data = null;
    renderDashboard();
  } else if (t.id === 'dash-type') {
    state.dash.type = t.value;
    state.dash.data = null;
    renderDashboard();
  } else if (t.id === 'l-sort') {
    state.listings.sort = t.value;
    saveListingsPrefs();
    loadListings();
  } else if (t.id === 'l-respect') {
    state.listings.respectFilters = t.checked;
    saveListingsPrefs();
    loadListings();
  } else if (t.id === 'l-highlight') {
    state.ui.highlightSources = t.checked;
    savePref(PREF_HIGHLIGHT_SOURCES, t.checked);
    const L = state.listings;
    const listEl = $('#l-list');
    if (state.tab === 'listings' && listEl && L.items.length && !L.loading) {
      listEl.innerHTML = L.items.map(listingCard).join('');
    }
    showToast(t.checked ? 'Подсветка источников включена' : 'Подсветка источников выключена');
  } else if (t.id === 'e-respect') {
    state.events.respectFilters = t.checked;
    loadEvents();
  } else if (t.id === 'e-source') {
    state.events.source = t.value;
    loadEvents();
  } else if (t.id === 'e-from' || t.id === 'e-to') {
    const id = t.id === 'e-from' ? 'e-from' : 'e-to';
    if (id === 'e-from') state.events.from = t.value;
    else state.events.to = t.value;
    const fromEl = $('#e-from');
    const toEl = $('#e-to');
    if (fromEl) {
      if (state.events.to) fromEl.setAttribute('max', state.events.to);
      else fromEl.removeAttribute('max');
    }
    if (toEl) {
      if (state.events.from) toEl.setAttribute('min', state.events.from);
      else toEl.removeAttribute('min');
    }
    const resetEl = $('#e-reset-dates');
    if (resetEl) resetEl.hidden = !(state.events.from || state.events.to);
    loadEvents();
  } else if (t.id === 'set-region') {
    const picker = $('#set-areas');
    if (picker) picker.innerHTML = renderAreaPicker(Number(t.value), []);
  } else if (t.name === 'purgeRegion') {
    updatePurgeButton();
  }
});

let searchTimer = null;
document.addEventListener('input', (e) => {
  const t = e.target;
  if (!(t instanceof HTMLElement)) return;
  if (t.id === 'l-q') {
    state.listings.q = t.value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => { saveListingsPrefs(); loadListings(); }, 350);
  } else if (t.id === 'l-price-min' || t.id === 'l-price-max') {
    if (t.id === 'l-price-min') state.listings.priceMin = t.value;
    else state.listings.priceMax = t.value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => { saveListingsPrefs(); loadListings(); }, 450);
  }
});

document.addEventListener('submit', (e) => {
  if (e.target instanceof HTMLElement && e.target.id === 'settings-form') {
    saveSettingsFromForm(e);
  }
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && state.modal.adId) closeModal();
});

function renderTab() {
  $$('#tabs .tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === state.tab));
  if (state.tab === 'dashboard') renderDashboard();
  else if (state.tab === 'listings') renderListings();
  else if (state.tab === 'events') renderEvents();
  else renderSettings();
}

const LISTINGS_PREFS_KEY = 'kt_listings_prefs_v1';
function loadListingsPrefs() {
  try {
    const raw = localStorage.getItem(LISTINGS_PREFS_KEY);
    if (!raw) return;
    const p = JSON.parse(raw);
    const L = state.listings;
    if (typeof p.view === 'string') L.view = p.view;
    if (typeof p.source === 'string') L.source = p.source;
    if (typeof p.q === 'string') L.q = p.q;
    if (typeof p.sort === 'string') L.sort = p.sort;
    if (typeof p.priceMin === 'string') L.priceMin = p.priceMin;
    if (typeof p.priceMax === 'string') L.priceMax = p.priceMax;
    if (typeof p.respectFilters === 'boolean') L.respectFilters = p.respectFilters;
  } catch {}
}
function saveListingsPrefs() {
  try {
    const L = state.listings;
    localStorage.setItem(LISTINGS_PREFS_KEY, JSON.stringify({
      view: L.view, source: L.source, q: L.q, sort: L.sort,
      priceMin: L.priceMin, priceMax: L.priceMax, respectFilters: L.respectFilters,
    }));
  } catch {}
}

async function init() {
  initProfileSwitch();
  loadListingsPrefs();
  try {
    await refreshState();
  } catch (err) {
    $('#app').innerHTML = `<div class="card error-box">Не удалось подключиться к трекеру: ${esc(err.message)}.<br>Убедитесь, что приложение запущено (ярлык «${esc(document.title || 'Kufar Дом Трекер')}» или команда <code>npm start</code>), и обновите страницу.</div>`;
    return;
  }
  renderTab();
  setInterval(pollState, 3000);
}

init();
