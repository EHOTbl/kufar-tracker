// Kufar Дом Трекер / Kufar Участки Трекер — десктопный лаунчер (Windows, .NET Framework 4, C# 5).
// Запускает локальный движок Node.js без консольного окна, открывает трекер
// в отдельном окне (Edge/Chrome в режиме --app), живёт в трее, умеет автозагрузку.
// Профиль задаётся при сборке: /define:LAND — участки (KufarUchastki.exe), иначе дома (KufarTracker.exe).
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

#if LAND
[assembly: AssemblyTitle("Kufar Участки Трекер")]
[assembly: AssemblyProduct("Kufar Участки Трекер")]
[assembly: AssemblyDescription("Локальный трекер цен на земельные участки с Kufar и Realt.by")]
[assembly: AssemblyCompany("Kufar Участки Трекер")]
#else
[assembly: AssemblyTitle("Kufar Дом Трекер")]
[assembly: AssemblyProduct("Kufar Дом Трекер")]
[assembly: AssemblyDescription("Локальный трекер цен на дома, дачи и коттеджи с Kufar")]
[assembly: AssemblyCompany("Kufar Дом Трекер")]
#endif
[assembly: AssemblyVersion("1.0.0.0")]
[assembly: AssemblyFileVersion("1.0.0.0")]
[assembly: ComVisible(false)]

namespace KufarTrackerDesktop
{
    internal static class Program
    {
#if LAND
        private const string MutexName = "Local\\KufarUchastkiDesktop_v1";
        private const string ShowEventName = "Local\\KufarUchastkiDesktop_Show_v1";
        internal const string ExitEventName = "Local\\KufarUchastkiDesktop_Exit_v1";
        private const string LaunchErrorTitle = "Kufar Участки Трекер";
#else
        private const string MutexName = "Local\\KufarTrackerDesktop_v1";
        private const string ShowEventName = "Local\\KufarTrackerDesktop_Show_v1";
        internal const string ExitEventName = "Local\\KufarTrackerDesktop_Exit_v1";
        private const string LaunchErrorTitle = "Kufar Дом Трекер";
#endif

        [STAThread]
        private static void Main(string[] args)
        {
            // KufarTracker.exe --exit — попросить уже запущенный трекер завершиться
            if (HasFlag(args, "--exit"))
            {
                try
                {
                    using (EventWaitHandle ev = EventWaitHandle.OpenExisting(ExitEventName))
                    {
                        ev.Set();
                    }
                }
                catch
                {
                    // трекер не запущен
                }
                return;
            }

            // Служебные команды для скриптов и проверки (без запуска приложения):
            //   --autostart-on / --autostart-off — включить/выключить автозагрузку
            //   --create-shortcut — создать ярлык на рабочем столе
            if (HasFlag(args, "--autostart-on") || HasFlag(args, "--autostart-off"))
            {
                try
                {
                    ShellIntegration.SetAutostart(Application.ExecutablePath, HasFlag(args, "--autostart-on"));
                }
                catch
                {
                    Environment.ExitCode = 1;
                }
                return;
            }
            if (HasFlag(args, "--create-shortcut"))
            {
                try
                {
                    string dir = TrayContext.ResolveAppDir(Application.ExecutablePath);
                    ShellIntegration.CreateDesktopShortcut(Application.ExecutablePath, dir);
                }
                catch
                {
                    Environment.ExitCode = 1;
                }
                return;
            }

            bool startHidden = HasFlag(args, "--autostart") || HasFlag(args, "--minimized") || HasFlag(args, "--hidden");
            bool createdNew;
            using (Mutex mutex = new Mutex(true, MutexName, out createdNew))
            {
                if (!createdNew)
                {
                    // Приложение уже запущено (возможно, висит в трее) — просим его показать окно
                    try
                    {
                        using (EventWaitHandle ev = EventWaitHandle.OpenExisting(ShowEventName))
                        {
                            ev.Set();
                        }
                    }
                    catch
                    {
                        // уже запущенный экземпляр ещё не успел создать событие
                    }
                    return;
                }

                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                try
                {
                    using (TrayContext ctx = new TrayContext(startHidden, ShowEventName))
                    {
                        Application.Run(ctx);
                    }
                }
                catch (Exception ex)
                {
                    MessageBox.Show(
                        "Не удалось запустить " + LaunchErrorTitle + ".\n\n" + ex.Message,
                        LaunchErrorTitle,
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Error);
                }
            }
        }

        private static bool HasFlag(string[] args, string flag)
        {
            foreach (string a in args)
            {
                if (string.Equals(a, flag, StringComparison.OrdinalIgnoreCase)) return true;
            }
            return false;
        }
    }

    internal sealed class TrayContext : ApplicationContext
    {
#if LAND
        private const string AppTitle = "Kufar Участки Трекер";
        private const int BasePort = 3790;
        private const string DataFolderName = "data-land";
        private const string BrowserProfileRoot = "KufarTrackerLand";
        private const string ExeName = "KufarUchastki.exe";
        private const string LogRelPath = "data-land\\desktop.log";
#else
        private const string AppTitle = "Kufar Дом Трекер";
        private const int BasePort = 3789;
        private const string DataFolderName = "data";
        private const string BrowserProfileRoot = "KufarTracker";
        private const string ExeName = "KufarTracker.exe";
        private const string LogRelPath = "data\\desktop.log";
#endif
        private const int MaxFailures = 3;

        private readonly string exePath;
        private readonly string appDir;
        private readonly string dataDir;
        private readonly string logPath;
        private readonly string nodePath;
        private readonly string cliPath;
        private readonly string profileDir;
        private readonly bool startHidden;
        private readonly object logLock = new object();

        private NotifyIcon tray;
        private ContextMenuStrip menu;
        private ToolStripMenuItem autostartItem;
        private System.Windows.Forms.Timer pollTimer;
        private System.Windows.Forms.Timer restartTimer;
        private SynchronizationContext uiContext;
        private EventWaitHandle showEvent;
        private EventWaitHandle exitEvent;

        private Process nodeProc;
        private Process browserProc;
        private string token = "";
        private string baseUrl = "";
        private int port;
        private int browserPort;
        private string browserPath;
        private volatile bool engineReady;
        private volatile bool exiting;
        private int showRequest;   // второй экземпляр просит показать окно
        private int autoOpen;      // открыть окно, как только движок будет готов
        private DateTime lastStartingHint = DateTime.MinValue;
        private int consecutiveFailures;

        public TrayContext(bool startHidden, string showEventName)
        {
            this.startHidden = startHidden;
            exePath = Application.ExecutablePath;
            appDir = ResolveAppDir(exePath);
            dataDir = Path.Combine(appDir, DataFolderName);
            Directory.CreateDirectory(dataDir);
            logPath = Path.Combine(dataDir, "desktop.log");
            cliPath = Path.Combine(appDir, "src", "cli.js");
            nodePath = FindNode();
            profileDir = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                BrowserProfileRoot,
                "browser-profile");

            StartTray();

            // Если автозагрузка включена, а папку с приложением перенесли — обновляем путь
            try
            {
                if (ShellIntegration.IsAutostartEnabled()) ShellIntegration.SetAutostart(exePath, true);
            }
            catch { }
            autostartItem.Checked = ShellIntegration.IsAutostartEnabled();

            try
            {
                showEvent = new EventWaitHandle(false, EventResetMode.AutoReset, showEventName);
            }
            catch
            {
                showEvent = null;
            }
            try
            {
                exitEvent = new EventWaitHandle(false, EventResetMode.AutoReset, Program.ExitEventName);
            }
            catch
            {
                exitEvent = null;
            }
            if (showEvent != null || exitEvent != null)
            {
                Thread listener = new Thread(ShowListenerLoop);
                listener.IsBackground = true;
                listener.Name = "ShowListener";
                listener.Start();
            }

            autoOpen = startHidden ? 0 : 1;
            StartEngine();

            if (startHidden)
            {
                ShowBalloon("Трекер запущен и работает в фоне. Двойной щелчок по значку откроет окно.", 3500);
            }
        }

        // ------------------------------------------------------------------
        // Пути и окружение
        // ------------------------------------------------------------------

        internal static string ResolveAppDir(string exeFile)
        {
            string dir = Path.GetDirectoryName(exeFile);
            if (File.Exists(Path.Combine(dir, "src", "cli.js"))) return dir;
            string parent = Path.GetDirectoryName(dir);
            if (!string.IsNullOrEmpty(parent) && File.Exists(Path.Combine(parent, "src", "cli.js"))) return parent;
            throw new InvalidOperationException(
                "Не найдены файлы трекера (папка src). Положите " + ExeName + " в папку kufar-tracker рядом с папками src, public и " + DataFolderName + ".");
        }

        private string FindNode()
        {
            List<string> candidates = new List<string>();
            string envNode = Environment.GetEnvironmentVariable("KUFAR_NODE");
            if (!string.IsNullOrEmpty(envNode)) candidates.Add(envNode);
            // Сначала ищем встроенный Node рядом с приложением, затем системный
            candidates.Add(Path.Combine(appDir, "runtime", "node.exe"));
            candidates.Add(Path.Combine(appDir, "node.exe"));
            candidates.Add(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "nodejs", "node.exe"));
            candidates.Add(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "nodejs", "node.exe"));
            string pathVar = Environment.GetEnvironmentVariable("PATH") ?? "";
            foreach (string part in pathVar.Split(';'))
            {
                string d = part.Trim().Trim('"');
                if (d.Length == 0) continue;
                try { candidates.Add(Path.Combine(d, "node.exe")); }
                catch { }
            }
            foreach (string c in candidates)
            {
                try
                {
                    if (File.Exists(c)) return c;
                }
                catch { }
            }
            throw new InvalidOperationException(
                "Не найден node.exe. Установите Node.js (версия 22.5 или новее) с сайта nodejs.org или положите node.exe в папку runtime рядом с приложением.");
        }

        private static string FindBrowser()
        {
            List<string> list = new List<string>();
            string pf = Environment.GetEnvironmentVariable("ProgramFiles") ?? "";
            string pf86 = Environment.GetEnvironmentVariable("ProgramFiles(x86)") ?? "";
            string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            string[] rels = new string[]
            {
                @"Microsoft\Edge\Application\msedge.exe",
                @"Google\Chrome\Application\chrome.exe",
                @"Chromium\Application\chrome.exe",
                @"BraveSoftware\Brave-Browser\Application\brave.exe",
            };
            foreach (string rel in rels)
            {
                if (pf86.Length > 0) list.Add(Path.Combine(pf86, rel));
                if (pf.Length > 0) list.Add(Path.Combine(pf, rel));
                if (local.Length > 0) list.Add(Path.Combine(local, rel));
            }
            foreach (string p in list)
            {
                try
                {
                    if (File.Exists(p)) return p;
                }
                catch { }
            }
            return null;
        }

        private static int PickFreePort(int start)
        {
            for (int p = start; p < start + 40; p++)
            {
                TcpListener listener = null;
                try
                {
                    listener = new TcpListener(IPAddress.Loopback, p);
                    listener.ExclusiveAddressUse = true;
                    listener.Start();
                    listener.Stop();
                    return p;
                }
                catch
                {
                    try
                    {
                        if (listener != null) listener.Stop();
                    }
                    catch { }
                }
            }
            return start;
        }

        // ------------------------------------------------------------------
        // Трей и меню
        // ------------------------------------------------------------------

        private void StartTray()
        {
            tray = new NotifyIcon();
            try
            {
                tray.Icon = Icon.ExtractAssociatedIcon(exePath);
            }
            catch
            {
                tray.Icon = SystemIcons.Application;
            }
            tray.Text = AppTitle;

            menu = new ContextMenuStrip();

            ToolStripMenuItem openItem = new ToolStripMenuItem("Открыть трекер");
            openItem.Font = new Font(openItem.Font, FontStyle.Bold);
            openItem.Click += delegate { RequestOpen(true); };
            menu.Items.Add(openItem);

            ToolStripMenuItem scanItem = new ToolStripMenuItem("Сканировать сейчас");
            scanItem.Click += delegate { TriggerScan(); };
            menu.Items.Add(scanItem);

            ToolStripMenuItem restartItem = new ToolStripMenuItem("Перезапустить трекер");
            restartItem.Click += delegate { RestartEngine(); };
            menu.Items.Add(restartItem);

            ToolStripMenuItem browserItem = new ToolStripMenuItem("Открыть в браузере");
            browserItem.Click += delegate { OpenInDefaultBrowser(); };
            menu.Items.Add(browserItem);

            menu.Items.Add(new ToolStripSeparator());

            autostartItem = new ToolStripMenuItem("Автозагрузка");
            autostartItem.Click += delegate { ToggleAutostart(); };
            menu.Items.Add(autostartItem);

            ToolStripMenuItem shortcutItem = new ToolStripMenuItem("Создать ярлык на рабочем столе");
            shortcutItem.Click += delegate { CreateDesktopShortcut(); };
            menu.Items.Add(shortcutItem);

            ToolStripMenuItem folderItem = new ToolStripMenuItem("Открыть папку с данными");
            folderItem.Click += delegate { OpenDataFolder(); };
            menu.Items.Add(folderItem);

            menu.Items.Add(new ToolStripSeparator());

            ToolStripMenuItem exitItem = new ToolStripMenuItem("Выход");
            exitItem.Click += delegate { ExitApp(); };
            menu.Items.Add(exitItem);

            tray.ContextMenuStrip = menu;
            tray.DoubleClick += delegate { RequestOpen(true); };
            tray.Visible = true;

            SynchronizationContext.SetSynchronizationContext(new WindowsFormsSynchronizationContext());
            uiContext = SynchronizationContext.Current;

            pollTimer = new System.Windows.Forms.Timer();
            pollTimer.Interval = 200;
            pollTimer.Tick += delegate
            {
                // только запросы от второго экземпляра; автооткрытие после старта движка
                // выполняет WaitUntilReady, поэтому уведомления не ставятся в очередь
                if (Interlocked.Exchange(ref showRequest, 0) == 1) RequestOpen(false);
            };
            pollTimer.Start();

            restartTimer = new System.Windows.Forms.Timer();
            restartTimer.Interval = 2500;
            restartTimer.Tick += delegate
            {
                restartTimer.Stop();
                if (!exiting) StartEngine();
            };
        }

        private void UI(Action action)
        {
            SynchronizationContext ctx = uiContext;
            if (ctx != null)
            {
                try
                {
                    ctx.Post(delegate
                    {
                        try { action(); }
                        catch { }
                    }, null);
                    return;
                }
                catch { }
            }
            try { action(); }
            catch { }
        }

        private void ShowBalloon(string text, int timeoutMs)
        {
            UI(delegate
            {
                try
                {
                    if (tray != null && tray.Visible)
                    {
                        tray.ShowBalloonTip(timeoutMs, AppTitle, text, ToolTipIcon.Info);
                    }
                }
                catch { }
            });
        }

        // ------------------------------------------------------------------
        // Второй экземпляр → показать окно
        // ------------------------------------------------------------------

        private void ShowListenerLoop()
        {
            List<WaitHandle> list = new List<WaitHandle>();
            int showIndex = -1;
            int exitIndex = -1;
            if (showEvent != null)
            {
                showIndex = list.Count;
                list.Add(showEvent);
            }
            if (exitEvent != null)
            {
                exitIndex = list.Count;
                list.Add(exitEvent);
            }
            if (list.Count == 0) return;
            WaitHandle[] handles = list.ToArray();

            while (!exiting)
            {
                int idx;
                try
                {
                    idx = WaitHandle.WaitAny(handles, 500);
                }
                catch
                {
                    break;
                }
                if (idx == WaitHandle.WaitTimeout) continue;
                if (exiting) break;
                if (idx == showIndex)
                {
                    Interlocked.Exchange(ref showRequest, 1);
                }
                else if (idx == exitIndex)
                {
                    Log("Получена команда завершения (--exit).");
                    UI(delegate { ExitApp(); });
                    break;
                }
            }
        }

        // ------------------------------------------------------------------
        // Окно трекера
        // ------------------------------------------------------------------

        private void RequestOpen(bool byUser)
        {
            if (exiting) return;
            if (engineReady)
            {
                OpenWindow();
                return;
            }
            Interlocked.Exchange(ref autoOpen, 1);
            if (!byUser) return;
            if (consecutiveFailures > MaxFailures)
            {
                // движок так и не поднялся — пробуем ещё раз по запросу пользователя
                Interlocked.Exchange(ref consecutiveFailures, 0);
                StartEngine();
            }
            // подсказку показываем не чаще раза в 6 секунд, чтобы не плодить уведомления
            if ((DateTime.UtcNow - lastStartingHint).TotalSeconds > 6)
            {
                lastStartingHint = DateTime.UtcNow;
                ShowBalloon("Трекер ещё запускается — окно откроется автоматически.", 2500);
            }
        }

        private void OpenWindow()
        {
            if (exiting || !engineReady) return;
            if (browserProc != null)
            {
                try
                {
                    if (!browserProc.HasExited && browserPort == port)
                    {
                        // окно уже открыто — выводим его на передний план
                        Microsoft.VisualBasic.Interaction.AppActivate(browserProc.Id);
                        return;
                    }
                }
                catch { }
            }
            if (browserPath == null) browserPath = FindBrowser();
            if (browserPath != null)
            {
                try
                {
                    Directory.CreateDirectory(profileDir);
                    // Отдельный профиль браузера: окно трекера не смешивается с окнами пользователя,
                    // а закрытие окна завершает только процесс трекера.
                    string args = "--app=\"" + baseUrl + "\"" +
                        " --user-data-dir=\"" + profileDir + "\"" +
                        " --window-size=1280,900" +
                        " --no-first-run --no-default-browser-check --disable-background-mode" +
                        " --disable-sync --disable-features=Translate,msEdgeTranslate,msEdgeFirstRunExperience";
                    ProcessStartInfo psi = new ProcessStartInfo(browserPath, args);
                    psi.UseShellExecute = false;
                    Process p = Process.Start(psi);
                    if (p != null)
                    {
                        browserProc = p;
                        browserPort = port;
                        p.EnableRaisingEvents = true;
                        p.Exited += OnBrowserExited;
                        Log("Окно открыто (" + Path.GetFileName(browserPath) + ", порт " + port + ").");
                        return;
                    }
                }
                catch (Exception ex)
                {
                    Log("[browser] " + ex.Message);
                }
            }
            OpenInDefaultBrowser();
        }

        private void OpenInDefaultBrowser()
        {
            if (!engineReady)
            {
                Interlocked.Exchange(ref autoOpen, 1);
                ShowBalloon("Трекер ещё запускается — попробуйте через пару секунд.", 2500);
                return;
            }
            try
            {
                Process.Start(baseUrl);
            }
            catch (Exception ex)
            {
                UI(delegate
                {
                    MessageBox.Show(
                        "Не удалось открыть браузер: " + ex.Message,
                        AppTitle,
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Warning);
                });
            }
        }

        private void OnBrowserExited(object sender, EventArgs e)
        {
            Process p = sender as Process;
            if (p != null && !ReferenceEquals(p, browserProc)) return;
            browserProc = null;
            if (exiting) return;
            Log("Окно закрыто — работаем в трее.");
            ShowBalloon("Окно закрыто, трекер продолжает работать в трее. Двойной щелчок по значку откроет его снова.", 3500);
        }

        // ------------------------------------------------------------------
        // Движок Node.js
        // ------------------------------------------------------------------

        private void RestartEngine()
        {
            if (exiting) return;
            Interlocked.Exchange(ref consecutiveFailures, 0);
            try { if (restartTimer != null) restartTimer.Stop(); } catch { }
            ShowBalloon("Перезапускаю трекер…", 2500);
            ThreadPool.QueueUserWorkItem(delegate
            {
                try
                {
                    RequestEngineShutdown();
                }
                catch { }

                try
                {
                    Process p = nodeProc;
                    if (p != null && !p.HasExited)
                    {
                        try { p.Kill(); } catch { }
                    }
                }
                catch { }

                UI(delegate
                {
                    try
                    {
                        if (exiting) return;
                        Interlocked.Exchange(ref consecutiveFailures, 0);
                        if (nodeProc == null || nodeProc.HasExited) StartEngine();
                    }
                    catch { }
                });
            });
        }

        private void StartEngine()
        {
            if (exiting) return;
            if (nodeProc != null && !nodeProc.HasExited) return;
            try
            {
                PrepareLog();
                port = PickFreePort(port > 0 ? port : BasePort);
                token = Guid.NewGuid().ToString("N");
                baseUrl = "http://127.0.0.1:" + port + "/";
                engineReady = false;

                ProcessStartInfo psi = new ProcessStartInfo();
                psi.FileName = nodePath;
                psi.Arguments = "--disable-warning=ExperimentalWarning \"" + cliPath + "\" serve";
                psi.WorkingDirectory = appDir;
                psi.UseShellExecute = false;
                psi.CreateNoWindow = true;
                psi.RedirectStandardOutput = true;
                psi.RedirectStandardError = true;
                psi.StandardOutputEncoding = Encoding.UTF8;
                psi.StandardErrorEncoding = Encoding.UTF8;
                psi.EnvironmentVariables["PORT"] = port.ToString();
                psi.EnvironmentVariables["HOST"] = "127.0.0.1";
                psi.EnvironmentVariables["KUFAR_DESKTOP_TOKEN"] = token;
#if LAND
                psi.EnvironmentVariables["KUFAR_PROFILE"] = "land";
                psi.EnvironmentVariables["KUFAR_DATA_DIR"] = dataDir;
#endif

                Process p = new Process();
                p.StartInfo = psi;
                p.EnableRaisingEvents = true;
                p.OutputDataReceived += delegate(object s, DataReceivedEventArgs e)
                {
                    if (e.Data != null) Log(e.Data);
                };
                p.ErrorDataReceived += delegate(object s, DataReceivedEventArgs e)
                {
                    if (e.Data != null) Log("[stderr] " + e.Data);
                };
                p.Exited += OnNodeExited;
                Log("--- Запуск движка: порт " + port + ", " + nodePath + " ---");
                p.Start();
                nodeProc = p;
                p.BeginOutputReadLine();
                p.BeginErrorReadLine();

                int myPort = port;
                Thread waiter = new Thread(delegate() { WaitUntilReady(myPort, p); });
                waiter.IsBackground = true;
                waiter.Name = "EngineReady";
                waiter.Start();
            }
            catch (Exception ex)
            {
                Log("[start] " + ex);
                Interlocked.Increment(ref consecutiveFailures);
                ShowBalloon("Не удалось запустить движок трекера: " + ex.Message + " Подробности — в " + LogRelPath + ".", 5000);
            }
        }

        private void WaitUntilReady(int myPort, Process proc)
        {
            bool ok = WaitForServer(myPort, proc, 30000);
            if (exiting) return;
            if (ok)
            {
                Interlocked.Exchange(ref consecutiveFailures, 0);
                if (!ReferenceEquals(proc, nodeProc)) return;
                Log("Движок готов: " + baseUrl);
                int readyPort = myPort;
                UI(delegate
                {
                    if (exiting || !ReferenceEquals(proc, nodeProc)) return;
                    // Если окно было открыто на старом порту (после перезапуска движка) — открываем новое
                    bool reopen = false;
                    try
                    {
                        if (browserProc != null && !browserProc.HasExited && browserPort != readyPort)
                        {
                            reopen = true;
                            browserProc.Kill();
                        }
                    }
                    catch { }
                    engineReady = true;
                    bool wantOpen = Interlocked.Exchange(ref autoOpen, 0) == 1;
                    if (wantOpen || reopen) OpenWindow();
                });
            }
            else if (!exiting && proc != null)
            {
                try
                {
                    if (!proc.HasExited)
                    {
                        Log("Движок не ответил за 30 с — перезапускаю.");
                        proc.Kill();
                    }
                }
                catch { }
            }
        }

        private static bool WaitForServer(int portNum, Process proc, int timeoutMs)
        {
            Stopwatch sw = Stopwatch.StartNew();
            while (sw.ElapsedMilliseconds < timeoutMs)
            {
                if (proc.HasExited) return false;
                try
                {
                    HttpWebRequest req = (HttpWebRequest)WebRequest.Create("http://127.0.0.1:" + portNum + "/api/state");
                    req.Proxy = null;
                    req.Timeout = 1500;
                    req.ReadWriteTimeout = 1500;
                    req.KeepAlive = false;
                    using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
                    {
                        if ((int)resp.StatusCode == 200) return true;
                    }
                }
                catch { }
                Thread.Sleep(250);
            }
            return false;
        }

        private void OnNodeExited(object sender, EventArgs e)
        {
            if (exiting) return;
            Process p = sender as Process;
            if (p != null && !ReferenceEquals(p, nodeProc)) return;
            engineReady = false;
            int failures = Interlocked.Increment(ref consecutiveFailures);
            Log("Движок остановился (сбой №" + failures + ").");
            UI(delegate
            {
                if (exiting) return;
                if (failures <= MaxFailures)
                {
                    ShowBalloon("Движок трекера остановился. Перезапускаю… Подробности — в " + LogRelPath + ".", 4000);
                    restartTimer.Stop();
                    restartTimer.Start();
                }
                else
                {
                    ShowBalloon("Движок трекера не запускается. Подробности — в " + LogRelPath + ". Закройте и запустите приложение заново.", 6000);
                }
            });
        }

        private bool RequestEngineShutdown()
        {
            HttpWebRequest req = (HttpWebRequest)WebRequest.Create(baseUrl + "api/desktop/shutdown");
            req.Method = "POST";
            req.Proxy = null;
            req.Timeout = 2000;
            req.ReadWriteTimeout = 2000;
            req.KeepAlive = false;
            req.ContentLength = 0;
            req.Headers["X-Desktop-Token"] = token;
            using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
            {
                return (int)resp.StatusCode == 200;
            }
        }

        private void TriggerScan()
        {
            ThreadPool.QueueUserWorkItem(delegate
            {
                if (exiting) return;
                if (!engineReady)
                {
                    ShowBalloon("Трекер ещё запускается — попробуйте через пару секунд.", 2500);
                    return;
                }
                try
                {
                    string resp = HttpPost(baseUrl + "api/scan", "", null);
                    if (resp.IndexOf("\"busy\":true", StringComparison.Ordinal) >= 0)
                    {
                        ShowBalloon("Сканирование уже идёт — дождитесь окончания.", 3000);
                    }
                    else
                    {
                        ShowBalloon("Сканирование запущено. Результат появится в трекере.", 3000);
                    }
                }
                catch (Exception ex)
                {
                    Log("[scan] " + ex.Message);
                    ShowBalloon("Не удалось запустить сканирование: " + ex.Message, 4000);
                }
            });
        }

        private static string HttpPost(string fullUrl, string body, string tokenHeader)
        {
            HttpWebRequest req = (HttpWebRequest)WebRequest.Create(fullUrl);
            req.Method = "POST";
            req.Proxy = null;
            req.Timeout = 5000;
            req.ReadWriteTimeout = 5000;
            req.KeepAlive = false;
            req.ContentType = "application/json; charset=utf-8";
            if (tokenHeader != null) req.Headers["X-Desktop-Token"] = tokenHeader;
            byte[] data = Encoding.UTF8.GetBytes(body ?? "");
            req.ContentLength = data.Length;
            using (Stream s = req.GetRequestStream()) s.Write(data, 0, data.Length);
            using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
            using (StreamReader sr = new StreamReader(resp.GetResponseStream(), Encoding.UTF8))
            {
                return sr.ReadToEnd();
            }
        }

        // ------------------------------------------------------------------
        // Автозагрузка, ярлык, папка с данными
        // ------------------------------------------------------------------

        private void ToggleAutostart()
        {
            try
            {
                bool next = !ShellIntegration.IsAutostartEnabled();
                ShellIntegration.SetAutostart(exePath, next);
                autostartItem.Checked = next;
                ShowBalloon(
                    next
                        ? "Автозагрузка включена: трекер будет запускаться при входе в Windows и работать в трее."
                        : "Автозагрузка выключена.",
                    3500);
            }
            catch (Exception ex)
            {
                autostartItem.Checked = ShellIntegration.IsAutostartEnabled();
                ShowBalloon("Не удалось изменить автозагрузку: " + ex.Message, 4000);
            }
        }

        private void CreateDesktopShortcut()
        {
            try
            {
                ShellIntegration.CreateDesktopShortcut(exePath, appDir);
                ShowBalloon("Ярлык «" + AppTitle + "» создан на рабочем столе.", 3500);
            }
            catch (Exception ex)
            {
                Log("[shortcut] " + ex.Message);
                ShowBalloon("Не удалось создать ярлык: " + ex.Message, 4500);
            }
        }

        private void OpenDataFolder()
        {
            try
            {
                Process.Start("explorer.exe", "\"" + dataDir + "\"");
            }
            catch (Exception ex)
            {
                ShowBalloon("Не удалось открыть папку: " + ex.Message, 3500);
            }
        }

        // ------------------------------------------------------------------
        // Журнал
        // ------------------------------------------------------------------

        private void PrepareLog()
        {
            try
            {
                FileInfo fi = new FileInfo(logPath);
                if (fi.Exists && fi.Length > 1024 * 1024) fi.Delete();
            }
            catch { }
        }

        private void Log(string line)
        {
            try
            {
                lock (logLock)
                {
                    File.AppendAllText(
                        logPath,
                        DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + "  " + line + Environment.NewLine,
                        new UTF8Encoding(false));
                }
            }
            catch { }
        }

        // ------------------------------------------------------------------
        // Выход
        // ------------------------------------------------------------------

        private void ExitApp()
        {
            if (exiting) return;
            exiting = true;
            try { if (pollTimer != null) pollTimer.Stop(); }
            catch { }
            try { if (restartTimer != null) restartTimer.Stop(); }
            catch { }
            try { if (tray != null) tray.Visible = false; }
            catch { }

            // Закрываем окно трекера (отдельный профиль браузера, обычный браузер не затрагивается)
            try
            {
                Process bp = browserProc;
                if (bp != null && !bp.HasExited)
                {
                    try { bp.CloseMainWindow(); }
                    catch { }
                    if (!bp.WaitForExit(1500))
                    {
                        try { bp.Kill(); }
                        catch { }
                    }
                }
            }
            catch { }

            // Аккуратно останавливаем движок: он сожмёт журнал WAL и закроет базу
            try
            {
                Process np = nodeProc;
                if (np != null && !np.HasExited)
                {
                    bool asked = false;
                    try { asked = RequestEngineShutdown(); }
                    catch { }
                    if (!asked || !np.WaitForExit(4000))
                    {
                        try
                        {
                            if (!np.HasExited) np.Kill();
                        }
                        catch { }
                    }
                }
            }
            catch { }
            Log("--- Приложение остановлено ---");

            try { if (showEvent != null) showEvent.Set(); }
            catch { }
            try { if (tray != null) tray.Dispose(); }
            catch { }
            try { if (menu != null) menu.Dispose(); }
            catch { }
            ExitThread();
        }
    }

    /// <summary>Интеграция с Windows: автозагрузка (реестр HKCU\...\Run) и ярлык на рабочем столе.</summary>
    internal static class ShellIntegration
    {
        private const string RunKeyPath = @"Software\Microsoft\Windows\CurrentVersion\Run";
#if LAND
        private const string RunValueName = "KufarTrackerLand";
        private const string ShortcutName = "Kufar Участки Трекер.lnk";
        private const string ShortcutDescription = "Kufar Участки Трекер — история цен на земельные участки";
#else
        private const string RunValueName = "KufarTracker";
        private const string ShortcutName = "Kufar Дом Трекер.lnk";
        private const string ShortcutDescription = "Kufar Дом Трекер — история цен на дома, дачи и коттеджи";
#endif

        public static bool IsAutostartEnabled()
        {
            try
            {
                using (RegistryKey k = Registry.CurrentUser.OpenSubKey(RunKeyPath, false))
                {
                    if (k == null) return false;
                    object v = k.GetValue(RunValueName);
                    return v != null && v.ToString().Trim().Length > 0;
                }
            }
            catch
            {
                return false;
            }
        }

        public static void SetAutostart(string exeFile, bool on)
        {
            using (RegistryKey k = Registry.CurrentUser.OpenSubKey(RunKeyPath, true))
            {
                if (k == null) throw new InvalidOperationException("Не удалось открыть ветку реестра автозагрузки.");
                if (on)
                {
                    k.SetValue(RunValueName, "\"" + exeFile + "\" --autostart", RegistryValueKind.String);
                }
                else
                {
                    k.DeleteValue(RunValueName, false);
                }
            }
        }

        public static string CreateDesktopShortcut(string exeFile, string appDir)
        {
            string desktop = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
            string lnk = Path.Combine(desktop, ShortcutName);
            Type shellType = Type.GetTypeFromProgID("WScript.Shell");
            if (shellType == null) throw new InvalidOperationException("WScript.Shell недоступен в системе.");
            object shell = Activator.CreateInstance(shellType);
            try
            {
                object sc = shellType.InvokeMember(
                    "CreateShortcut", BindingFlags.InvokeMethod, null, shell, new object[] { lnk });
                Type scType = sc.GetType();
                scType.InvokeMember("TargetPath", BindingFlags.SetProperty, null, sc, new object[] { exeFile });
                scType.InvokeMember("WorkingDirectory", BindingFlags.SetProperty, null, sc, new object[] { appDir });
                scType.InvokeMember("IconLocation", BindingFlags.SetProperty, null, sc, new object[] { exeFile + ",0" });
                scType.InvokeMember("Description", BindingFlags.SetProperty, null, sc,
                    new object[] { ShortcutDescription });
                scType.InvokeMember("Save", BindingFlags.InvokeMethod, null, sc, new object[0]);
            }
            finally
            {
                try { Marshal.FinalReleaseComObject(shell); }
                catch { }
            }
            return lnk;
        }
    }
}
