const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const EXE_FILE_NAME = 'SinavDegerlendirmeSistemi.exe';

/**
 * Windows üzerinde yerleşik .NET Framework C# derleyicisini (csc.exe) bulur.
 */
function findCscCompiler() {
  const winDir = process.env.WINDIR || 'C:\\Windows';
  const candidates = [
    path.join(winDir, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
    path.join(winDir, 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe'),
    path.join(winDir, 'Microsoft.NET', 'Framework64', 'v3.5', 'csc.exe'),
    path.join(winDir, 'Microsoft.NET', 'Framework', 'v3.5', 'csc.exe'),
    path.join(winDir, 'Microsoft.NET', 'Framework64', 'v2.0.50727', 'csc.exe'),
    path.join(winDir, 'Microsoft.NET', 'Framework', 'v2.0.50727', 'csc.exe')
  ];

  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    } catch (_) {
      // ignore access errors
    }
  }

  throw new Error('Windows C# derleyicisi (csc.exe) bulunamadı.');
}

/**
 * Kullanıcının Masaüstü (Desktop) klasör yolunu tespit eder.
 */
function resolveDesktopDir(customDesktopDir) {
  if (customDesktopDir) {
    return path.resolve(customDesktopDir);
  }
  if (process.env.DESKTOP_DIR) {
    return path.resolve(process.env.DESKTOP_DIR);
  }

  const homeDir = os.homedir() || process.env.USERPROFILE || 'C:\\Users\\nevad';
  const primaryDesktop = path.join(homeDir, 'Desktop');
  if (fs.existsSync(primaryDesktop)) {
    return primaryDesktop;
  }

  const oneDriveDesktop = path.join(homeDir, 'OneDrive', 'Desktop');
  if (fs.existsSync(oneDriveDesktop)) {
    return oneDriveDesktop;
  }

  return primaryDesktop;
}

/**
 * 32x32 32-bit ARGB standart Windows .ico ikonu üretir (Akademik Mavi & Onay Rozeti).
 */
function createAppIconBuffer() {
  const width = 32;
  const height = 32;
  const xorSize = width * height * 4;
  const andSize = width * 4; // 32 satır * 4 byte (32 bit/satır)
  const dibHeaderSize = 40;
  const imageBytesSize = dibHeaderSize + xorSize + andSize;
  const totalSize = 6 + 16 + imageBytesSize;

  const buf = Buffer.alloc(totalSize, 0);

  // ICONDIR (6 byte)
  buf.writeUInt16LE(0, 0); // Reserved
  buf.writeUInt16LE(1, 2); // Type: 1 = Icon
  buf.writeUInt16LE(1, 4); // Image count: 1

  // ICONDIRENTRY (16 byte)
  buf.writeUInt8(width, 6);
  buf.writeUInt8(height, 7);
  buf.writeUInt8(0, 8); // Color count
  buf.writeUInt8(0, 9); // Reserved
  buf.writeUInt16LE(1, 10); // Color planes
  buf.writeUInt16LE(32, 12); // Bits per pixel
  buf.writeUInt32LE(imageBytesSize, 14); // Size of image data
  buf.writeUInt32LE(22, 18); // Offset of image data

  // BITMAPINFOHEADER (40 byte, offset 22)
  const dibOffset = 22;
  buf.writeUInt32LE(dibHeaderSize, dibOffset);
  buf.writeInt32LE(width, dibOffset + 4);
  buf.writeInt32LE(height * 2, dibOffset + 8); // XOR + AND height
  buf.writeUInt16LE(1, dibOffset + 12); // Planes
  buf.writeUInt16LE(32, dibOffset + 14); // BitCount (BGRA)
  buf.writeUInt32LE(0, dibOffset + 16); // Compression (BI_RGB)
  buf.writeUInt32LE(xorSize + andSize, dibOffset + 20);

  const pixelStart = dibOffset + dibHeaderSize;

  // Pikselleri çiz (DIB formatında alt satırdan üst satıra doğru: row 0 = en alt)
  for (let y = 0; y < height; y++) {
    const topDownY = height - 1 - y;
    for (let x = 0; x < width; x++) {
      const idx = pixelStart + (y * width + x) * 4;

      // Köşeleri yuvarlatılmış 28x28 uygulama karesi (x,y in 2..29)
      const inSquare = x >= 2 && x <= 29 && topDownY >= 2 && topDownY <= 29;
      const isCornerCut =
        (x === 2 || x === 29) && (topDownY === 2 || topDownY === 29);

      if (!inSquare || isCornerCut) {
        // Tam şeffaf dış kenar
        buf.writeUInt8(0, idx);
        buf.writeUInt8(0, idx + 1);
        buf.writeUInt8(0, idx + 2);
        buf.writeUInt8(0, idx + 3);
        continue;
      }

      // Varsayılan arka plan: Akademik Koyu Mavi (R=30, G=64, B=175)
      let r = 30;
      let g = 64;
      let b = 175;
      const a = 255;

      // Sağ alt yeşil değerlendirme rozeti (x in 19..27, topDownY in 19..27)
      const inBadge = x >= 19 && x <= 27 && topDownY >= 19 && topDownY <= 27;
      // Ortadaki beyaz sınav kağıdı (x in 8..23, topDownY in 6..25)
      const inPaper = x >= 8 && x <= 23 && topDownY >= 6 && topDownY <= 25;

      if (inBadge) {
        // Zümrüt yeşili rozet (R=16, G=185, B=129)
        r = 16;
        g = 185;
        b = 129;
        // Rozet içi beyaz onay işareti
        if (
          (x === 21 && topDownY === 23) ||
          (x === 22 && topDownY === 24) ||
          (x === 23 && topDownY === 23) ||
          (x === 24 && topDownY === 22) ||
          (x === 25 && topDownY === 21)
        ) {
          r = 255;
          g = 255;
          b = 255;
        }
      } else if (inPaper) {
        // Beyaz sınav kağıdı
        r = 248;
        g = 250;
        b = 252;
        // Kağıt üzerindeki soru/cevap satır çizgileri
        const isTextLine =
          x >= 10 &&
          x <= 20 &&
          (topDownY === 10 || topDownY === 13 || topDownY === 16 || topDownY === 19);
        if (isTextLine) {
          r = 59;
          g = 130;
          b = 246;
        }
      }

      buf.writeUInt8(b, idx);
      buf.writeUInt8(g, idx + 1);
      buf.writeUInt8(r, idx + 2);
      buf.writeUInt8(a, idx + 3);
    }
  }

  return buf;
}

function escapeCSharpString(str = '') {
  return String(str)
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"');
}

/**
 * Masaüstünden doğrudan çift tıklamayla çalışan, konsol penceresi açmayan (WinExe),
 * sunucu zaten açıksa mevcut sunucuyu kullanan, kapalıysa arka planda başlatıp
 * hafif masaüstü arayüzünü açan C# kaynak kodunu üretir.
 */
function generateLauncherCSharpSource({
  defaultAppRoot = path.resolve(__dirname, '..'),
  defaultNodeExe = process.execPath,
  defaultPort = 3000
} = {}) {
  const escapedRoot = escapeCSharpString(defaultAppRoot);
  const escapedNode = escapeCSharpString(defaultNodeExe);
  const safePort = Number(defaultPort) || 3000;

  return `using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

[assembly: AssemblyTitle("Acik Uclu Sinav Degerlendirme Sistemi (Vision + RAG)")]
[assembly: AssemblyDescription("Akademisyenler icin Ders Kaynaklarina Bagli (Vision + RAG) Acik Uclu Sinav Degerlendirme Sistemi")]
[assembly: AssemblyProduct("TUBITAK 1001 Sinav Degerlendirme Sistemi")]
[assembly: AssemblyVersion("1.0.0.0")]
[assembly: AssemblyFileVersion("1.0.0.0")]

namespace SinavDegerlendirmeLauncher
{
    internal static class Program
    {
        private const string DEFAULT_APP_ROOT = "${escapedRoot}";
        private const string DEFAULT_NODE_EXE = "${escapedNode}";
        private const int DEFAULT_PORT = ${safePort};

        [STAThread]
        private static int Main(string[] args)
        {
            bool dryRun = false;
            bool forceLaunch = false;
            bool noBrowser = false;
            bool stopServer = false;
            int preferredPort = DEFAULT_PORT;
            string customAppRoot = null;
            string customNodeExe = null;

            string portEnv = Environment.GetEnvironmentVariable("PORT");
            int parsedEnvPort;
            if (!String.IsNullOrEmpty(portEnv) && Int32.TryParse(portEnv, out parsedEnvPort) && parsedEnvPort > 0)
            {
                preferredPort = parsedEnvPort;
            }

            bool explicitPortGiven = false;

            if (args != null)
            {
                foreach (string rawArg in args)
                {
                    if (String.IsNullOrEmpty(rawArg)) continue;
                    string arg = rawArg.Trim();
                    if (arg == "--dry-run" || arg == "--check")
                    {
                        dryRun = true;
                    }
                    else if (arg == "--force-launch")
                    {
                        forceLaunch = true;
                    }
                    else if (arg == "--no-browser" || arg == "--headless")
                    {
                        noBrowser = true;
                    }
                    else if (arg == "--stop")
                    {
                        stopServer = true;
                    }
                    else if (arg.StartsWith("--port=", StringComparison.OrdinalIgnoreCase))
                    {
                        int p;
                        if (Int32.TryParse(arg.Substring("--port=".Length), out p) && p > 0)
                        {
                            preferredPort = p;
                            explicitPortGiven = true;
                        }
                    }
                    else if (arg.StartsWith("--app-root=", StringComparison.OrdinalIgnoreCase))
                    {
                        customAppRoot = arg.Substring("--app-root=".Length).Trim('"');
                    }
                    else if (arg.StartsWith("--node-exe=", StringComparison.OrdinalIgnoreCase))
                    {
                        customNodeExe = arg.Substring("--node-exe=".Length).Trim('"');
                    }
                }
            }

            string nodeEnv = Environment.GetEnvironmentVariable("NODE_ENV");
            string dryRunEnv = Environment.GetEnvironmentVariable("SINAV_EXE_DRY_RUN");
            if (!forceLaunch && !stopServer && (String.Equals(nodeEnv, "test", StringComparison.OrdinalIgnoreCase) || dryRunEnv == "1"))
            {
                dryRun = true;
            }

            string appRoot = ResolveAppRoot(customAppRoot);
            string serverJs = String.IsNullOrEmpty(appRoot) ? "" : Path.Combine(appRoot, "server.js");
            string nodeExe = ResolveNodeExe(customNodeExe);

            if (stopServer)
            {
                int stoppedPid = TryStopRunningServer();
                WriteJsonOutput(String.Format(
                    "{{\\"ok\\":true,\\"mode\\":\\"stopped\\",\\"stoppedPid\\":{0}}}",
                    stoppedPid
                ));
                return 0;
            }

            if (String.IsNullOrEmpty(appRoot) || !File.Exists(serverJs))
            {
                string missingRoot = String.IsNullOrEmpty(appRoot) ? DEFAULT_APP_ROOT : appRoot;
                string errMsg = "Sinav Degerlendirme Sistemi uygulama dizini (server.js) bulunamadi: " + missingRoot;
                WriteJsonError(errMsg);
                if (!dryRun && !noBrowser)
                {
                    MessageBox.Show(errMsg, "Sinav Degerlendirme Sistemi - Hata", MessageBoxButtons.OK, MessageBoxIcon.Error);
                }
                return 1;
            }

            if (String.IsNullOrEmpty(nodeExe) || !File.Exists(nodeExe))
            {
                string errMsg = "Node.js calistirilabilir dosyasi (node.exe) bulunamadi. Lutfen Node.js kurulu oldugundan emin olunuz.";
                WriteJsonError(errMsg);
                if (!dryRun && !noBrowser)
                {
                    MessageBox.Show(errMsg, "Sinav Degerlendirme Sistemi - Hata", MessageBoxButtons.OK, MessageBoxIcon.Error);
                }
                return 1;
            }

            if (dryRun)
            {
                WriteJsonOutput(String.Format(
                    "{{\\"ok\\":true,\\"mode\\":\\"dry-run\\",\\"appRoot\\":\\"{0}\\",\\"serverJs\\":\\"{1}\\",\\"nodeExe\\":\\"{2}\\",\\"preferredPort\\":{3}}}",
                    EscapeJson(appRoot),
                    EscapeJson(serverJs),
                    EscapeJson(nodeExe),
                    preferredPort
                ));
                return 0;
            }

            // 1. Sunucu zaten acik ve saglikli mi kontrol et
            int existingPort = FindExistingHealthyPort(preferredPort, explicitPortGiven);
            if (existingPort > 0)
            {
                string existingUrl = "http://localhost:" + existingPort;
                if (!noBrowser)
                {
                    StartHiddenNodeProcess(nodeExe, appRoot, String.Format("\\"{0}\\" --open-only --url={1}", serverJs, existingUrl));
                }
                WriteJsonOutput(String.Format(
                    "{{\\"ok\\":true,\\"mode\\":\\"reused-existing-server\\",\\"port\\":{0},\\"url\\":\\"{1}\\",\\"appRoot\\":\\"{2}\\"}}",
                    existingPort,
                    EscapeJson(existingUrl),
                    EscapeJson(appRoot)
                ));
                return 0;
            }

            // 2. Yeni sunucu baslat
            string serverArgs = noBrowser
                ? String.Format("\\"{0}\\" --port={1}", serverJs, preferredPort)
                : String.Format("\\"{0}\\" --gui --port={1}", serverJs, preferredPort);

            int childPid = StartHiddenNodeProcess(nodeExe, appRoot, serverArgs);
            if (childPid <= 0)
            {
                string errMsg = "Sunucu sureci baslatilamadi.";
                WriteJsonError(errMsg);
                return 1;
            }

            int activePort = WaitForHealthyServer(preferredPort, explicitPortGiven, childPid, 8000);
            if (activePort <= 0)
            {
                string errMsg = "Sunucu sureci baslatildi ancak saglik kontrolune yanit vermedi.";
                WriteJsonError(errMsg);
                if (!dryRun && !noBrowser)
                {
                    MessageBox.Show(errMsg, "Sinav Degerlendirme Sistemi - Hata", MessageBoxButtons.OK, MessageBoxIcon.Error);
                }
                return 1;
            }

            string finalUrl = "http://localhost:" + activePort;
            WriteJsonOutput(String.Format(
                "{{\\"ok\\":true,\\"mode\\":\\"started-new-server\\",\\"pid\\":{0},\\"port\\":{1},\\"url\\":\\"{2}\\",\\"appRoot\\":\\"{3}\\"}}",
                childPid,
                activePort,
                EscapeJson(finalUrl),
                EscapeJson(appRoot)
            ));
            return 0;
        }

        private static string ResolveAppRoot(string customAppRoot)
        {
            if (!String.IsNullOrEmpty(customAppRoot))
            {
                try
                {
                    return Path.GetFullPath(customAppRoot);
                }
                catch
                {
                    return customAppRoot;
                }
            }

            List<string> candidates = new List<string>();
            string envRoot = Environment.GetEnvironmentVariable("SINAV_APP_ROOT");
            if (!String.IsNullOrEmpty(envRoot))
            {
                candidates.Add(envRoot);
            }

            try
            {
                string exeDir = AppDomain.CurrentDomain.BaseDirectory;
                if (!String.IsNullOrEmpty(exeDir))
                {
                    candidates.Add(exeDir.TrimEnd('\\\\', '/'));
                }
            }
            catch { }

            try
            {
                string cwd = Environment.CurrentDirectory;
                if (!String.IsNullOrEmpty(cwd))
                {
                    candidates.Add(cwd);
                }
            }
            catch { }

            candidates.Add(DEFAULT_APP_ROOT);

            foreach (string dir in candidates)
            {
                try
                {
                    if (!String.IsNullOrEmpty(dir) && File.Exists(Path.Combine(dir, "server.js")))
                    {
                        return Path.GetFullPath(dir);
                    }
                }
                catch { }
            }

            return DEFAULT_APP_ROOT;
        }

        private static string ResolveNodeExe(string customNodeExe)
        {
            if (!String.IsNullOrEmpty(customNodeExe))
            {
                return customNodeExe;
            }

            List<string> candidates = new List<string>();

            string envNode = Environment.GetEnvironmentVariable("SINAV_NODE_EXE");
            if (!String.IsNullOrEmpty(envNode))
            {
                candidates.Add(envNode);
            }

            candidates.Add(DEFAULT_NODE_EXE);

            string progFiles = Environment.GetEnvironmentVariable("ProgramFiles") ?? "C:\\\\Program Files";
            string progFilesX86 = Environment.GetEnvironmentVariable("ProgramFiles(x86)") ?? "C:\\\\Program Files (x86)";
            string localAppData = Environment.GetEnvironmentVariable("LocalAppData") ?? "";

            candidates.Add(Path.Combine(progFiles, "nodejs", "node.exe"));
            candidates.Add(Path.Combine(progFilesX86, "nodejs", "node.exe"));
            if (!String.IsNullOrEmpty(localAppData))
            {
                candidates.Add(Path.Combine(localAppData, "Programs", "nodejs", "node.exe"));
            }

            string pathEnv = Environment.GetEnvironmentVariable("PATH") ?? "";
            foreach (string part in pathEnv.Split(';'))
            {
                string trimmed = part.Trim().Trim('"');
                if (!String.IsNullOrEmpty(trimmed))
                {
                    try
                    {
                        candidates.Add(Path.Combine(trimmed, "node.exe"));
                    }
                    catch { }
                }
            }

            foreach (string exe in candidates)
            {
                try
                {
                    if (!String.IsNullOrEmpty(exe) && File.Exists(exe))
                    {
                        return Path.GetFullPath(exe);
                    }
                }
                catch { }
            }

            return null;
        }

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        private struct STARTUPINFO
        {
            public int cb;
            public string lpReserved;
            public string lpDesktop;
            public string lpTitle;
            public int dwX;
            public int dwY;
            public int dwXSize;
            public int dwYSize;
            public int dwXCountChars;
            public int dwYCountChars;
            public int dwFillAttribute;
            public int dwFlags;
            public short wShowWindow;
            public short cbReserved2;
            public IntPtr lpReserved2;
            public IntPtr hStdInput;
            public IntPtr hStdOutput;
            public IntPtr hStdError;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct PROCESS_INFORMATION
        {
            public IntPtr hProcess;
            public IntPtr hThread;
            public int dwProcessId;
            public int dwThreadId;
        }

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern bool CreateProcess(
            string lpApplicationName,
            string lpCommandLine,
            IntPtr lpProcessAttributes,
            IntPtr lpThreadAttributes,
            bool bInheritHandles,
            uint dwCreationFlags,
            IntPtr lpEnvironment,
            string lpCurrentDirectory,
            ref STARTUPINFO lpStartupInfo,
            out PROCESS_INFORMATION lpProcessInformation
        );

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool CloseHandle(IntPtr hObject);

        private static int StartHiddenNodeProcess(string nodeExe, string workingDir, string arguments)
        {
            try
            {
                // bInheritHandles = false: alt surec (node.exe) ust surecin stdout/stderr borularini miras almaz,
                // boylece baslatici .exe aninda cikar ve arkaplandaki sunucu bagimsiz calismaya devam eder.
                const uint CREATE_NO_WINDOW = 0x08000000;
                const uint DETACHED_PROCESS = 0x00000008;
                STARTUPINFO si = new STARTUPINFO();
                si.cb = Marshal.SizeOf(typeof(STARTUPINFO));
                PROCESS_INFORMATION pi;

                // Alt surecin (node.exe) test ortam degiskeninden etkilenmemesi icin production olarak ayarla
                Environment.SetEnvironmentVariable("NODE_ENV", "production");

                string cmdLine = String.Format("\\"{0}\\" {1}", nodeExe, arguments);
                bool ok = CreateProcess(
                    null,
                    cmdLine,
                    IntPtr.Zero,
                    IntPtr.Zero,
                    false,
                    CREATE_NO_WINDOW | DETACHED_PROCESS,
                    IntPtr.Zero,
                    workingDir,
                    ref si,
                    out pi
                );

                if (!ok)
                {
                    return -1;
                }

                if (pi.hProcess != IntPtr.Zero) CloseHandle(pi.hProcess);
                if (pi.hThread != IntPtr.Zero) CloseHandle(pi.hThread);
                return pi.dwProcessId;
            }
            catch
            {
                return -1;
            }
        }

        private static int FindExistingHealthyPort(int preferredPort, bool explicitPortGiven)
        {
            if (IsPortHealthy(preferredPort))
            {
                return preferredPort;
            }

            int runtimePid, runtimePort, runtimePreferredPort;
            if (ReadRuntimeInfoFromTemp(out runtimePid, out runtimePort, out runtimePreferredPort))
            {
                bool matchesRequest = !explicitPortGiven || runtimePreferredPort == preferredPort || runtimePort == preferredPort;
                if (matchesRequest && runtimePort > 0 && runtimePort != preferredPort && IsPortHealthy(runtimePort))
                {
                    return runtimePort;
                }
            }

            return -1;
        }

        private static int WaitForHealthyServer(int preferredPort, bool explicitPortGiven, int childPid, int timeoutMs)
        {
            Stopwatch sw = Stopwatch.StartNew();
            while (sw.ElapsedMilliseconds < timeoutMs)
            {
                if (IsPortHealthy(preferredPort))
                {
                    return preferredPort;
                }

                int runtimePid, runtimePort, runtimePreferredPort;
                if (ReadRuntimeInfoFromTemp(out runtimePid, out runtimePort, out runtimePreferredPort))
                {
                    if (runtimePid == childPid && runtimePort > 0 && IsPortHealthy(runtimePort))
                    {
                        return runtimePort;
                    }
                }

                try
                {
                    Process p = Process.GetProcessById(childPid);
                    if (p.HasExited)
                    {
                        break;
                    }
                }
                catch
                {
                    break;
                }

                Thread.Sleep(100);
            }

            if (IsPortHealthy(preferredPort))
            {
                return preferredPort;
            }
            int finalPid, finalPort, finalPreferredPort;
            if (ReadRuntimeInfoFromTemp(out finalPid, out finalPort, out finalPreferredPort))
            {
                if (finalPid == childPid && finalPort > 0 && IsPortHealthy(finalPort))
                {
                    return finalPort;
                }
            }
            return -1;
        }

        private static bool IsPortHealthy(int port)
        {
            if (port <= 0 || port > 65535) return false;
            try
            {
                HttpWebRequest req = (HttpWebRequest)WebRequest.Create("http://127.0.0.1:" + port + "/api/health");
                req.Method = "GET";
                req.Timeout = 450;
                req.ReadWriteTimeout = 450;
                req.Proxy = null;

                using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
                {
                    if ((int)resp.StatusCode != 200) return false;
                    using (StreamReader reader = new StreamReader(resp.GetResponseStream(), Encoding.UTF8))
                    {
                        string body = reader.ReadToEnd();
                        return body != null && body.IndexOf("vision-rag-exam-evaluator", StringComparison.OrdinalIgnoreCase) >= 0;
                    }
                }
            }
            catch
            {
                return false;
            }
        }

        private static int ExtractJsonInt(string json, string key)
        {
            if (String.IsNullOrEmpty(json) || String.IsNullOrEmpty(key)) return -1;
            string token = "\\"" + key + "\\":";
            int idx = json.IndexOf(token, StringComparison.OrdinalIgnoreCase);
            if (idx < 0) return -1;
            string after = json.Substring(idx + token.Length).TrimStart();
            StringBuilder digits = new StringBuilder();
            foreach (char c in after)
            {
                if (Char.IsDigit(c)) digits.Append(c);
                else break;
            }
            int val;
            if (Int32.TryParse(digits.ToString(), out val) && val > 0)
            {
                return val;
            }
            return -1;
        }

        private static bool ReadRuntimeInfoFromTemp(out int pid, out int port, out int preferredPort)
        {
            pid = -1;
            port = -1;
            preferredPort = -1;
            try
            {
                string runtimePath = Path.Combine(Path.GetTempPath(), "tubitak1001-sinav-runtime.json");
                if (!File.Exists(runtimePath)) return false;
                string json = File.ReadAllText(runtimePath, Encoding.UTF8);
                pid = ExtractJsonInt(json, "pid");
                port = ExtractJsonInt(json, "port");
                preferredPort = ExtractJsonInt(json, "preferredPort");
                return port > 0;
            }
            catch
            {
                return false;
            }
        }

        private static int TryStopRunningServer()
        {
            try
            {
                string runtimePath = Path.Combine(Path.GetTempPath(), "tubitak1001-sinav-runtime.json");
                int pid, port, preferredPort;
                if (ReadRuntimeInfoFromTemp(out pid, out port, out preferredPort) && pid > 0)
                {
                    try
                    {
                        Process proc = Process.GetProcessById(pid);
                        proc.Kill();
                        proc.WaitForExit(2000);
                    }
                    catch { }
                    try
                    {
                        File.Delete(runtimePath);
                    }
                    catch { }
                    return pid;
                }
            }
            catch { }
            return 0;
        }

        private static string EscapeJson(string value)
        {
            if (value == null) return "";
            return value.Replace("\\\\", "\\\\\\\\").Replace("\\"", "\\\\\\"");
        }

        private static void WriteJsonOutput(string json)
        {
            try
            {
                Console.Out.WriteLine(json);
                Console.Out.Flush();
            }
            catch { }
        }

        private static void WriteJsonError(string message)
        {
            try
            {
                Console.Error.WriteLine(String.Format("{{\\"ok\\":false,\\"error\\":\\"{0}\\"}}", EscapeJson(message)));
                Console.Error.Flush();
            }
            catch { }
        }
    }
}
`;
}

/**
 * Windows PE (.exe) başlığını (MZ imzası) doğrular.
 */
function verifyPeExecutable(exePath) {
  if (!exePath || !fs.existsSync(exePath)) {
    return false;
  }
  const stat = fs.statSync(exePath);
  if (stat.size < 2048) {
    return false;
  }
  const fd = fs.openSync(exePath, 'r');
  try {
    const header = Buffer.alloc(2);
    fs.readSync(fd, header, 0, 2, 0);
    // 'MZ' = 0x4D 0x5A
    return header[0] === 0x4d && header[1] === 0x5a;
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Uygulamayı gerçek bir Windows .exe dosyası olarak derler ve hem proje dizinine
 * hem de kullanıcının Masaüstüne (Desktop) kopyalar.
 */
function buildDesktopExe(options = {}) {
  const projectRoot = path.resolve(options.projectRoot || path.join(__dirname, '..'));
  const desktopDir = resolveDesktopDir(options.desktopDir);
  const exeName = options.exeName || EXE_FILE_NAME;
  const cscPath = options.cscPath || findCscCompiler();

  const buildTempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tubitak1001-exe-build-'));
  const csFilePath = path.join(buildTempDir, 'Launcher.cs');
  const icoFilePath = path.join(buildTempDir, 'app.ico');
  const compiledExePath = path.join(buildTempDir, exeName);

  try {
    const csSource = generateLauncherCSharpSource({
      defaultAppRoot: projectRoot,
      defaultNodeExe: options.nodeExe || process.execPath,
      defaultPort: options.defaultPort || 3000
    });
    const iconBuffer = createAppIconBuffer();

    fs.writeFileSync(csFilePath, csSource, 'utf8');
    fs.writeFileSync(icoFilePath, iconBuffer);

    execFileSync(
      cscPath,
      [
        '/nologo',
        '/target:winexe',
        '/optimize+',
        `/out:${compiledExePath}`,
        `/win32icon:${icoFilePath}`,
        '/r:System.dll',
        '/r:System.Windows.Forms.dll',
        csFilePath
      ],
      {
        windowsHide: true,
        stdio: 'pipe'
      }
    );

    if (!verifyPeExecutable(compiledExePath)) {
      throw new Error('Derlenen .exe dosyası geçerli bir Windows PE yürütülebilir dosyası değil.');
    }

    const projectExePath = path.join(projectRoot, exeName);
    fs.copyFileSync(compiledExePath, projectExePath);

    fs.mkdirSync(desktopDir, { recursive: true });
    const desktopExePath = path.join(desktopDir, exeName);
    fs.copyFileSync(compiledExePath, desktopExePath);

    const desktopStat = fs.statSync(desktopExePath);

    return {
      ok: true,
      exeName,
      desktopDir,
      desktopExePath,
      projectExePath,
      cscPath,
      sizeBytes: desktopStat.size,
      isValidPe: verifyPeExecutable(desktopExePath)
    };
  } finally {
    try {
      fs.rmSync(buildTempDir, { recursive: true, force: true });
    } catch (_) {
      // ignore temp cleanup errors
    }
  }
}

if (require.main === module) {
  try {
    const result = buildDesktopExe();
    console.log(JSON.stringify(result, null, 2));
  } catch (err) {
    console.error('EXE oluşturma hatası:', err.message);
    process.exit(1);
  }
}

module.exports = {
  EXE_FILE_NAME,
  findCscCompiler,
  resolveDesktopDir,
  createAppIconBuffer,
  generateLauncherCSharpSource,
  verifyPeExecutable,
  buildDesktopExe
};
