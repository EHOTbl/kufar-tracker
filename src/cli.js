import { startServer } from './server.js';
import { runScan } from './scanner.js';
import { getSettings, getDb, getLastScan, closeDb } from './db.js';
import { geographyLabel } from './locations.js';
import { DB_PATH, PORT, PROFILE } from './config.js';
import { hasLocalFilters, describeFilters } from './filters.js';

const args = process.argv.slice(2);
const cmd = args[0] || 'serve';

function printSettings() {
  const s = getSettings();
  console.log(`География: ${geographyLabel(s)}`);
  console.log(`Интервал: каждые ${s.scanIntervalMin} мин`);
  if (hasLocalFilters(s)) console.log(`Фильтры: ${describeFilters(s)}`);
  console.log(
    `Telegram: ${s.telegramToken && s.telegramChatId ? 'включён' : 'не настроен'} · база: ${DB_PATH}`,
  );
}

async function main() {
  if (cmd === 'serve' || cmd === 'start') {
    const server = startServer();
    let closing = false;
    const stop = () => {
      if (closing) return;
      closing = true;
      const finish = () => {
        closeDb();
        process.exit(0);
      };
      try {
        server.close(finish);
      } catch {
        finish();
      }
      setTimeout(finish, 1500).unref();
    };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    return;
  }

  if (cmd === 'scan') {
    // Прогрев БД (создаст файл и таблицы при первом запуске)
    getDb();
    printSettings();
    const started = Date.now();
    console.log(`\nСканирую ${PROFILE.key === 'land' ? 'участки' : 'Kufar'}...`);
    const res = await runScan({ trigger: 'cli' });
    if (res.busy) {
      console.log('Сканирование уже выполняется (возможно, сервером). Попробуйте позже.');
      process.exitCode = 1;
      return;
    }
    if (!res.ok) {
      console.error('Ошибка сканирования:', res.error);
      process.exitCode = 1;
      return;
    }
    console.log(
      `Готово за ${((Date.now() - started) / 1000).toFixed(1)} с: страниц ${res.pages}, объявлений ${res.fetched} ` +
        `(по данным Kufar: ${res.totalReported ?? '—'})`,
    );
    console.log(
      `  новых: ${res.new} · изменения цены: ${res.changed} · снова в продаже: ${res.reappeared} · снято: ${res.removed}`,
    );
    for (const a of res.alerts || []) console.log(`  ⚠ ${a.message}`);
    return;
  }

  if (cmd === 'last') {
    getDb();
    const last = getLastScan();
    if (!last) {
      console.log('Сканирований ещё не было.');
      return;
    }
    console.log(JSON.stringify(last, null, 2));
    return;
  }

  if (cmd === 'help' || cmd === '--help' || cmd === '-h') {
    console.log(`${PROFILE.title}

  npm start        — запустить веб-интерфейс и автосканирование (http://localhost:${PORT})
  npm run scan     — разово просканировать площадки и выйти (удобно для планировщика задач)
  npm run smoke    — быстрый самотест (скан + проверка API и БД)

  Профиль приложения: ${PROFILE.key} (дома — houses, участки — land; KUFAR_PROFILE)
  Переменные окружения: PORT (по умолчанию ${PORT}), HOST, KUFAR_DATA_DIR, KUFAR_PROFILE`);
    return;
  }

  console.error(`Неизвестная команда: ${cmd}. См. npm run help`);
  process.exitCode = 1;
}

main().catch((err) => {
  console.error('Критическая ошибка:', err?.message || err);
  process.exitCode = 1;
});
