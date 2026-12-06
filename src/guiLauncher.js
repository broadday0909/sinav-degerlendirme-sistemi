const { spawn } = require('child_process');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

/**
 * Windows üzerinde yaygın kullanılan hafif Chromium tabanlı tarayıcıların (Edge / Chrome)
 * uygulama modu (--app) yürütülebilir dosya yollarını tespit eder.
 */
function findWindowsAppBrowsers() {
  const candidates = [];
  const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
  const programFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const localAppData = process.env.LocalAppData || '';

  const pathsToCheck = [
    path.join(programFilesX86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(programFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(programFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(programFilesX86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    localAppData ? path.join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe') : '',
    localAppData ? path.join(localAppData, 'Microsoft', 'Edge', 'Application', 'msedge.exe') : ''
  ].filter(Boolean);

  for (const exePath of pathsToCheck) {
    try {
      if (fs.existsSync(exePath)) {
        candidates.push(exePath);
      }
    } catch (_) {
      // ignore fs access errors
    }
  }
  return candidates;
}

/**
 * Verilen URL ve işletim sistemi için hafif masaüstü uygulama penceresi (--app)
 * veya varsayılan tarayıcı başlatma adaylarını üretir.
 */
function buildGuiLaunchCandidates(url, platform = process.platform) {
  const safeUrl = String(url || 'http://localhost:3000').trim();
  const isolatedProfileDir = path.join(os.tmpdir(), 'tubitak1001-gui-profile');
  const windowArgs = [
    `--app=${safeUrl}`,
    `--user-data-dir=${isolatedProfileDir}`,
    '--window-size=1220,860',
    '--no-first-run',
    '--no-default-browser-check'
  ];

  if (platform === 'win32') {
    const detectedExes = findWindowsAppBrowsers();
    const commands = detectedExes.map((exe) => ({
      mode: 'app-window',
      command: exe,
      args: windowArgs
    }));

    // PATH üzerinden doğrudan msedge / chrome denemesi (bulunamazsa ENOENT ile varsayılan tarayıcıya düşer)
    commands.push(
      {
        mode: 'app-window',
        command: 'msedge',
        args: windowArgs
      },
      {
        mode: 'app-window',
        command: 'chrome',
        args: windowArgs
      },
      {
        mode: 'default-browser',
        command: 'cmd.exe',
        args: ['/c', 'start', '', safeUrl]
      }
    );
    return commands;
  }

  if (platform === 'darwin') {
    return [
      {
        mode: 'app-window',
        command: '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
        args: windowArgs
      },
      {
        mode: 'app-window',
        command: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        args: windowArgs
      },
      {
        mode: 'default-browser',
        command: 'open',
        args: [safeUrl]
      }
    ];
  }

  return [
    {
      mode: 'app-window',
      command: 'google-chrome',
      args: windowArgs
    },
    {
      mode: 'app-window',
      command: 'chromium-browser',
      args: windowArgs
    },
    {
      mode: 'default-browser',
      command: 'xdg-open',
      args: [safeUrl]
    }
  ];
}

/**
 * Tek bir komutu bloklamadan (detached) çalıştırmayı dener.
 */
function trySpawnDetached(command, args) {
  return new Promise((resolve) => {
    try {
      const child = spawn(command, args, {
        detached: true,
        stdio: 'ignore',
        windowsHide: true
      });

      let settled = false;
      const finish = (ok) => {
        if (!settled) {
          settled = true;
          resolve(ok);
        }
      };

      child.once('error', () => finish(false));
      child.once('spawn', () => {
        child.unref();
        finish(true);
      });
    } catch (_) {
      resolve(false);
    }
  });
}

/**
 * Hafif masaüstü GUI penceresini açar (Electron gibi ağır çerçeveler olmadan,
 * işletim sisteminin yerleşik uygulama penceresi modunu kullanır).
 */
async function openLightweightGuiWindow(url, options = {}) {
  if (process.env.NODE_ENV === 'test' || options.dryRun) {
    const candidates = buildGuiLaunchCandidates(url, options.platform);
    return {
      launched: false,
      dryRun: true,
      url,
      candidate: candidates[0] || null
    };
  }

  const candidates = buildGuiLaunchCandidates(url, options.platform);
  for (const candidate of candidates) {
    const ok = await trySpawnDetached(candidate.command, candidate.args);
    if (ok) {
      return {
        launched: true,
        mode: candidate.mode,
        command: candidate.command,
        url
      };
    }
  }

  return {
    launched: false,
    mode: 'none',
    url
  };
}

/**
 * Sunucuyu tercih edilen portta başlatır; port doluysa (EADDRINUSE)
 * otomatik olarak boş bir porta geçer (her PC'de sorunsuz açılabilmesi için).
 */
function startServerWithPortFallback(app, preferredPort = 3000, host = '127.0.0.1') {
  return new Promise((resolve, reject) => {
    const tryListen = (portToTry, canFallback) => {
      const server = http.createServer(app);

      server.once('error', (err) => {
        if (err && err.code === 'EADDRINUSE' && canFallback) {
          tryListen(0, false);
        } else {
          reject(err);
        }
      });

      server.listen({ port: portToTry, host, exclusive: true }, () => {
        const address = server.address();
        const actualPort = typeof address === 'object' && address ? address.port : portToTry;
        resolve({
          server,
          port: actualPort,
          host,
          url: `http://localhost:${actualPort}`
        });
      });
    };

    tryListen(preferredPort, true);
  });
}

module.exports = {
  findWindowsAppBrowsers,
  buildGuiLaunchCandidates,
  openLightweightGuiWindow,
  startServerWithPortFallback
};
