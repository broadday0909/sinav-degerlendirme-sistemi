const fs = require('fs');
const os = require('os');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env') });

const {
  startServerWithPortFallback,
  openLightweightGuiWindow
} = require('./src/guiLauncher');

const cliPortArg = process.argv.find((arg) => arg.startsWith('--port='));
const cliPort = cliPortArg ? Number(cliPortArg.slice('--port='.length)) : 0;
const PORT = cliPort || Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '127.0.0.1';
const RUNTIME_INFO_PATH = path.join(os.tmpdir(), 'tubitak1001-sinav-runtime.json');

function cleanupRuntimeFileForCurrentProcess() {
  try {
    const historyStorage = require('./src/services/historyStorage');
    if (historyStorage && typeof historyStorage.closeDatabase === 'function') {
      historyStorage.closeDatabase();
    }
  } catch (_) {
    // ignore db close errors
  }
  try {
    if (!fs.existsSync(RUNTIME_INFO_PATH)) return;
    const raw = fs.readFileSync(RUNTIME_INFO_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && parsed.pid === process.pid) {
      fs.unlinkSync(RUNTIME_INFO_PATH);
    }
  } catch (_) {
    // ignore cleanup errors
  }
}

if (require.main === module && process.argv.includes('--open-only')) {
  try {
    process.chdir(__dirname);
  } catch (_) {
    // ignore chdir errors
  }
  const urlArg = process.argv.find((arg) => arg.startsWith('--url='));
  const targetUrl = urlArg ? urlArg.slice('--url='.length) : `http://localhost:${PORT}`;
  openLightweightGuiWindow(targetUrl)
    .then(() => process.exit(0))
    .catch(() => process.exit(0));
} else {
  const app = require('./src/app');

  if (require.main === module) {
    try {
      process.chdir(__dirname);
    } catch (_) {
      // ignore chdir errors
    }

    const shouldOpenGui =
      process.argv.includes('--gui') ||
      process.env.OPEN_GUI === '1' ||
      process.env.OPEN_GUI === 'true';

    startServerWithPortFallback(app, PORT, HOST)
      .then(async ({ port, url }) => {
        try {
          fs.writeFileSync(
            RUNTIME_INFO_PATH,
            JSON.stringify({
              pid: process.pid,
              port,
              preferredPort: PORT,
              url,
              startedAt: Date.now()
            }),
            'utf8'
          );
        } catch (_) {
          // ignore temp file write errors
        }

        process.once('exit', cleanupRuntimeFileForCurrentProcess);
        process.once('SIGINT', () => {
          cleanupRuntimeFileForCurrentProcess();
          process.exit(0);
        });
        process.once('SIGTERM', () => {
          cleanupRuntimeFileForCurrentProcess();
          process.exit(0);
        });

        console.log(`Açık Uçlu Sınav Değerlendirme Sistemi (Vision + RAG) çalışıyor: ${url}`);
        if (shouldOpenGui) {
          const launchInfo = await openLightweightGuiWindow(url);
          if (launchInfo.launched) {
            console.log(`Hafif masaüstü arayüzü (${launchInfo.mode}) başlatıldı: ${url}`);
          }
        }
      })
      .catch((err) => {
        console.error('Sunucu başlatılamadı:', err.message);
        process.exit(1);
      });
  }

  module.exports = app;
}
