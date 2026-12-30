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
  const key = state.info?.profileKey || p.key;
  $$('#profile-switch [data-profile-link]').forEach((el) => {
    const on = el.dataset.profileLink === key;
    el.classList.toggle('active', on);
    if (on) el.setAttribute('aria-current', 'true');
    else el.removeAttribute('aria-current');
  });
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
    if (link.classList.contains('active')) return;
    // if user clicked the current profile marker, do nothing
    const currentKey = state.info?.profileKey;
    if (currentKey && link.dataset.profileLink === currentKey) return;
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

const EVENT_LABELS = {
  new: { cls: 'new', text: 'Новое' },
  price_down: { cls: 'down', text: '▼ Снижена' },
  price_up: { cls: 'up', text: '▲ Повышена' },
  removed: { cls: 'removed', text: 'Снято / продано' },
  reappeared: { cls: 'reappeared', text: 'Снова в продаже' },
};

/** Нативная цена события (валюта продавца) с откатом на USD/BYN-поля старых событий */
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

const EVENT_FILTERS = [
  ['', 'Все события'],
  ['price_down', '▼ Снижение цены'],
  ['price_up', '▲ Повышение цены'],
  ['new', 'Новые объявления'],
  ['removed', 'Снятые с продажи'],
];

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
      $$('#tabs [data-tab]').forEach((b) => b.classList.toggle('active', b.dataset.tab === state.tab));
      return void renderTab();
    }
    if (action === 'load-more') return void loadListings(true);
    if (action === 'export-csv') return void exportListingsCsv();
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
    $$('#tabs [data-tab]').forEach((b) => b.classList.toggle('active', b.dataset.tab === state.tab));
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
    loadListings();
    return;
  }

  const lsrcEl = target.closest('[data-lsource]');
  if (lsrcEl) {
    state.listings.source = lsrcEl.dataset.lsource;
    $$('#l-source [data-lsource]').forEach((b) => b.classList.toggle('active', b === lsrcEl));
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
    loadListings();
  } else if (t.id === 'l-respect') {
    state.listings.respectFilters = t.checked;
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
    searchTimer = setTimeout(() => loadListings(), 350);
  } else if (t.id === 'l-price-min' || t.id === 'l-price-max') {
    if (t.id === 'l-price-min') state.listings.priceMin = t.value;
    else state.listings.priceMax = t.value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => loadListings(), 450);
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

async function init() {
  initProfileSwitch();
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

function numOrNull(v){ if(v===''||v==null) return null; const n=Number(v); return Number.isFinite(n)?n:null; }
function cardSourceLabels(l){
  const labels = [];
  const seen = new Set();
  const push = (src) => { const k=String(src||''); if(!k||seen.has(k)) return; seen.add(k); labels.push(sourceLabel(k)); };
  push(l.source || 'kufar');
  for (const s of (l.linked_sources || [])) if (s.is_active) push(s.source);
  return labels;
}

function exportListingsCsv(){
  const L = state.listings;
  const p = buildListParams(0);
  p.delete('limit'); p.delete('offset');
  window.location.href = '/api/export.csv?' + p.toString();
}

function renderTab(){
  $$('#tabs [data-tab]').forEach((b) => b.classList.toggle('active', b.dataset.tab === state.tab));
  if (state.tab === 'dashboard') renderDashboard();
  else if (state.tab === 'listings') renderListings();
  else if (state.tab === 'events') renderEvents();
  else renderSettings();
}

function renderListings(){
  const L = state.listings;
  const el = $('#app');
  const profile = P();
  let typeOptions = '<option value="">Все типы</option>';
  if (profile.hasHouseTypes) {
    const types = (typeof HOUSE_TYPES !== 'undefined' ? HOUSE_TYPES : (profile.houseTypes || []));
    typeOptions += types.map(t => '<option value="'+esc(String(t.code))+'" '+(String(L.type)===String(t.code)?'selected':'')+'>'+esc(t.name)+'</option>').join('');
  } else if (profile.breakdown === 'plotRanges') {
    typeOptions += (profile.plotRanges || []).map(t => '<option value="'+esc(t.code)+'" '+(String(L.type)===String(t.code)?'selected':'')+'>'+esc(t.name)+'</option>').join('');
  }
  const _sf = (typeof SOURCE_FILTERS !== 'undefined' ? SOURCE_FILTERS : [['all','Все площадки']]);
  const sourceOptions = _sf.map(o => { const key=Array.isArray(o)?o[0]:(o.key||o.value); const label=Array.isArray(o)?o[1]:(o.label||o.name); return '<option value="'+esc(String(key))+'" '+(L.source===key?'selected':'')+'>'+esc(String(label))+'</option>'; }).join('');
  const sortOptions = [['newest','Сначала новые'],['price_asc','Цена ↑'],['price_desc','Цена ↓'],['price_m2_asc', (profile.perUnitLabel||'$/м²') + ' ↑'],['changed','Недавно менялась цена']].map(([v,l])=>'<option value="'+v+'" '+(L.sort===v?'selected':'')+'>'+esc(l)+'</option>').join('');
  const _lv = (typeof LIST_VIEWS !== 'undefined' ? LIST_VIEWS : [['all','Все'],['new','Новые'],['changed','Цена менялась'],['fav','Избранное']]);
  const viewBtns = _lv.map(v=>{ const key=Array.isArray(v)?v[0]:(v.key||v.value); const label=Array.isArray(v)?v[1]:(v.label||v.name); return '<button class="pill '+(L.view===key?'active':'')+'" data-list-view="'+esc(String(key))+'">'+esc(String(label))+'</button>'; }).join('');

  el.innerHTML =
    '<div class="card toolbar-card">' +
      '<div class="toolbar">' +
        '<div class="chips"><span class="chips-label">Показать:</span>' + viewBtns + '</div>' +
        '<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-left:auto">' +
          '<input id="l-q" class="select" style="min-width:220px" placeholder="Поиск: адрес, район, текст…" value="'+esc(L.q||'')+'">' +
          '<select id="l-type" class="select">'+typeOptions+'</select>' +
          '<select id="l-source" class="select">'+sourceOptions+'</select>' +
          '<select id="l-sort" class="select">'+sortOptions+'</select>' +
          '<button class="btn btn-small" id="btn-export-csv" data-action="export-csv">CSV</button>' +
        '</div>' +
      '</div>' +
      '<div class="toolbar-note muted" id="l-note"></div>' +
    '</div>' +
    '<div id="l-list" style="margin-top:14px"><div class="loading-block">Загружаю объявления…</div></div>' +
    '<div id="l-more" style="margin-top:12px;display:flex;justify-content:center"></div>';

  el.querySelectorAll('[data-list-view]').forEach(btn => btn.addEventListener('click', () => {
    L.view = btn.dataset.listView; L.offset = 0; renderListings(); loadListings(false);
  }));
  $('#l-q')?.addEventListener('input', (e) => { L.q = e.target.value; clearTimeout(searchTimer); searchTimer = setTimeout(()=>loadListings(false), 350); });
  $('#l-type')?.addEventListener('change', (e)=>{ L.type = e.target.value; loadListings(false); });
  $('#l-source')?.addEventListener('change', (e)=>{ L.source = e.target.value; loadListings(false); });
  $('#l-sort')?.addEventListener('change', (e)=>{ L.sort = e.target.value; loadListings(false); });
  loadListings(false);
}

function paintListings(append){
  const L = state.listings;
  const listEl = $('#l-list');
  const note = $('#l-note');
  const more = $('#l-more');
  if (note) note.textContent = L.error ? ('Ошибка: ' + L.error) : (L.total ? ('Найдено: ' + fmtInt(L.total)) : (L.loading ? '' : 'Ничего не найдено'));
  if (!listEl) return;
  if (L.error) { listEl.innerHTML = '<div class="error-box">'+esc(L.error)+'</div>'; if(more) more.innerHTML=''; return; }
  if (!L.items.length && !L.loading) { listEl.innerHTML = '<div class="empty">Объявлений нет.</div>'; if(more) more.innerHTML=''; return; }
  listEl.innerHTML = L.items.map(renderListingCard).join('');
  if (more) {
    const hasMore = L.items.length < L.total;
    more.innerHTML = hasMore ? '<button class="btn" id="l-load-more">Показать ещё</button>' : '';
    $('#l-load-more')?.addEventListener('click', ()=> loadListings(true));
  }
}

function renderListingCard(l){
  const p = P();
  const title = esc(l.subject || p.itemTitle || 'Объявление');
  const place = esc([l.region, l.district, l.address].filter(Boolean).join(' · '));
  const priceUsd = l.price_usd ? fmtUsd(l.price_usd) : '—';
  const priceByn = l.price_byn ? fmtInt(l.price_byn) + ' BYN' : '';
  const per = (p.metricField === 'plot_sotki') ? (l.price_per_sotka_usd ? (fmtInt(l.price_per_sotka_usd)+' $/сотку') : '') : (l.price_per_m2_usd ? (fmtInt(l.price_per_m2_usd)+' $/м²') : '');
  const bits = [];
  if (p.hasHouseTypes && l.house_type) bits.push(esc(l.house_type));
  if (l.size_m2) bits.push(fmtNum(l.size_m2,0)+' м²');
  if (l.plot_sotki) bits.push(fmtNum(l.plot_sotki,2).replace(/\.00$/,'')+' сот.');
  if (l.rooms) bits.push(l.rooms+' комн.');
  if (l.year_built) bits.push(l.year_built+' г.');
  const badges = [];
  if (l.is_favorite) badges.push('<span class="pill">★</span>');
  if (l.is_new) badges.push('<span class="pill new">новое</span>');
  if (l.status === 'removed') badges.push('<span class="pill removed">снято</span>');
  if ((l.changes_count||0) > 0) badges.push('<span class="pill ok">цена менялась</span>');
  const linked = (l.linked_sources||[]).filter(s=>s.is_active);
  if (linked.length) badges.push('<span class="pill hl-badge dup" title="Есть дубли на других площадках">дубль '+esc(linked.map(s=>sourceLabel(s.source)).join('+'))+'</span>');
  const market = (typeof marketLine === 'function') ? marketLine(l) : '';
  const img = l.image_url ? '<img src="'+esc(l.image_url)+'" alt="" loading="lazy" style="width:100%;height:100%;object-fit:cover">' : '<div class="thumb-ph">🏠</div>';
  const src = sourceLabel(l.source||'kufar');
  return '<article class="card listing-card" data-open-ad="'+l.ad_id+'" style="margin-bottom:12px;cursor:pointer">' +
    '<div style="display:flex;gap:14px;align-items:flex-start">' +
      '<div class="listing-thumb" style="width:140px;min-width:140px;height:100px;border-radius:10px;overflow:hidden;background:var(--gray-bg);display:flex;align-items:center;justify-content:center">'+img+'</div>' +
      '<div style="flex:1;min-width:0">' +
        '<div style="display:flex;gap:8px;align-items:flex-start;justify-content:space-between">' +
          '<div><div style="font-weight:700;line-height:1.3">'+title+'</div><div class="muted" style="margin-top:4px">'+(place || '—')+'</div></div>' +
          '<button class="btn btn-small '+(l.is_favorite?'on':'')+'" data-action="fav" data-id="'+l.ad_id+'" title="В избранное">★</button>' +
        '</div>' +
        '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">'+badges.join('')+'</div>' +
        '<div class="muted" style="margin-top:6px;font-size:13px">'+bits.join(' · ')+(bits.length?' · ':'')+esc(src)+'</div>' +
        market +
      '</div>' +
      '<div style="text-align:right;min-width:140px">' +
        '<div style="font-size:20px;font-weight:800">'+priceUsd+'</div>' +
        '<div class="muted">'+priceByn+'</div>' +
        '<div class="muted" style="margin-top:4px">'+esc(per)+'</div>' +
        '<div class="muted" style="margin-top:8px;font-size:12px">'+esc(fmtDate(l.list_time || l.first_seen))+'</div>' +
      '</div>' +
    '</div>' +
  '</article>';
}

function paintEvents(){
  const st = state.events;
  const el = $('#e-feed');
  const note = $('#events-note');
  if (note) note.textContent = st.error ? ('Ошибка: '+st.error) : (st.total ? ('Событий: '+fmtInt(st.total)) : (st.loading?'':'Событий нет'));
  if (!el) return;
  if (st.error) { el.innerHTML = '<div class="error-box">'+esc(st.error)+'</div>'; return; }
  if (!st.items.length && !st.loading) { el.innerHTML = '<div class="empty">Событий нет.</div>'; return; }
  el.innerHTML = st.items.map(renderEventRow).join('');
}


function renderEvents(){
  const st = state.events;
  const el = $('#app');
  const filters = (typeof EVENT_FILTERS !== 'undefined' ? EVENT_FILTERS : [['','Все'],['new','Новые'],['price_down','Цена вниз'],['price_up','Цена вверх'],['removed','Снято'],['reappeared','Снова в продаже']]);
  const opts = filters.map(f=>{ const key=Array.isArray(f)?f[0]:(f.key||''); const label=Array.isArray(f)?f[1]:(f.label||key); return '<option value="'+esc(String(key))+'" '+(String(st.type)===String(key)?'selected':'')+'>'+esc(String(label))+'</option>'; }).join('');
  const srcOpts = (typeof SOURCE_FILTERS !== 'undefined' ? SOURCE_FILTERS : [['','Все площадки']]).map(o=>{ const key=Array.isArray(o)?o[0]:(o.key||''); const label=Array.isArray(o)?o[1]:(o.label||key); return '<option value="'+esc(String(key))+'" '+(String(st.source||'')===String(key)?'selected':'')+'>'+esc(String(label))+'</option>'; }).join('');
  el.innerHTML =
    '<div class="card toolbar-card">' +
      '<div class="toolbar">' +
        '<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">' +
          '<label class="muted">Тип <select id="ev-type" class="select">'+opts+'</select></label>' +
          '<label class="muted">Площадка <select id="ev-source" class="select">'+srcOpts+'</select></label>' +
          '<label class="check" style="margin-left:8px"><input type="checkbox" id="ev-nofilters" '+(!st.respectFilters?'checked':'')+'> <span>Игнорировать фильтры</span></label>' +
        '</div>' +
      '</div>' +
      '<div class="toolbar-note muted" id="events-note"></div>' +
    '</div>' +
    '<div class="card" style="margin-top:14px"><div id="e-feed" class="events-list"><div class="loading-block">Загрузка…</div></div></div>';
  $('#ev-type')?.addEventListener('change', (e)=>{ st.type = e.target.value; loadEvents(); });
  $('#ev-source')?.addEventListener('change', (e)=>{ st.source = e.target.value; loadEvents(); });
  $('#ev-nofilters')?.addEventListener('change', (e)=>{ st.respectFilters = !e.target.checked; loadEvents(); });
  loadEvents();
}



function renderAreaPicker(){
  const box = $('#areas-picker');
  if (!box) return;
  const info = state.info || {};
  const settings = info.settings || {};
  const regions = (info.regions || []);
  const regionAreas = info.regionAreas || {};
  const selectedRegion = Number((settings.regions && settings.regions[0]) || 0);
  const selectedAreas = new Set((settings.areas || []).map(Number));
  const areas = regionAreas[selectedRegion] || regionAreas[String(selectedRegion)] || [];
  if (!areas.length) { box.innerHTML = '<div class="muted">Для этой области список городов/районов недоступен.</div>'; return; }
  box.innerHTML = areas.map(a => {
    const checked = selectedAreas.has(Number(a.id)) ? 'checked' : '';
    return '<label class="check"><input type="checkbox" name="areas" value="'+esc(String(a.id))+'" '+checked+'> <span>'+esc(a.name)+'</span></label>';
  }).join('');
}



function renderDbPurgeBox(stats){
  if (!stats) return '<div class="muted">Загрузка сведений о базе…</div>';
  if (stats.error) return '<div class="error-box">Не удалось получить сведения о базе: '+esc(stats.error)+'</div>';
  const rows = (stats.regions || []).map((r) => {
    const has = r.listings > 0 || r.sources > 0;
    const srcBits = r.sources ? ' + '+fmtInt(r.sources)+' дубл. с других площадок' + (r.sourcesActive != null ? ' (в продаже '+fmtInt(r.sourcesActive)+')' : '') : '';
    const meta = has ? (fmtInt(r.listings)+' объявл.'+srcBits+(r.listings ? ' (активных '+fmtInt(r.active)+')' : '')+' · ≈ '+fmtBytes(r.bytes)) : 'нет данных';
    return '<label class="check db-region '+(has ? '' : 'disabled')+'" title="'+esc(r.name)+'">' +
      '<input type="checkbox" name="purgeRegion" value="'+r.code+'" '+(has ? '' : 'disabled')+'>' +
      '<span>'+esc(r.name)+' <span class="muted">— '+meta+(r.current ? ' · отслеживается сейчас' : '')+'</span></span>' +
    '</label>';
  }).join('');
  return '<div class="db-summary">Сейчас база занимает <b>'+fmtBytes(stats.sizes.total)+'</b> · объявлений в базе: <b>'+fmtInt(stats.totalListings)+'</b>'+(stats.totalSources ? ' · привязанных дублей с других площадок: <b>'+fmtInt(stats.totalSources)+'</b>' : '') + (stats.sizes.wal > 1024*1024 ? ' <span class="muted">(из них журнал WAL: '+fmtBytes(stats.sizes.wal)+')</span>' : '') + '</div>' +
    '<div class="group-label" style="margin-top:14px">Области, данные которых можно удалить</div>' +
    '<div class="db-regions" style="margin-top:8px;display:flex;flex-direction:column;gap:8px">'+rows+'</div>';
}



function renderSettings(){
  const el = $('#app');
  const info = state.info || {};
  const s = info.settings || {};
  const p = P();
  const regions = info.regions || [];
  const region = (s.regions && s.regions[0]) || '';
  const houseTypes = (info.houseTypes || []);
  const regionOptions = regions.map(r => '<option value="'+r.code+'" '+(String(r.code)===String(region)?'selected':'')+'>'+esc(r.name)+'</option>').join('');
  const houseTypeChecks = houseTypes.map(t => '<label class="check"><input type="checkbox" name="houseTypes" value="'+esc(String(t.code))+'" '+((s.houseTypes||[]).map(String).includes(String(t.code))?'checked':'')+'> <span>'+esc(t.name)+'</span></label>').join('');
  const backup = info.backup || {};
  const lastScan = info.lastScan;

  el.innerHTML =
  '<div class="settings">' +
    '<form id="settings-form" class="card">' +
      '<div class="card-head"><div><div class="section-title">Настройки</div><p class="muted">Профиль: '+esc(p.title||'')+' · порт '+esc(String(info.port||''))+' · БД '+esc(String(info.dbPath||''))+'</p></div></div>' +

      '<div class="field-group"><div class="group-label">География</div>' +
        '<div class="field-row"><label>Область<select name="region" class="select" id="set-region">'+regionOptions+'</select></label></div>' +
        '<div class="field-row"><div style="flex:1"><div class="muted" style="margin-bottom:6px">Города / районы (пусто = вся область)</div><div id="areas-picker" class="areas-picker" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:6px"></div><div style="margin-top:8px"><button type="button" class="btn btn-small" data-action="clear-areas">Снять выбор городов</button></div></div></div>' +
      '</div>' +

      (p.hasHouseTypes ? '<div class="field-group"><div class="group-label">Типы домов</div><div style="display:flex;flex-wrap:wrap;gap:10px">'+houseTypeChecks+'</div></div>' : '') +

      '<div class="field-group"><div class="group-label">Цена и параметры</div>' +
        '<div class="field-row">' +
          '<label>Цена от, $<input class="select" type="number" name="priceMinUsd" value="'+esc(s.priceMinUsd??'')+'"></label>' +
          '<label>Цена до, $<input class="select" type="number" name="priceMaxUsd" value="'+esc(s.priceMaxUsd??'')+'"></label>' +
        '</div>' +
        (p.hasHouseTypes ? '<div class="field-row"><label>Площадь от, м²<input class="select" type="number" name="sizeMin" value="'+esc(s.sizeMin??'')+'"></label><label>Площадь до, м²<input class="select" type="number" name="sizeMax" value="'+esc(s.sizeMax??'')+'"></label></div>' : '') +
        '<div class="field-row">' +
          '<label>Участок от, сот.<input class="select" type="number" step="0.01" name="plotMin" value="'+esc(s.plotMin??'')+'"></label>' +
          '<label>Участок до, сот.<input class="select" type="number" step="0.01" name="plotMax" value="'+esc(s.plotMax??'')+'"></label>' +
        '</div>' +
        '<div class="field-row" style="gap:16px;flex-wrap:wrap">' +
          '<label class="check"><input type="checkbox" name="onlyPriceDown" '+(s.onlyPriceDown?'checked':'')+'> <span>Только с падением цены</span></label>' +
          '<label class="check"><input type="checkbox" name="onlyOwner" '+(s.onlyOwner?'checked':'')+'> <span>Только собственники</span></label>' +
        '</div>' +
      '</div>' +

      '<div class="field-group"><div class="group-label">Сканирование</div>' +
        '<div class="field-row"><label>Интервал, минут<input class="select" type="number" min="10" name="scanIntervalMin" value="'+esc(String(s.scanIntervalMin??60))+'"></label></div>' +
        '<div class="field-row" style="gap:16px;flex-wrap:wrap">' +
          '<label class="check"><input type="checkbox" name="scanRealt" '+(s.scanRealt!==false?'checked':'')+'> <span>Realt.by</span></label>' +
          '<label class="check"><input type="checkbox" name="scanIrr" '+(s.scanIrr!==false?'checked':'')+'> <span>IRR.BY</span></label>' +
          '<label class="check"><input type="checkbox" name="scanDomovita" '+(s.scanDomovita!==false?'checked':'')+'> <span>Domovita.by</span></label>' +
          '<label class="check"><input type="checkbox" name="scanGohome" '+(s.scanGohome!==false?'checked':'')+'> <span>GoHome.by</span></label>' +
          '<label class="check"><input type="checkbox" name="scanRealty" '+(s.scanRealty!==false?'checked':'')+'> <span>Realty.by</span></label>' +
        '</div>' +
      '</div>' +

      '<div class="field-group"><div class="group-label">Telegram</div>' +
        '<div class="field-row"><label style="flex:1">Bot token<input class="select" type="text" name="telegramToken" value="'+esc(s.telegramToken||'')+'" placeholder="123456:ABC..."></label></div>' +
        '<div class="field-row"><label style="flex:1">Chat ID<input class="select" type="text" name="telegramChatId" value="'+esc(s.telegramChatId||'')+'" placeholder="123456789"></label></div>' +
        '<div class="field-row" style="gap:16px;flex-wrap:wrap">' +
          '<label class="check"><input type="checkbox" name="notify_new" '+(s.notify?.new?'checked':'')+'> <span>Новые</span></label>' +
          '<label class="check"><input type="checkbox" name="notify_priceDown" '+(s.notify?.priceDown?'checked':'')+'> <span>Цена вниз</span></label>' +
          '<label class="check"><input type="checkbox" name="notify_priceUp" '+(s.notify?.priceUp?'checked':'')+'> <span>Цена вверх</span></label>' +
          '<label class="check"><input type="checkbox" name="notify_removed" '+(s.notify?.removed?'checked':'')+'> <span>Снято</span></label>' +
        '</div>' +
        '<div class="field-row" style="gap:10px;align-items:center"><button type="button" class="btn" id="btn-test-tg" data-action="test-telegram">Проверить Telegram</button><span id="tg-result" class="muted"></span></div>' +
      '</div>' +

      '<div class="field-group"><div class="group-label">Резервная копия</div>' +
        '<div class="field-row" style="gap:16px;flex-wrap:wrap">' +
          '<label class="check"><input type="checkbox" name="backupEnabled" '+(s.backupEnabled?'checked':'')+'> <span>Ежедневный бэкап</span></label>' +
          '<label class="check"><input type="checkbox" name="backupTelegram" '+(s.backupTelegram?'checked':'')+'> <span>Отправлять в Telegram</span></label>' +
        '</div>' +
        '<div class="field-row"><label style="flex:1">Яндекс Диск token<input class="select" type="text" name="backupYandexToken" value="'+esc(s.backupYandexToken||'')+'"></label></div>' +
        '<div class="field-row" style="gap:10px;align-items:center;flex-wrap:wrap">' +
          '<button type="button" class="btn" id="btn-backup-now" data-action="backup-now">Сделать бэкап сейчас</button>' +
          '<a class="btn" href="/api/backup/download">Скачать БД</a>' +
        '</div>' +
        '<div id="backup-now-result" class="muted" style="margin-top:8px">'+backupStatusHtml(backup)+'</div>' +
      '</div>' +

      '<div class="field-group"><div class="group-label">База данных</div>' +
        '<div id="db-purge-box">'+renderDbPurgeBox(state.dbStats)+'</div>' +
        '<div class="field-row" style="gap:10px;margin-top:10px;flex-wrap:wrap">' +
          '<button type="button" class="btn btn-small" data-action="select-other-regions">Выбрать другие области</button>' +
          '<button type="button" class="btn btn-small danger" id="btn-purge-regions" data-action="purge-regions" disabled>Удалить выбранные области</button>' +
        '</div>' +
      '</div>' +

      '<div style="display:flex;gap:10px;align-items:center;margin-top:16px;flex-wrap:wrap">' +
        '<button type="submit" class="btn primary" id="btn-save-settings">Сохранить настройки</button>' +
        '<span id="save-error" class="error-text"></span>' +
      '</div>' +
    '</form>' +
  '</div>';

  renderAreaPicker();
  $('#set-region')?.addEventListener('change', () => {
    // when region changes, reset areas selection visually by re-rendering picker with current selection cleared in form
    const reg = Number($('#set-region').value);
    const box = $('#areas-picker');
    const info = state.info || {};
    const areas = (info.regionAreas||{})[reg] || (info.regionAreas||{})[String(reg)] || [];
    if (!box) return;
    box.innerHTML = areas.map(a => '<label class="check"><input type="checkbox" name="areas" value="'+esc(String(a.id))+'"> <span>'+esc(a.name)+'</span></label>').join('') || '<div class="muted">Для этой области список городов/районов недоступен.</div>';
  });
  refreshDbStats();
}



async function openModal(adId){
  state.modal.adId = adId;
  const root = $('#modal-root');
  root.innerHTML = '<div class="modal-backdrop" data-action="close-modal"><div class="modal" role="dialog" aria-modal="true"><div class="muted" style="padding:20px">Загрузка…</div></div></div>';
  try {
    const data = await api('/api/listings/' + adId);
    state.modal.data = data;
    renderModal();
  } catch (e) {
    root.innerHTML = '<div class="modal-backdrop" data-action="close-modal"><div class="modal"><div class="error-box" style="margin:16px">'+esc(e.message)+'</div><div style="padding:0 16px 16px"><button class="btn" data-action="close-modal">Закрыть</button></div></div></div>';
  }
}



function renderModal(){
  const root = $('#modal-root');
  const data = state.modal.data;
  if (!data) { root.innerHTML=''; return; }
  const l = data.listing || {};
  const p = P();
  const title = esc(l.subject || p.itemTitle || 'Объявление');
  const place = esc([l.region, l.district, l.address].filter(Boolean).join(' · '));
  const priceUsd = l.price_usd ? fmtUsd(l.price_usd) : '—';
  const priceByn = l.price_byn ? fmtInt(l.price_byn) + ' BYN' : '';
  const per = (p.metricField === 'plot_sotki') ? (l.price_per_sotka_usd ? (fmtInt(l.price_per_sotka_usd)+' $/сотку') : '') : (l.price_per_m2_usd ? (fmtInt(l.price_per_m2_usd)+' $/м²') : '');
  const imgs = (data.photos && data.photos.length ? data.photos : (l.image_url ? [l.image_url] : [])).slice(0, 12);
  const imgHtml = imgs.length ? '<img src="'+esc(imgs[0])+'" alt="" style="width:100%;height:100%;object-fit:cover">' : '<div class="thumb-ph" style="font-size:48px">🏠</div>';
  const params = (data.params || []).map(pr => '<tr><td class="muted">'+esc(pr.label||pr.name||'')+'</td><td>'+esc(String(pr.value ?? pr.v ?? ''))+'</td></tr>').join('');
  const history = (data.history || []).slice(-30);
  const histHtml = history.length ? history.map(h => '<tr><td>'+esc(fmtDateTime(h.ts))+'</td><td>'+ (h.price_usd!=null?fmtUsd(h.price_usd):'—') +'</td><td>'+ (h.price_byn!=null?fmtInt(h.price_byn)+' BYN':'—') +'</td></tr>').join('') : '<tr><td colspan="3" class="muted">Нет данных</td></tr>';
  const events = (data.events || []).slice(0,30).map(renderEventRow).join('') || '<div class="muted" style="padding:8px 0">Событий нет.</div>';
  const links = (data.sources || l.linked_sources || []).map(s => {
    const label = sourceLabel(s.source);
    const status = s.is_active ? '<span class="pill ok">активно</span>' : '<span class="pill removed">неактивно</span>';
    const diff = s.price_differs ? '<span class="pill down">цена отличается</span>' : '';
    const url = s.url ? '<a href="'+esc(s.url)+'" target="_blank" rel="noopener">открыть</a>' : '';
    const unlink = (s.is_active && s.source !== 'kufar') ? '<button class="btn btn-small" data-action="unlink-duplicate" data-main-id="'+l.ad_id+'" data-source="'+esc(s.source)+'" data-source-id="'+esc(String(s.source_id))+'">Не дубль</button>' : '';
    return '<div style="display:flex;justify-content:space-between;gap:10px;padding:8px 0;border-bottom:1px solid var(--border)"><div><b>'+esc(label)+'</b> '+status+' '+diff+' <div class="muted" style="font-size:12px">'+esc(String(s.subject||''))+'</div></div><div style="display:flex;gap:8px;align-items:center">'+url+' '+unlink+'</div></div>';
  }).join('') || '<div class="muted">Дублей не найдено.</div>';

  root.innerHTML =
    '<div class="modal-backdrop" data-action="close-modal">' +
      '<div class="modal" role="dialog" aria-modal="true" onclick="event.stopPropagation()">' +
        '<div class="modal-head">' +
          '<div style="flex:1;min-width:0"><div class="modal-title">'+title+'</div><div class="modal-place muted">'+place+'</div></div>' +
          '<button class="modal-close" data-action="close-modal" aria-label="Закрыть">×</button>' +
        '</div>' +
        '<div style="display:grid;grid-template-columns:minmax(0,1.2fr) minmax(0,1fr);gap:16px;padding:16px">' +
          '<div>' +
            '<div class="modal-media" style="height:320px;border-radius:12px;overflow:hidden;background:var(--gray-bg);display:flex;align-items:center;justify-content:center">'+imgHtml+'</div>' +
            '<div style="margin-top:12px;display:flex;gap:8px;flex-wrap:wrap">' +
              '<a class="btn primary" href="'+esc(l.url||'#')+'" target="_blank" rel="noopener">Открыть объявление</a>' +
              '<button class="btn" id="modal-fav-btn" data-action="fav" data-id="'+l.ad_id+'">'+(l.is_favorite?'★ В избранном':'☆ В избранное')+'</button>' +
            '</div>' +
            '<div style="margin-top:16px" class="card"><div class="section-title" style="margin-bottom:8px">История цены</div><div class="table-wrap"><table class="table compact"><thead><tr><th>Дата</th><th>USD</th><th>BYN</th></tr></thead><tbody>'+histHtml+'</tbody></table></div></div>' +
            '<div style="margin-top:16px" class="card"><div class="section-title" style="margin-bottom:8px">События</div>'+events+'</div>' +
          '</div>' +
          '<div>' +
            '<div class="card">' +
              '<div style="font-size:28px;font-weight:800">'+priceUsd+'</div>' +
              '<div class="muted">'+priceByn+' '+(per?(' · '+esc(per)):'')+'</div>' +
              '<div class="muted" style="margin-top:8px;font-size:13px">Опубликовано: '+esc(fmtDateTime(l.list_time||l.first_seen))+' · Дней в продаже: '+esc(String(l.days_on_market ?? '—'))+'</div>' +
              (l.prev_removed_at ? '<div class="muted" style="margin-top:8px;font-size:13px">Ранее снималось: '+esc(fmtDateTime(l.prev_removed_at))+' ('+esc(String(l.prev_removed_price_usd!=null?fmtUsd(l.prev_removed_price_usd):''))+' )</div>' : '') +
            '</div>' +
            '<div class="card" style="margin-top:12px"><div class="section-title" style="margin-bottom:8px">Параметры</div><table class="table compact"><tbody>'+ (params || '<tr><td class="muted" colspan="2">Нет данных</td></tr>') +'</tbody></table></div>' +
            '<div class="card" style="margin-top:12px"><div class="section-title" style="margin-bottom:8px">Дубли на других площадках</div>'+links+'</div>' +
            '<div class="card" style="margin-top:12px"><div class="section-title" style="margin-bottom:8px">Заметка</div>' +
              '<textarea id="user-note" class="select" style="width:100%;min-height:80px" placeholder="Заметка по объявлению…">'+esc(l.user_note||'')+'</textarea>' +
              '<div class="field-row" style="margin-top:8px"><label style="flex:1">Статус<select id="user-status" class="select">' +
                ['','interesting','call','seen','reject'].map(v=>{ const labels={ '':'—','interesting':'Интересно','call':'Позвонить','seen':'Смотрел','reject':'Не подходит'}; return '<option value="'+v+'" '+((l.user_status||'')===v?'selected':'')+'>'+labels[v]+'</option>'; }).join('') +
              '</select></label></div>' +
              '<div style="margin-top:8px"><button class="btn btn-small" data-action="save-user-note" data-id="'+l.ad_id+'">Сохранить заметку</button></div>' +
            '</div>' +
          '</div>' +
        '</div>' +
      '</div>' +
    '</div>';
}



function paintDashboard(){
  const d = state.dash.data;
  const err = state.dash.error;
  const app = $('#app');
  if (!app) return;
  if (err && !d) { app.innerHTML = '<div class="error-box">'+esc(err)+'</div>'; return; }
  if (!d) { app.innerHTML = '<div class="loading-block">Считаю статистику рынка…</div>'; return; }
  const sum = d.summary || {};
  const o = sum.overall || {};
  const p = P();
  const scopes = sum.scopes || [];
  const types = [{code:'',name:'Все типы'}].concat(sum.types || []);
  const scopeOpts = scopes.map(sc=>'<option value="'+esc(sc.key)+'" '+(sc.key===state.dash.scope?'selected':'')+'>'+esc(sc.label)+'</option>').join('');
  const typeOpts = types.map(t=>'<option value="'+esc(String(t.code))+'" '+(String(t.code)===String(state.dash.type)?'selected':'')+'>'+esc(t.name)+'</option>').join('');
  const src = sum.sources || {};
  const events = (d.events && d.events.items) ? d.events.items : (Array.isArray(d.events) ? d.events : []);
  const eventsHtml = events.length ? events.slice(0,10).map(renderEventRow).join('') : '<div class="muted" style="padding:8px 0">Пока событий нет.</div>';

  app.innerHTML =
    '<div class="dashboard">' +
      '<div class="stats-grid">' +
        statCard('Активных в базе', fmtInt(o.count||0), (sum.new24h?('+'+fmtInt(sum.new24h)+' за 24ч'):'за 24ч без новых')) +
        statCard('Медиана цены', o.median_usd?fmtUsd(o.median_usd):'—', (o.p25_usd&&o.p75_usd)?(fmtUsd(o.p25_usd)+' … '+fmtUsd(o.p75_usd)+' (25–75%)'):'' ) +
        statCard('Средняя цена', o.avg_usd?fmtUsd(o.avg_usd):'—', o.median_byn?('медиана '+fmtInt(o.median_byn)+' BYN'):'') +
        statCard('Медиана '+esc((p.perUnitTitle||'за м²').toLowerCase()), o.median_usd_m2?(fmtNum(o.median_usd_m2,1)+' $'):'—', src.total?('Kufar '+fmtInt(src.kufar||0)+' · Realt '+fmtInt(src.realt||0)):'') +
      '</div>' +
      '<div class="card" style="margin-top:16px">' +
        '<div class="card-head"><div><div class="section-title">Динамика рынка</div><p class="muted">Медиана цены по выбранной области/городу</p></div>' +
        '<div class="toolbar" style="margin:0"><select class="select" id="dash-scope">'+scopeOpts+'</select><select class="select" id="dash-type">'+typeOpts+'</select></div></div>' +
        '<div class="chart-wrap"><svg id="dash-chart" class="chart" viewBox="0 0 900 320" preserveAspectRatio="none"></svg></div>' +
        '<div class="chart-empty muted" id="dash-chart-empty" style="display:none;padding:12px 0">Пока недостаточно данных для графика.</div>' +
      '</div>' +
      '<div class="card" style="margin-top:16px">' +
        '<div class="card-head"><div><div class="section-title">Свежие события</div><p class="muted">Последние изменения по объявлениям</p></div>' +
        '<button class="btn btn-small" data-action="goto-events">Все события</button></div>' +
        '<div id="dash-events" class="events-list">'+eventsHtml+'</div>' +
      '</div>' +
    '</div>';

  $('#dash-scope')?.addEventListener('change', (e)=>{ state.dash.scope = e.target.value; renderDashboard(); });
  $('#dash-type')?.addEventListener('change', (e)=>{ state.dash.type = e.target.value; renderDashboard(); });
  drawDashChartFromData(d.series);
}

function statCard(label, value, sub){
  return '<div class="stat-card"><div class="stat-label">'+esc(label)+'</div><div class="stat-value">'+esc(String(value))+'</div>'+(sub?'<div class="stat-sub">'+esc(String(sub))+'</div>':'')+'</div>';
}

function drawDashChartFromData(series){
  const svg = $('#dash-chart');
  const empty = $('#dash-chart-empty');
  if (!svg) return;
  const pts = ((series && series.points) || []).filter(p => p.median_usd != null);
  if (pts.length < 2) { svg.innerHTML=''; if(empty) empty.style.display='block'; return; }
  if (empty) empty.style.display='none';
  const w=900,h=320,pad={l:65,r:20,t:20,b:32};
  const ys = pts.map(p=>Number(p.median_usd));
  const minY=Math.min(...ys), maxY=Math.max(...ys);
  const spanY=Math.max(1, maxY-minY);
  const x = (i)=> pad.l + (i*(w-pad.l-pad.r)/Math.max(1,pts.length-1));
  const y = (v)=> pad.t + (h-pad.t-pad.b) * (1 - ((v-minY)/spanY));
  let path=''; pts.forEach((p,i)=> { path += (i?'L':'M') + x(i).toFixed(1)+','+y(p.median_usd).toFixed(1); });
  let grid=''; for(let g=0;g<=4;g++){ const gy=pad.t + (h-pad.t-pad.b)*g/4; const val=maxY - (spanY*g/4); grid += '<line class="grid-line" x1="'+pad.l+'" y1="'+gy.toFixed(1)+'" x2="'+(w-pad.r)+'" y2="'+gy.toFixed(1)+'" /><text class="axis-label" x="'+(pad.l-8)+'" y="'+(gy+4).toFixed(1)+'" text-anchor="end">'+esc(fmtInt(val))+'</text>'; }
  let labels=''; const step=Math.max(1, Math.floor(pts.length/6));
  for(let i=0;i<pts.length;i+=step){ labels += '<text class="axis-label" x="'+x(i).toFixed(1)+'" y="'+(h-6)+'" text-anchor="middle">'+esc(String(pts[i].day||'').slice(5))+'</text>'; }
  const dots = pts.map((p,i)=>'<circle cx="'+x(i).toFixed(1)+'" cy="'+y(p.median_usd).toFixed(1)+'" r="3"><title>'+esc(p.day)+': '+esc(fmtUsd(p.median_usd))+'</title></circle>').join('');
  svg.innerHTML = grid + '<path d="'+path+'" fill="none" stroke="currentColor" stroke-width="2.2" class="chart-line"/>' + dots + labels;
}


function renderEventRow(e){
  const raw = (typeof EVENT_LABELS!=='undefined' && EVENT_LABELS[e.type]) || e.type;
  const t = (raw && typeof raw === 'object') ? (raw.text || raw.label || e.type) : raw;
  const pillCls = (raw && typeof raw === 'object' && raw.cls) ? raw.cls : (e.type==='price_down'?'down':e.type==='price_up'?'up':(e.type==='reappeared'?'new':'removed'));
  const date = fmtDateTime(e.ts);
  const title = esc(e.subject || ('Объявление #' + e.ad_id));
  const meta = [e.district || e.region || '', e.house_type || ''].filter(Boolean).join(' · ');
  const price = (e.new_price_usd!=null||e.old_price_usd!=null||e.new_price_native!=null||e.old_price_native!=null) ? fmtPriceChange(e) : '';
  const src = sourceLabel(e.source || e.listing_source || 'kufar');
  const img = e.image_url ? '<img src="'+esc(e.image_url)+'" alt="" loading="lazy" style="width:72px;height:54px;object-fit:cover;border-radius:8px;background:var(--gray-bg)">' : '<div style="width:72px;height:54px;border-radius:8px;background:var(--gray-bg);display:flex;align-items:center;justify-content:center;color:var(--muted);font-size:12px">нет фото</div>';
  const link = e.url ? '<a href="'+esc(e.url)+'" target="_blank" rel="noopener" class="muted" style="font-size:12px" onclick="event.stopPropagation()">Открыть</a>' : '';
  return '<div class="event-row" data-open-ad="'+e.ad_id+'" style="display:flex;justify-content:space-between;gap:12px;padding:10px 0;border-bottom:1px solid var(--border);cursor:pointer">'
    + '<div class="event-left" style="display:flex;gap:10px;align-items:flex-start">'
      + img
      + '<div class="event-main"><div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><span class="pill '+esc(pillCls)+'">'+esc(String(t))+'</span>'+link+'</div><div class="event-title" style="margin-top:4px">'+title+'</div><div class="event-meta muted" style="font-size:12px;margin-top:3px">'+esc(meta)+(meta?' · ':'')+esc(src)+'</div></div>'
    + '</div>'
    + '<div class="event-right" style="text-align:right;min-width:140px">'
      + '<div class="event-price">'+price+'</div>'
      + '<div class="event-time muted" style="font-size:12px;margin-top:3px">'+esc(date)+'</div>'
    + '</div>'
  + '</div>';
}

function fmtPriceChange(e){
  const cur = String(e.currency || '').toUpperCase();
  const sym = cur==='USD'?'$':(cur==='EUR'?'€':((cur==='BYN'||cur==='BYR')?'Br':''));
  const oldV = (e.old_price_native != null ? e.old_price_native : e.old_price_usd);
  const newV = (e.new_price_native != null ? e.new_price_native : e.new_price_usd);
  if (oldV==null && newV==null) return '';
  const fmt = (v)=> v==null?'—':(fmtNum(v,0) + (sym?NBSP+sym:''));
  const pct = (oldV>0 && newV!=null) ? Math.round(((newV-oldV)/oldV)*1000)/10 : null;
  const cls = (newV!=null && oldV!=null && newV<oldV) ? 'down' : ((newV!=null && oldV!=null && newV>oldV) ? 'up' : '');
  const pctHtml = pct!=null ? ' <span class="delta '+cls+'">('+(pct>0?'+':'')+fmtNum(pct,1)+'%)</span>' : '';
  return '<span class="price-change '+cls+'">'+fmt(oldV)+' → '+fmt(newV)+pctHtml+'</span>';
}


init();
