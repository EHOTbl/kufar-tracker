import { getMeta, setMeta } from './db.js';
import { PROFILE } from './config.js';

export function escHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const fmtInt = (n) => (n === null || n === undefined ? '—' : Math.round(n).toLocaleString('ru-RU'));

// Названия внешних площадок для сообщений Telegram (Kufar — основная, без приставки)
const SOURCE_NAMES = { realt: 'Realt.by', irr: 'IRR.BY', domovita: 'Domovita.by', gohome: 'GoHome.by', realty: 'Realty.by' };

export async function sendTelegram(token, chatId, text) {
  const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: chatId,
      text,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
    }),
    signal: AbortSignal.timeout(15000),
  });
  const json = await res.json().catch(() => null);
  if (!res.ok || !json || !json.ok) {
    throw new Error(json?.description || `Telegram API HTTP ${res.status}`);
  }
  return true;
}

export async function notifyTelegram(settings, text) {
  const token = settings.telegramToken;
  const chatId = settings.telegramChatId;
  if (!token || !chatId) return { sent: false, reason: 'not_configured' };
  try {
    await sendTelegram(token, chatId, text);
    setMeta('telegram_last', JSON.stringify({ ok: true, ts: new Date().toISOString(), error: null }));
    return { sent: true };
  } catch (err) {
    setMeta('telegram_last', JSON.stringify({ ok: false, ts: new Date().toISOString(), error: err.message }));
    return { sent: false, error: err.message };
  }
}

function listingLine(e) {
  const bits = [];
  if (e.house_type) bits.push(escHtml(e.house_type));
  if (PROFILE.hasHouseTypes && e.size_m2) bits.push(`${fmtInt(e.size_m2)} м²`);
  if (e.plot_sotki) bits.push(`${fmtInt(e.plot_sotki)} ${PROFILE.hasHouseTypes ? 'сот.' : 'соток'}`);
  if (e.district) bits.push(escHtml(e.district));
  else if (e.region) bits.push(escHtml(e.region));
  return bits.join(' · ');
}

const unitOf = (currency) => {
  const c = String(currency || '').toUpperCase();
  if (c === 'BYR' || c === 'BYN') return 'Br';
  if (c === 'EUR') return '€';
  return '$';
};

/** Нативная цена события (валюта продавца) с откатом на старые поля USD/BYN */
function nativePrice(e, which) {
  const cur = String(e.currency || '').toUpperCase();
  const nat = which === 'old' ? e.old_price_native : e.new_price_native;
  const usd = which === 'old' ? e.old_price_usd : e.new_price_usd;
  const byn = which === 'old' ? e.old_price_byn : e.new_price_byn;
  if (cur === 'EUR' && nat != null) return { v: nat, unit: '€' };
  if (cur === 'EUR') return { v: usd, unit: '$' };
  if ((cur === 'BYR' || cur === 'BYN') && nat != null) return { v: nat, unit: 'Br' };
  if (cur === 'USD' && nat != null) return { v: nat, unit: '$' };
  if (nat != null) return { v: nat, unit: unitOf(cur) };
  const bynNative = cur === 'BYR' || cur === 'BYN';
  return bynNative ? { v: byn, unit: 'Br' } : { v: usd, unit: '$' };
}

function priceDelta(e) {
  // Показываем изменение в валюте объявления (нативная цена продавца: USD / BYN / EUR),
  // пересчёт в другую валюту зависит от курса.
  const oldP = nativePrice(e, 'old');
  const newP = nativePrice(e, 'new');
  const oldV = oldP.v;
  const newV = newP.v;
  const unit = newP.unit;
  const parts = [`${fmtInt(oldV)} ${unit} → <b>${fmtInt(newV)} ${unit}</b>`];
  if (oldV > 0 && newV !== null && oldV !== newV) {
    const pct = ((newV - oldV) / oldV) * 100;
    const sign = pct > 0 ? '+' : '−';
    parts.push(`(${sign}${Math.abs(pct).toFixed(1)}%)`);
  }
  return parts.join(' ');
}

/** Строка «цена» для событий new/reappeared/removed (в валюте продавца, если она известна) */
function eventPriceLine(e, which) {
  const cur = String(e.currency || '').toUpperCase();
  const p = nativePrice(e, which);
  if (cur && p.v != null) return `<b>${fmtInt(p.v)} ${p.unit}</b>`;
  if (which === 'new') return `<b>${fmtInt(e.new_price_usd)} $</b> · ${fmtInt(e.new_price_byn)} Br`;
  return `${fmtInt(e.old_price_usd)} $`;
}

/** Собирает одно сообщение для Telegram из списка событий скана */
export function formatEventsMessage(events, when = new Date()) {
  if (!events.length) return '';
  const shown = events.slice(0, 25);
  const lines = [];
  lines.push(`${PROFILE.logo} <b>${PROFILE.tgTitle}</b> · ${when.toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}`);
  lines.push(`Событий: ${events.length}`);
  lines.push('');

  for (const e of shown) {
    const src = e.source || 'kufar';
    const srcName = SOURCE_NAMES[src] || '';
    const isKufar = src === 'kufar';
    const on = srcName ? ` на ${srcName}` : '';
    const title = e.subject ? `${escHtml(e.subject)}` : `Объявление ${e.ad_id}`;
    const meta = listingLine(e);
    const link = e.url || (isKufar ? `https://re.kufar.by/vi/${e.ad_id}` : '');
    if (e.type === 'price_down') {
      lines.push(`🟢 <b>${srcName ? `На ${srcName} цена снижена` : 'Цена снижена'}</b> · ${title}`);
      if (meta) lines.push(meta);
      lines.push(priceDelta(e));
    } else if (e.type === 'price_up') {
      lines.push(`🔴 <b>${srcName ? `На ${srcName} цена повышена` : 'Цена повышена'}</b> · ${title}`);
      if (meta) lines.push(meta);
      lines.push(priceDelta(e));
    } else if (e.type === 'new') {
      lines.push(`🆕 <b>Новое объявление${on}</b> · ${title}`);
      if (meta) lines.push(meta);
      lines.push(eventPriceLine(e, 'new'));
    } else if (e.type === 'removed') {
      lines.push(`⚪️ <b>Снято / продано${on}</b> · ${title}`);
      if (meta) lines.push(meta);
      lines.push(`Последняя цена: ${eventPriceLine(e, 'old')}`);
    } else if (e.type === 'reappeared') {
      lines.push(`🔁 <b>Снова в продаже${on}</b> · ${title}`);
      if (meta) lines.push(meta);
      const oldP = eventPriceLine(e, 'old');
      const newP = eventPriceLine(e, 'new');
      if (oldP && newP && oldP !== newP) {
        lines.push(`Было: ${oldP} → стало: ${newP}`);
      } else if (newP) {
        lines.push(`Цена: ${newP}${oldP ? ' (прежняя)' : ''}`);
      }
    } else {
      lines.push(`${title} — ${escHtml(e.message)}`);
    }
    if (link) lines.push(link);
    lines.push('');
  }

  if (events.length > shown.length) lines.push(`… и ещё ${events.length - shown.length} событий — смотрите в приложении`);
  return lines.join('\n').trim();
}

export function getTelegramStatus() {
  try {
    const raw = getMeta('telegram_last');
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}
