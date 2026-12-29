// Архив базы данных в облако: Яндекс Диск и/или Telegram.
// Снимок базы делается через VACUUM INTO (цельная копия без WAL), затем загружается
// в папку kufar-tracker на Диске и/или отправляется файлом в Telegram-чат бота.
// На Диске хранятся последние KEEP архивов профиля.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DB_PATH, PROFILE } from './config.js';
import { getDb, getSettings, getMeta, setMeta } from './db.js';

const DISK_API = 'https://cloud-api.yandex.net/v1/disk';
const CLOUD_FOLDER = 'disk:/kufar-tracker';
const KEEP = 14; // сколько последних дневных архивов оставлять на Диске
const META_KEY = 'backup_last';

let backupRunning = false;

export const isBackupRunning = () => backupRunning;

/** Дата в локальном времени: YYYY-MM-DD */
function localDate(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** Последний результат архивации (или null) */
export function getBackupStatus() {
  try {
    const raw = getMeta(META_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

/** Запрос к API Яндекс Диска; возвращает JSON (или null для ответов без тела) */
async function diskRequest(url, token, opts = {}) {
  const res = await fetch(url, {
    ...opts,
    headers: { ...(opts.headers || {}), Authorization: `OAuth ${token}` },
    signal: AbortSignal.timeout(opts.timeoutMs || 30000),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* не JSON */
  }
  if (!res.ok) {
    const msg = json?.description || json?.message || json?.error || `HTTP ${res.status}`;
    const err = new Error(
      res.status === 401
        ? 'Яндекс Диск отклонил токен (проверьте OAuth-токен и права доступа к Диску)'
        : res.status === 403
          ? 'Нет прав на запись в Яндекс Диск. В приложении на oauth.yandex.ru должны быть доступы cloud_api:disk.read, cloud_api:disk.write и cloud_api:disk.info. После изменения прав получите новый токен.'
          : res.status === 507
            ? 'На Яндекс Диске недостаточно места'
            : `Яндекс Диск: ${msg}`,
    );
    err.status = res.status;
    throw err;
  }
  return json;
}

/** Создать папку на Диске, если её ещё нет */
async function ensureFolder(token) {
  const url = `${DISK_API}/resources?${new URLSearchParams({ path: CLOUD_FOLDER })}`;
  const res = await fetch(url, {
    method: 'PUT',
    headers: { Authorization: `OAuth ${token}` },
    signal: AbortSignal.timeout(30000),
  });
  if (res.ok || res.status === 409) return; // 409 — папка уже есть
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* ignore */
  }
  throw new Error(
    res.status === 401
      ? 'Яндекс Диск отклонил токен (проверьте OAuth-токен и права доступа к Диску)'
      : res.status === 403
        ? 'Нет прав на запись в Яндекс Диск. В приложении на oauth.yandex.ru должны быть доступы cloud_api:disk.read, cloud_api:disk.write и cloud_api:disk.info. После изменения прав получите новый токен.'
        : `Яндекс Диск: ${json?.description || json?.message || `HTTP ${res.status}`}`,
  );
}

/** Загрузить локальный файл на Диск (по ссылке из API) */
async function uploadFile(token, remotePath, localFile) {
  const linkUrl = `${DISK_API}/resources/upload?${new URLSearchParams({ path: remotePath, overwrite: 'true' })}`;
  const link = await diskRequest(linkUrl, token);
  if (!link?.href) throw new Error('Яндекс Диск не выдал ссылку для загрузки');
  const res = await fetch(link.href, {
    method: link.method || 'PUT',
    body: fs.readFileSync(localFile),
    signal: AbortSignal.timeout(180000),
  });
  if (!res.ok && res.status !== 201 && res.status !== 202) {
    throw new Error(`Яндекс Диск: загрузка не удалась (HTTP ${res.status})`);
  }
}

/** Список файлов в папке архива */
async function listFolder(token) {
  const url = `${DISK_API}/resources?${new URLSearchParams({
    path: CLOUD_FOLDER,
    limit: '200',
    sort: '-created',
    fields: '_embedded.items.name,_embedded.items.type',
  })}`;
  try {
    const json = await diskRequest(url, token);
    return json?._embedded?.items || [];
  } catch (err) {
    if (err.status === 404) return []; // папки ещё нет
    throw err;
  }
}

/** Удалить файл с Диска без корзины */
async function deleteFile(token, remotePath) {
  const url = `${DISK_API}/resources?${new URLSearchParams({ path: remotePath, permanently: 'true' })}`;
  await diskRequest(url, token, { method: 'DELETE' });
}

/** Удалить старые архивы этого профиля, оставив последние KEEP штук */
async function pruneOldArchives(token) {
  const prefix = `kufar-${PROFILE.key}-`;
  const items = await listFolder(token);
  const mine = items
    .filter((it) => it.type === 'file' && it.name.startsWith(prefix) && it.name.endsWith('.db'))
    .map((it) => it.name)
    .sort((a, b) => (a < b ? 1 : a > b ? -1 : 0)); // новые имена (с датой) — первыми
  const old = mine.slice(KEEP);
  for (const name of old) await deleteFile(token, `${CLOUD_FOLDER}/${name}`);
  return old.length;
}

/** Отправить файл-архив в Telegram-чат бота (multipart sendDocument) */
async function sendTelegramDocument(token, chatId, filePath, fileName, caption) {
  const form = new FormData();
  form.append('chat_id', chatId);
  if (caption) form.append('caption', caption);
  form.append('document', new Blob([fs.readFileSync(filePath)], { type: 'application/octet-stream' }), fileName);
  const res = await fetch(`https://api.telegram.org/bot${token}/sendDocument`, {
    method: 'POST',
    body: form,
    signal: AbortSignal.timeout(180000),
  });
  const json = await res.json().catch(() => null);
  if (!res.ok || !json || !json.ok) {
    throw new Error(json?.description || `Telegram API HTTP ${res.status}`);
  }
}

/**
 * Сделать архив базы и отправить его в облако (Яндекс Диск и/или Telegram).
 * Возвращает { ok, ts, file, size, deleted, path, error } и запоминает результат в meta.
 */
export async function runBackup({ manual = false, token: tokenOverride = '', telegram: telegramOverride } = {}) {
  const ts = new Date().toISOString();
  const fail = (error) => {
    const result = { ok: false, ts, error };
    setMeta(META_KEY, JSON.stringify({ ...result, manual }));
    return result;
  };
  if (backupRunning) return { ok: false, ts, error: 'Архив уже сохраняется — подождите' };

  const s = getSettings();
  const token = String(tokenOverride || s.backupYandexToken || '').trim();
  const toTelegram = telegramOverride === undefined ? !!s.backupTelegram : !!telegramOverride;
  const tgReady = toTelegram && !!s.telegramToken && !!s.telegramChatId;
  if (!token && !tgReady) {
    return fail(
      toTelegram
        ? 'Telegram не настроен: укажите токен бота и ID чата в блоке «Уведомления в Telegram»'
        : 'Укажите OAuth-токен Яндекс Диска или отметьте отправку архива в Telegram',
    );
  }

  backupRunning = true;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kufar-backup-'));
  const snapshot = path.join(tmpDir, 'kufar.db');
  try {
    // Цельная копия базы без журнала WAL
    const db = getDb();
    db.exec(`VACUUM INTO '${snapshot.replace(/'/g, "''")}'`);
    const size = fs.statSync(snapshot).size;
    const fileName = `kufar-${PROFILE.key}-${localDate()}.db`;

    const parts = [];
    const errors = [];
    if (token) {
      try {
        await ensureFolder(token);
        await uploadFile(token, `${CLOUD_FOLDER}/${fileName}`, snapshot);
        parts.push(`Яндекс Диск / kufar-tracker / ${fileName}`);
      } catch (err) {
        console.error('[backup] Яндекс Диск:', err?.message || err);
        errors.push(err?.message || 'Не удалось загрузить архив на Яндекс Диск');
      }
    }
    // Чистка старых копий на Диске не должна отменять уже сделанный архив
    let deleted = 0;
    if (token && parts.length) {
      try {
        deleted = await pruneOldArchives(token);
      } catch (err) {
        console.error('[backup] не удалось удалить старые архивы:', err?.message || err);
      }
    }
    if (tgReady) {
      try {
        await sendTelegramDocument(
          s.telegramToken,
          s.telegramChatId,
          snapshot,
          fileName,
          `Архив базы ${PROFILE.tgTitle} за ${localDate()}`,
        );
        parts.push(`Telegram / ${fileName}`);
      } catch (err) {
        console.error('[backup] Telegram:', err?.message || err);
        errors.push(`Telegram: ${err?.message || 'не удалось отправить архив'}`);
      }
    }

    if (!parts.length) return fail(errors.join('; ') || 'Не удалось сохранить архив');
    const result = { ok: true, ts, file: fileName, path: parts.join(' и '), size, deleted };
    if (errors.length) result.warning = errors.join('; ');
    setMeta(META_KEY, JSON.stringify({ ...result, manual }));
    return result;
  } catch (err) {
    console.error('[backup]', err?.message || err);
    return fail(err?.message || 'Не удалось сохранить архив');
  } finally {
    backupRunning = false;
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      /* temp cleanup */
    }
  }
}

/**
 * Ежедневный архив по расписанию: один раз в сутки, если включено и задан
 * токен Диска или Telegram. Повторная попытка в тот же день не делается (в том числе после ошибки).
 */
export async function maybeRunDailyBackup() {
  if (backupRunning) return null;
  const s = getSettings();
  const canDisk = !!s.backupYandexToken;
  const canTg = !!s.backupTelegram && !!s.telegramToken && !!s.telegramChatId;
  if (!s.backupEnabled || (!canDisk && !canTg)) return null;
  const last = getBackupStatus();
  if (last?.ts && localDate(new Date(last.ts)) === localDate()) return null;
  return runBackup({ manual: false });
}
