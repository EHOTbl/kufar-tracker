import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { DATA_DIR, DB_PATH, DEFAULT_SETTINGS, DEFAULT_REGION_CODE, DEFAULT_AREA_IDS, normalizeSettings } from './config.js';
import { findAreaIdByName } from './locations.js';

let _db = null;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS listings (
  ad_id INTEGER PRIMARY KEY,
  source TEXT NOT NULL DEFAULT 'kufar',
  source_id INTEGER,
  subject TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT '',
  house_type TEXT NOT NULL DEFAULT '',
  house_type_code TEXT NOT NULL DEFAULT '',
  price_byn INTEGER,
  price_usd INTEGER,
  price_native REAL,
  currency TEXT NOT NULL DEFAULT '',
  initial_price_byn INTEGER,
  initial_price_usd INTEGER,
  initial_price_native REAL,
  region TEXT NOT NULL DEFAULT '',
  region_code INTEGER,
  area_code INTEGER,
  district TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  rooms TEXT NOT NULL DEFAULT '',
  size_m2 REAL,
  plot_sotki REAL,
  year_built INTEGER,
  walls TEXT NOT NULL DEFAULT '',
  lat REAL,
  lon REAL,
  image_url TEXT,
  body_short TEXT NOT NULL DEFAULT '',
  seller TEXT NOT NULL DEFAULT '',
  company_ad INTEGER NOT NULL DEFAULT 0,
  list_time TEXT,
  first_seen TEXT NOT NULL,
  last_seen TEXT NOT NULL,
  removed_at TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  last_change_at TEXT,
  changes_count INTEGER NOT NULL DEFAULT 0,
  params_json TEXT NOT NULL DEFAULT '[]'
);
CREATE INDEX IF NOT EXISTS idx_listings_status ON listings(status);
CREATE INDEX IF NOT EXISTS idx_listings_region ON listings(region_code);
CREATE INDEX IF NOT EXISTS idx_listings_type ON listings(house_type_code);

CREATE TABLE IF NOT EXISTS price_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ad_id INTEGER NOT NULL,
  ts TEXT NOT NULL,
  price_byn INTEGER,
  price_usd INTEGER,
  source TEXT NOT NULL DEFAULT 'kufar',
  source_id INTEGER
);
CREATE INDEX IF NOT EXISTS idx_price_history_ad ON price_history(ad_id, ts);

CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL,
  type TEXT NOT NULL,
  ad_id INTEGER NOT NULL,
  old_price_usd INTEGER,
  new_price_usd INTEGER,
  old_price_byn INTEGER,
  new_price_byn INTEGER,
  message TEXT NOT NULL DEFAULT '',
  notified INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'kufar',
  source_id INTEGER,
  currency TEXT NOT NULL DEFAULT '',
  old_price_native REAL,
  new_price_native REAL
);
CREATE INDEX IF NOT EXISTS idx_events_ts ON events(ts);
CREATE INDEX IF NOT EXISTS idx_events_ad ON events(ad_id);

-- Привязанные объявления с других площадок (дубли). Основная карточка всегда в listings,
-- а её копия на второй площадке (например Realt.by) живёт здесь и не считается отдельным объектом.
CREATE TABLE IF NOT EXISTS listing_sources (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  listing_id INTEGER NOT NULL,
  source TEXT NOT NULL,
  source_id INTEGER NOT NULL,
  url TEXT NOT NULL DEFAULT '',
  subject TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT '',
  house_type TEXT NOT NULL DEFAULT '',
  house_type_code TEXT NOT NULL DEFAULT '',
  price_native REAL,
  currency TEXT NOT NULL DEFAULT '',
  initial_price_native REAL,
  price_byn REAL,
  price_usd REAL,
  initial_price_byn REAL,
  initial_price_usd REAL,
  region TEXT NOT NULL DEFAULT '',
  region_code INTEGER,
  area_code INTEGER,
  district TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  size_m2 REAL,
  plot_sotki REAL,
  year_built INTEGER,
  lat REAL,
  lon REAL,
  image_url TEXT,
  body_short TEXT NOT NULL DEFAULT '',
  seller TEXT NOT NULL DEFAULT '',
  company_ad INTEGER NOT NULL DEFAULT 0,
  list_time TEXT,
  first_seen TEXT NOT NULL,
  last_seen TEXT NOT NULL,
  removed_at TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  last_change_at TEXT,
  changes_count INTEGER NOT NULL DEFAULT 0,
  params_json TEXT NOT NULL DEFAULT '[]',
  match_score REAL,
  match_dist REAL,
  match_meta TEXT NOT NULL DEFAULT '',
  UNIQUE(source, source_id)
);
CREATE INDEX IF NOT EXISTS idx_listing_sources_listing ON listing_sources(listing_id);

CREATE TABLE IF NOT EXISTS market_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL,
  scope TEXT NOT NULL,
  house_type TEXT NOT NULL DEFAULT '',
  active_count INTEGER NOT NULL DEFAULT 0,
  median_usd REAL,
  avg_usd REAL,
  p25_usd REAL,
  p75_usd REAL,
  median_usd_m2 REAL,
  avg_usd_m2 REAL,
  median_byn REAL
);
CREATE INDEX IF NOT EXISTS idx_snapshots_lookup ON market_snapshots(scope, house_type, ts);

CREATE TABLE IF NOT EXISTS scan_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  ok INTEGER NOT NULL DEFAULT 0,
  pages INTEGER NOT NULL DEFAULT 0,
  fetched INTEGER NOT NULL DEFAULT 0,
  total_reported INTEGER,
  new_count INTEGER NOT NULL DEFAULT 0,
  changed_count INTEGER NOT NULL DEFAULT 0,
  removed_count INTEGER NOT NULL DEFAULT 0,
  trigger TEXT NOT NULL DEFAULT 'auto',
  error TEXT,
  duration_ms INTEGER
);

CREATE TABLE IF NOT EXISTS favorites (
  ad_id INTEGER PRIMARY KEY,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`;

function migrate(db) {
  // 1. Колонка area_code (id города/района Kufar) для старых баз
  const cols = db.prepare('PRAGMA table_info(listings)').all();
  if (!cols.some((c) => c.name === 'area_code')) {
    db.exec('ALTER TABLE listings ADD COLUMN area_code INTEGER');
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_listings_area ON listings(area_code)');

  const hasMeta = (key) => !!db.prepare('SELECT 1 AS x FROM meta WHERE key = ?').get(key);
  const setMetaRow = (key, value) =>
    db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(
      key,
      String(value),
    );

  // 2. Переход на выбор области/города: у старых настроек нет ключа areas.
  //    Один раз выставляем географию по умолчанию — Могилёвская область, г. Могилев.
  const hasAreasSetting = !!db.prepare("SELECT 1 AS x FROM settings WHERE key = 'areas'").get();
  if (!hasAreasSetting && !hasMeta('locations_v2')) {
    const put = db.prepare(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    );
    put.run('regions', JSON.stringify([DEFAULT_REGION_CODE]));
    put.run('areas', JSON.stringify([...DEFAULT_AREA_IDS]));
    setMetaRow('locations_v2', '1');
    // Старые снимки рынка «all» посчитаны по другой географии — не смешиваем их с новыми
    setMetaRow('geo_changed_at', new Date().toISOString());
  } else if (!hasMeta('locations_v2')) {
    setMetaRow('locations_v2', '1');
  }

  // 3. Заполняем area_code у объявлений, собранных до появления колонки (по названию города/района)
  const missing = db.prepare('SELECT ad_id, region_code, district FROM listings WHERE area_code IS NULL').all();
  if (missing.length) {
    const upd = db.prepare('UPDATE listings SET area_code = ? WHERE ad_id = ?');
    for (const row of missing) {
      const id = findAreaIdByName(row.region_code, row.district);
      if (id) upd.run(id, row.ad_id);
    }
  }

  // 4. Раньше цены Kufar (они приходят в копейках/центах) сохранялись без перевода — один раз делим на 100.
  if (!hasMeta('prices_v2')) {
    db.exec(`
      UPDATE listings SET
        price_usd = ROUND(price_usd / 100.0, 2), price_byn = ROUND(price_byn / 100.0, 2),
        initial_price_usd = ROUND(initial_price_usd / 100.0, 2), initial_price_byn = ROUND(initial_price_byn / 100.0, 2)
      WHERE price_usd IS NOT NULL OR price_byn IS NOT NULL OR initial_price_usd IS NOT NULL OR initial_price_byn IS NOT NULL;
      UPDATE price_history SET price_usd = ROUND(price_usd / 100.0, 2), price_byn = ROUND(price_byn / 100.0, 2);
      UPDATE events SET
        old_price_usd = ROUND(old_price_usd / 100.0, 2), new_price_usd = ROUND(new_price_usd / 100.0, 2),
        old_price_byn = ROUND(old_price_byn / 100.0, 2), new_price_byn = ROUND(new_price_byn / 100.0, 2);
      UPDATE market_snapshots SET
        median_usd = ROUND(median_usd / 100.0, 2), avg_usd = ROUND(avg_usd / 100.0, 2),
        p25_usd = ROUND(p25_usd / 100.0, 2), p75_usd = ROUND(p75_usd / 100.0, 2),
        median_usd_m2 = ROUND(median_usd_m2 / 100.0, 2), avg_usd_m2 = ROUND(avg_usd_m2 / 100.0, 2),
        median_byn = ROUND(median_byn / 100.0, 2);
    `);
    setMetaRow('prices_v2', '1');
  }

  // 5. Источники объявлений (Kufar + Realt.by), цены в валюте продавца, привязанные дубли, события с площадкой
  const addColumn = (table, name, ddl) => {
    const tableCols = db.prepare(`PRAGMA table_info(${table})`).all();
    if (!tableCols.some((c) => c.name === name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
  };
  addColumn('listings', 'source', "source TEXT NOT NULL DEFAULT 'kufar'");
  addColumn('listings', 'source_id', 'source_id INTEGER');
  addColumn('listings', 'price_native', 'price_native REAL');
  addColumn('listings', 'initial_price_native', 'initial_price_native REAL');
  addColumn('events', 'source', "source TEXT NOT NULL DEFAULT 'kufar'");
  addColumn('events', 'source_id', 'source_id INTEGER');
  addColumn('events', 'currency', "currency TEXT NOT NULL DEFAULT ''");
  addColumn('events', 'old_price_native', 'old_price_native REAL');
  addColumn('events', 'new_price_native', 'new_price_native REAL');
  addColumn('price_history', 'source', "source TEXT NOT NULL DEFAULT 'kufar'");
  addColumn('price_history', 'source_id', 'source_id INTEGER');
  db.exec('CREATE INDEX IF NOT EXISTS idx_events_source ON events(source, source_id)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_price_history_source ON price_history(ad_id, source, source_id)');

  if (!hasMeta('sources_v1')) {
    db.exec(`
      UPDATE listings SET source = 'kufar' WHERE source IS NULL OR source = '';
      UPDATE listings SET source_id = ad_id WHERE source_id IS NULL;
      UPDATE listings SET price_native = CASE UPPER(currency) WHEN 'USD' THEN price_usd WHEN 'BYR' THEN price_byn WHEN 'BYN' THEN price_byn ELSE NULL END WHERE price_native IS NULL;
      UPDATE listings SET initial_price_native = CASE UPPER(currency) WHEN 'USD' THEN initial_price_usd WHEN 'BYR' THEN initial_price_byn WHEN 'BYN' THEN initial_price_byn ELSE NULL END WHERE initial_price_native IS NULL;
      UPDATE events SET source = 'kufar' WHERE source IS NULL OR source = '';
      UPDATE events SET source_id = ad_id WHERE source_id IS NULL;
      UPDATE events SET currency = COALESCE((SELECT UPPER(l.currency) FROM listings l WHERE l.ad_id = events.ad_id), '') WHERE currency = '';
      UPDATE events SET old_price_native = CASE currency WHEN 'USD' THEN old_price_usd WHEN 'BYR' THEN old_price_byn WHEN 'BYN' THEN old_price_byn ELSE NULL END WHERE old_price_native IS NULL;
      UPDATE events SET new_price_native = CASE currency WHEN 'USD' THEN new_price_usd WHEN 'BYR' THEN new_price_byn WHEN 'BYN' THEN new_price_byn ELSE NULL END WHERE new_price_native IS NULL;
      UPDATE price_history SET source = 'kufar' WHERE source IS NULL OR source = '';
      UPDATE price_history SET source_id = ad_id WHERE source_id IS NULL;
    `);
    setMetaRow('sources_v1', '1');
  }
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_listings_source_unique ON listings(source, source_id)');

  // 7. Цена/время перед снятием (для показа "снова в продаже: было ...") и заметки пользователя
  addColumn('listings', 'prev_removed_at', 'prev_removed_at TEXT');
  addColumn('listings', 'prev_removed_price_usd', 'prev_removed_price_usd REAL');
  addColumn('listings', 'prev_removed_price_byn', 'prev_removed_price_byn REAL');
  addColumn('listings', 'prev_removed_price_native', 'prev_removed_price_native REAL');
  addColumn('listings', 'prev_removed_currency', "prev_removed_currency TEXT NOT NULL DEFAULT ''");
  addColumn('listings', 'user_note', "user_note TEXT NOT NULL DEFAULT ''");
  addColumn('listings', 'user_status', "user_status TEXT NOT NULL DEFAULT ''");
  addColumn('listing_sources', 'prev_removed_at', 'prev_removed_at TEXT');
  addColumn('listing_sources', 'prev_removed_price_usd', 'prev_removed_price_usd REAL');
  addColumn('listing_sources', 'prev_removed_price_byn', 'prev_removed_price_byn REAL');
  addColumn('listing_sources', 'prev_removed_price_native', 'prev_removed_price_native REAL');
  addColumn('listing_sources', 'prev_removed_currency', "prev_removed_currency TEXT NOT NULL DEFAULT ''");

  db.exec(`
    CREATE TABLE IF NOT EXISTS duplicate_dismissals (
      source_a TEXT NOT NULL,
      source_id_a INTEGER NOT NULL,
      source_b TEXT NOT NULL,
      source_id_b INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (source_a, source_id_a, source_b, source_id_b)
    )
  `);

  // 6. Разовое восстановление событий «Новое» для свежих карточек внешних площадок,
  //    которые попали в базу при первом скане без события (Domovita.by, GoHome.by).
  if (!hasMeta('ext_new_events_v1')) {
    const names = { realt: 'Realt.by', irr: 'IRR.BY', domovita: 'Domovita.by', gohome: 'GoHome.by', realty: 'Realty.by' };
    const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
    const rows = db
      .prepare(
        `SELECT l.* FROM listings l
         WHERE l.source <> 'kufar' AND l.first_seen >= ?
           AND NOT EXISTS (SELECT 1 FROM events e WHERE e.ad_id = l.ad_id)`,
      )
      .all(since);
    const ins = db.prepare(
      `INSERT INTO events (ts, type, ad_id, old_price_usd, new_price_usd, old_price_byn, new_price_byn, message,
                           source, source_id, currency, old_price_native, new_price_native, notified)
       VALUES (?, 'new', ?, NULL, ?, NULL, ?, ?, ?, ?, ?, NULL, ?, 1)`,
    );
    for (const l of rows) {
      const label = names[l.source] || l.source;
      const price = l.price_usd != null ? ` — ${Math.round(l.price_usd).toLocaleString('ru-RU')} $` : '';
      ins.run(
        l.first_seen, l.ad_id, l.price_usd ?? null, l.price_byn ?? null,
        `Новое объявление на ${label}: ${l.subject || ''}${price}`,
        l.source, l.source_id ?? l.ad_id, l.currency || '', l.price_native ?? null,
      );
    }
    setMetaRow('ext_new_events_v1', '1');
  }
}

export function getDb() {
  if (_db) return _db;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  _db = new DatabaseSync(DB_PATH);
  _db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
  _db.exec(SCHEMA);
  migrate(_db);
  return _db;
}

export function closeDb() {
  if (!_db) return;
  try {
    _db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  } catch {
    /* ignore */
  }
  try {
    _db.close();
  } catch {
    /* ignore */
  }
  _db = null;
}

export function tx(fn) {
  const db = getDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn(db);
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* ignore */
    }
    throw err;
  }
}

export function getMeta(key, fallback = null) {
  const row = getDb().prepare('SELECT value FROM meta WHERE key = ?').get(key);
  return row ? row.value : fallback;
}

export function setMeta(key, value) {
  if (value === null || value === undefined) {
    getDb().prepare('DELETE FROM meta WHERE key = ?').run(key);
  } else {
    getDb()
      .prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, String(value));
  }
}

export function getSettings() {
  const rows = getDb().prepare('SELECT key, value FROM settings').all();
  const s = {};
  for (const r of rows) {
    try {
      s[r.key] = JSON.parse(r.value);
    } catch {
      /* ignore broken value */
    }
  }
  return normalizeSettings(s);
}

export function saveSettings(patch) {
  const current = getSettings();
  const next = normalizeSettings({ ...current, ...patch, notify: { ...current.notify, ...(patch.notify || {}) } });
  const stmt = getDb().prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
  );
  tx(() => {
    for (const [key, value] of Object.entries(next)) {
      if (key === 'notify') continue;
      stmt.run(key, JSON.stringify(value));
    }
    stmt.run('notify', JSON.stringify(next.notify));
  });
  return next;
}

export function getLastScan() {
  return getDb().prepare('SELECT * FROM scan_runs ORDER BY id DESC LIMIT 1').get() || null;
}

export function isFavorite(adId) {
  return !!getDb().prepare('SELECT 1 AS x FROM favorites WHERE ad_id = ?').get(adId);
}

export function toggleFavorite(adId, favorite) {
  const db = getDb();
  if (favorite) {
    db.prepare('INSERT INTO favorites (ad_id, created_at) VALUES (?, ?) ON CONFLICT(ad_id) DO NOTHING').run(
      adId,
      new Date().toISOString(),
    );
  } else {
    db.prepare('DELETE FROM favorites WHERE ad_id = ?').run(adId);
  }
  return favorite;
}

export { DEFAULT_SETTINGS };
