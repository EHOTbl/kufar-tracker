// Kufar Дом Трекер / Kufar Участки Трекер — установщик (Windows, .NET Framework 4, C# 5).
// Один файл KufarTrackerSetup.exe: внутри встроенный payload.zip (обе программы, src, public, runtime\node.exe).
// Установка для текущего пользователя (без прав администратора) в %LOCALAPPDATA%\Programs\KufarTracker.
// В папку установки копируется как uninstall.exe; удаление — через «Приложение и возможности» или uninstall.exe.
//
// Сборка: powershell -NoProfile -ExecutionPolicy Bypass -File desktop\build-installer.ps1
// (или npm run build:installer). Полный список аргументов — в README.md.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

[assembly: AssemblyTitle("Установка Kufar Трекеров")]
[assembly: AssemblyProduct("Kufar Дом Трекер · Kufar Участки Трекер")]
[assembly: AssemblyDescription("Установщик локальных трекеров цен на дома и земельные участки с Kufar и Realt.by")]
[assembly: AssemblyCompany("Kufar Трекеры")]
[assembly: AssemblyVersion("1.1.0.0")]
[assembly: AssemblyFileVersion("1.1.0.0")]
[assembly: ComVisible(false)]

namespace KufarTrackerSetup
{
    internal sealed class InstallOptions
    {
        public string Dir;
        public bool Shortcuts = true;
        public bool Autostart = false;
        public string Launch = "none"; // none | house | land | both
    }

    internal static class SetupUtil
    {
        public const string AppTitle = "Kufar Трекеры";
        public const string DisplayName = "Kufar Дом Трекер и Kufar Участки Трекер";
        public const string Version = "1.1.0";
        public const string Publisher = "Kufar Трекеры";
        public const string ExeHouse = "KufarTracker.exe";
        public const string ExeLand = "KufarUchastki.exe";
        public const string UninstallExeName = "uninstall.exe";
        public const string UninstallRegKey = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\KufarTracker";
        public const string RunRegKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
        public const string RunValueHouse = "KufarTracker";
        public const string RunValueLand = "KufarTrackerLand";
        public const string ShortcutHouse = "Kufar Дом Трекер.lnk";
        public const string ShortcutLand = "Kufar Участки Трекер.lnk";

        public static string DefaultInstallDir()
        {
            return Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "Programs",
                "KufarTracker");
        }

        /** Полный путь без завершающего слэша (кроме корня диска) */
        public static string FullDir(string dir)
        {
            string s = (dir ?? "").Trim().Trim('"');
            if (s.Length == 0) throw new InvalidOperationException("Не указана папка установки.");
            string full = Path.GetFullPath(s);
            if (full.Length > 3) full = full.TrimEnd('\\');
            return full;
        }

        public static bool IsInside(string path, string dir)
        {
            try
            {
                string full = Path.GetFullPath(path);
                string prefix = dir.TrimEnd('\\') + "\\";
                return full.StartsWith(prefix, StringComparison.OrdinalIgnoreCase);
            }
            catch
            {
                return false;
            }
        }

        // ------------------------------------------------------------------
        // Ярлыки (WScript.Shell)
        // ------------------------------------------------------------------

        public static void CreateShortcut(string lnkPath, string target, string workDir, string description)
        {
            Type shellType = Type.GetTypeFromProgID("WScript.Shell");
            if (shellType == null) throw new InvalidOperationException("WScript.Shell недоступен в системе.");
            object shell = Activator.CreateInstance(shellType);
            try
            {
                object sc = shellType.InvokeMember(
                    "CreateShortcut", BindingFlags.InvokeMethod, null, shell, new object[] { lnkPath });
                Type scType = sc.GetType();
                scType.InvokeMember("TargetPath", BindingFlags.SetProperty, null, sc, new object[] { target });
                scType.InvokeMember("WorkingDirectory", BindingFlags.SetProperty, null, sc, new object[] { workDir });
                scType.InvokeMember("IconLocation", BindingFlags.SetProperty, null, sc, new object[] { target + ",0" });
                scType.InvokeMember("Description", BindingFlags.SetProperty, null, sc, new object[] { description });
                scType.InvokeMember("Save", BindingFlags.InvokeMethod, null, sc, new object[0]);
            }
            finally
            {
                try { Marshal.FinalReleaseComObject(shell); }
                catch { }
            }
        }

        public static string GetShortcutTarget(string lnkPath)
        {
            try
            {
                Type shellType = Type.GetTypeFromProgID("WScript.Shell");
                if (shellType == null) return null;
                object shell = Activator.CreateInstance(shellType);
                try
                {
                    object sc = shellType.InvokeMember(
                        "CreateShortcut", BindingFlags.InvokeMethod, null, shell, new object[] { lnkPath });
                    object t = sc.GetType().InvokeMember("TargetPath", BindingFlags.GetProperty, null, sc, null);
                    return t == null ? null : t.ToString();
                }
                finally
                {
                    try { Marshal.FinalReleaseComObject(shell); }
                    catch { }
                }
            }
            catch
            {
                return null;
            }
        }

        public static string[] ShortcutDirs()
        {
            List<string> list = new List<string>();
            list.Add(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory));
            list.Add(Environment.GetFolderPath(Environment.SpecialFolder.Programs));
            return list.ToArray();
        }

        public static void CreateAllShortcuts(string dir)
        {
            string house = Path.Combine(dir, ExeHouse);
            string land = Path.Combine(dir, ExeLand);
            foreach (string folder in ShortcutDirs())
            {
                try
                {
                    if (string.IsNullOrEmpty(folder)) continue;
                    Directory.CreateDirectory(folder);
                    if (File.Exists(house))
                    {
                        CreateShortcut(
                            Path.Combine(folder, ShortcutHouse), house, dir,
                            "Kufar Дом Трекер — история цен на дома, дачи и коттеджи");
                    }
                    if (File.Exists(land))
                    {
                        CreateShortcut(
                            Path.Combine(folder, ShortcutLand), land, dir,
                            "Kufar Участки Трекер — история цен на земельные участки");
                    }
                }
                catch
                {
                    /* ярлык — не критично для установки */
                }
            }
        }

        public static void RemoveShortcuts(string dir)
        {
            string[] names = new string[] { ShortcutHouse, ShortcutLand };
            foreach (string folder in ShortcutDirs())
            {
                if (string.IsNullOrEmpty(folder)) continue;
                foreach (string name in names)
                {
                    string lnk = Path.Combine(folder, name);
                    try
                    {
                        if (!File.Exists(lnk)) continue;
                        string target = GetShortcutTarget(lnk);
                        if (string.IsNullOrEmpty(target) || !IsInside(target, dir)) continue;
                        File.Delete(lnk);
                    }
                    catch { }
                }
            }
        }

        // ------------------------------------------------------------------
        // Реестр: автозагрузка и запись об установке
        // ------------------------------------------------------------------

        public static void SetAutostart(string dir, bool on)
        {
            try
            {
                using (RegistryKey k = Registry.CurrentUser.OpenSubKey(RunRegKey, true))
                {
                    if (k == null) return;
                    if (on)
                    {
                        string house = Path.Combine(dir, ExeHouse);
                        string land = Path.Combine(dir, ExeLand);
                        if (File.Exists(house)) k.SetValue(RunValueHouse, "\"" + house + "\" --autostart", RegistryValueKind.String);
                        if (File.Exists(land)) k.SetValue(RunValueLand, "\"" + land + "\" --autostart", RegistryValueKind.String);
                    }
                    else
                    {
                        k.DeleteValue(RunValueHouse, false);
                        k.DeleteValue(RunValueLand, false);
                    }
                }
            }
            catch
            {
                /* автозагрузка — не критично */
            }
        }

        public static void RemoveAutostart(string dir)
        {
            try
            {
                using (RegistryKey k = Registry.CurrentUser.OpenSubKey(RunRegKey, true))
                {
                    if (k == null) return;
                    foreach (string val in new string[] { RunValueHouse, RunValueLand })
                    {
                        object v = k.GetValue(val);
                        if (v == null) continue;
                        string s = v.ToString();
                        if (s.IndexOf(dir, StringComparison.OrdinalIgnoreCase) >= 0) k.DeleteValue(val, false);
                    }
                }
            }
            catch { }
        }

        public static void WriteUninstallRegistry(string dir)
        {
            try
            {
                using (RegistryKey k = Registry.CurrentUser.CreateSubKey(UninstallRegKey))
                {
                    if (k == null) return;
                    k.SetValue("DisplayName", DisplayName);
                    k.SetValue("DisplayVersion", Version);
                    k.SetValue("Publisher", Publisher);
                    k.SetValue("InstallLocation", dir);
                    k.SetValue("DisplayIcon", Path.Combine(dir, ExeHouse) + ",0");
                    k.SetValue("UninstallString", "\"" + Path.Combine(dir, UninstallExeName) + "\" --uninstall");
                    k.SetValue("NoModify", 1, RegistryValueKind.DWord);
                    k.SetValue("NoRepair", 1, RegistryValueKind.DWord);
                    long size = 0;
                    try
                    {
                        foreach (string f in Directory.GetFiles(dir, "*", SearchOption.AllDirectories))
                        {
                            try { size += new FileInfo(f).Length; }
                            catch { }
                        }
                    }
                    catch { }
                    if (size > 0)
                    {
                        long kb = size / 1024;
                        if (kb > int.MaxValue) kb = int.MaxValue;
                        k.SetValue("EstimatedSize", (int)kb, RegistryValueKind.DWord);
                    }
                }
            }
            catch { }
        }

        public static void RemoveUninstallRegistry(string dir)
        {
            try
            {
                bool ours = true;
                using (RegistryKey k = Registry.CurrentUser.OpenSubKey(UninstallRegKey, false))
                {
                    if (k == null) return;
                    object loc = k.GetValue("InstallLocation");
                    if (loc != null && !string.IsNullOrEmpty(loc.ToString()))
                    {
                        string regDir;
                        try { regDir = FullDir(loc.ToString()); }
                        catch { regDir = ""; }
                        if (!string.Equals(regDir, dir, StringComparison.OrdinalIgnoreCase)) ours = false;
                    }
                }
                if (ours) Registry.CurrentUser.DeleteSubKeyTree(UninstallRegKey, false);
            }
            catch { }
        }

        // ------------------------------------------------------------------
        // Запуск установленных программ
        // ------------------------------------------------------------------

        public static void Launch(string dir, string which)
        {
            if (string.IsNullOrEmpty(which) || which == "none") return;
            if (which == "house" || which == "both") StartExe(Path.Combine(dir, ExeHouse), dir);
            if (which == "land" || which == "both") StartExe(Path.Combine(dir, ExeLand), dir);
        }

        private static void StartExe(string path, string dir)
        {
            try
            {
                if (!File.Exists(path)) return;
                ProcessStartInfo psi = new ProcessStartInfo(path, "");
                psi.WorkingDirectory = dir;
                psi.UseShellExecute = true;
                Process.Start(psi);
            }
            catch { }
        }
    }

    internal static class Installer
    {
        public static void Install(InstallOptions o, Action<int, string> progress)
        {
            string dir = SetupUtil.FullDir(o.Dir);
            if (dir.Length <= 3) throw new InvalidOperationException("Нельзя устанавливать в корень диска — выберите папку.");
            progress(0, "Подготовка…");
            Directory.CreateDirectory(dir);
            StopRunningFrom(dir, progress);
            ExtractPayload(dir, progress);

            // Копия установщика для удаления через «Приложения и возможности»
            string self = Application.ExecutablePath;
            string uninstallExe = Path.Combine(dir, SetupUtil.UninstallExeName);
            progress(91, "Готовлю удаление…");
            if (!string.Equals(Path.GetFullPath(self), Path.GetFullPath(uninstallExe), StringComparison.OrdinalIgnoreCase))
            {
                try { File.Copy(self, uninstallExe, true); }
                catch { /* удаление можно будет сделать и через сам установщик */ }
            }

            progress(94, "Создаю ярлыки…");
            if (o.Shortcuts) SetupUtil.CreateAllShortcuts(dir);
            if (o.Autostart) SetupUtil.SetAutostart(dir, true);
            SetupUtil.WriteUninstallRegistry(dir);
            progress(100, "Готово");
        }

        public static void Uninstall(string dir, bool deleteData, Action<int, string> progress)
        {
            dir = SetupUtil.FullDir(dir);
            if (!Directory.Exists(dir)) throw new InvalidOperationException("Папка установки не найдена: " + dir);
            progress(0, "Останавливаю программы…");
            StopRunningFrom(dir, progress);

            progress(18, "Удаляю ярлыки и записи реестра…");
            SetupUtil.RemoveShortcuts(dir);
            SetupUtil.RemoveAutostart(dir);
            SetupUtil.RemoveUninstallRegistry(dir);

            progress(32, "Удаляю файлы программ…");
            string self = Path.GetFullPath(Application.ExecutablePath);
            bool selfInside = SetupUtil.IsInside(self, dir);

            try
            {
                foreach (string file in Directory.GetFiles(dir))
                {
                    string full = Path.GetFullPath(file);
                    if (string.Equals(full, self, StringComparison.OrdinalIgnoreCase)) continue;
                    TryDeleteFile(file);
                }
                foreach (string sub in Directory.GetDirectories(dir))
                {
                    string name = Path.GetFileName(sub).ToLowerInvariant();
                    if (!deleteData && (name == "data" || name == "data-land")) continue;
                    TryDeleteDir(sub);
                }
            }
            catch (Exception ex)
            {
                throw new InvalidOperationException("Не удалось удалить часть файлов: " + ex.Message);
            }

            progress(90, "Завершаю удаление…");
            ScheduleCleanup(dir, selfInside ? self : null, deleteData);
            progress(100, "Готово");
        }

        // ------------------------------------------------------------------
        // Остановка запущенных копий из этой папки
        // ------------------------------------------------------------------

        private static bool IsProcessFromDir(Process p, string dir)
        {
            try
            {
                string f = p.MainModule.FileName;
                return !string.IsNullOrEmpty(f) && SetupUtil.IsInside(f, dir);
            }
            catch
            {
                return false;
            }
        }

        private static bool AnyRunningFromDir(string dir)
        {
            foreach (string name in new string[] { "KufarTracker", "KufarUchastki", "node" })
            {
                Process[] list;
                try { list = Process.GetProcessesByName(name); }
                catch { continue; }
                foreach (Process p in list)
                {
                    try
                    {
                        if (IsProcessFromDir(p, dir)) return true;
                    }
                    finally
                    {
                        try { p.Dispose(); }
                        catch { }
                    }
                }
            }
            return false;
        }

        private static void StopRunningFrom(string dir, Action<int, string> progress)
        {
            // Если из этой папки ничего не запущено — не трогаем работающие копии из других папок:
            // сигнал --exit у лаунчеров общий на профиль и завершил бы их тоже.
            if (!AnyRunningFromDir(dir)) return;
            // Вежливо просим запущенные трекеры завершиться
            foreach (string exe in new string[] { SetupUtil.ExeHouse, SetupUtil.ExeLand })
            {
                string path = Path.Combine(dir, exe);
                if (!File.Exists(path)) continue;
                try
                {
                    ProcessStartInfo psi = new ProcessStartInfo(path, "--exit");
                    psi.WorkingDirectory = dir;
                    psi.UseShellExecute = false;
                    psi.CreateNoWindow = true;
                    Process.Start(psi);
                }
                catch { }
            }
            Stopwatch sw = Stopwatch.StartNew();
            while (sw.ElapsedMilliseconds < 6000 && AnyRunningFromDir(dir))
            {
                progress(2, "Останавливаю запущенные трекеры…");
                Thread.Sleep(250);
            }
            if (!AnyRunningFromDir(dir)) return;
            // Если не завершились сами — завершаем только процессы из папки установки
            foreach (string name in new string[] { "KufarTracker", "KufarUchastki", "node" })
            {
                Process[] list;
                try { list = Process.GetProcessesByName(name); }
                catch { continue; }
                foreach (Process p in list)
                {
                    try
                    {
                        if (IsProcessFromDir(p, dir))
                        {
                            try { p.Kill(); p.WaitForExit(3000); }
                            catch { }
                        }
                    }
                    finally
                    {
                        try { p.Dispose(); }
                        catch { }
                    }
                }
            }
            Thread.Sleep(300);
        }

        // ------------------------------------------------------------------
        // Распаковка встроенного payload.zip
        // ------------------------------------------------------------------

        private static void ExtractPayload(string dir, Action<int, string> progress)
        {
            progress(3, "Распаковываю программы…");
            Assembly asm = Assembly.GetExecutingAssembly();
            using (Stream res = asm.GetManifestResourceStream("payload.zip"))
            {
                if (res == null) throw new InvalidOperationException("В установщике повреждён встроенный архив файлов.");
                using (ZipArchive zip = new ZipArchive(res, ZipArchiveMode.Read))
                {
                    long total = 0;
                    foreach (ZipArchiveEntry e in zip.Entries) total += e.Length;
                    if (total <= 0) total = 1;
                    long done = 0;
                    foreach (ZipArchiveEntry e in zip.Entries)
                    {
                        string rel = e.FullName.Replace('/', '\\');
                        if (rel.EndsWith("\\")) continue;
                        string dest = Path.GetFullPath(Path.Combine(dir, rel));
                        if (!SetupUtil.IsInside(dest, dir)) throw new InvalidOperationException("Некорректный путь в архиве: " + rel);
                        string parent = Path.GetDirectoryName(dest);
                        if (!string.IsNullOrEmpty(parent)) Directory.CreateDirectory(parent);
                        progress((int)(3 + done * 85 / total), "Распаковка: " + Path.GetFileName(dest));
                        using (Stream input = e.Open())
                        using (FileStream output = new FileStream(dest, FileMode.Create, FileAccess.Write, FileShare.None))
                        {
                            byte[] buf = new byte[131072];
                            int n;
                            while ((n = input.Read(buf, 0, buf.Length)) > 0)
                            {
                                output.Write(buf, 0, n);
                                done += n;
                                int pct = (int)(3 + done * 85 / total);
                                if (pct > 88) pct = 88;
                            }
                        }
                        try { File.SetLastWriteTime(dest, e.LastWriteTime.DateTime); }
                        catch { }
                    }
                }
            }
        }

        // ------------------------------------------------------------------
        // Отложенное удаление uninstall.exe и папки после выхода процесса
        // ------------------------------------------------------------------

        private static void ScheduleCleanup(string dir, string selfPath, bool deleteData)
        {
            string safeDir = dir.TrimEnd('\\');
            string args;
            if (deleteData)
            {
                // удаляем папку целиком (вместе с данными) — после выхода установщика/деинсталлятора
                args = "/c ping -n 3 127.0.0.1 >nul & ";
                if (!string.IsNullOrEmpty(selfPath)) args += "del /f /q \"" + selfPath + "\" & ";
                args += "rmdir /s /q \"" + safeDir + "\"";
            }
            else
            {
                // данные (data, data-land) остаются; удаляем только сами себя и, если папка опустела, саму папку
                // (rmdir без /s удалит папку, только если в ней не осталось файлов; при наличии data она останется)
                args = "/c ping -n 3 127.0.0.1 >nul & ";
                if (!string.IsNullOrEmpty(selfPath)) args += "del /f /q \"" + selfPath + "\" & ";
                args += "rmdir \"" + safeDir + "\"";
            }
            try
            {
                ProcessStartInfo psi = new ProcessStartInfo("cmd.exe", args);
                psi.UseShellExecute = false;
                psi.CreateNoWindow = true;
                psi.WindowStyle = ProcessWindowStyle.Hidden;
                Process.Start(psi);
            }
            catch { }
        }

        public static void TryDeleteFile(string path)
        {
            try
            {
                File.SetAttributes(path, FileAttributes.Normal);
                File.Delete(path);
            }
            catch { }
        }

        public static void TryDeleteDir(string path)
        {
            try
            {
                foreach (string f in Directory.GetFiles(path)) TryDeleteFile(f);
                foreach (string d in Directory.GetDirectories(path)) TryDeleteDir(d);
                Directory.Delete(path, false);
            }
            catch { }
        }
    }

    /// <summary>Окно установки</summary>
    internal sealed class SetupForm : Form
    {
        private TextBox txtDir;
        private Button btnBrowse;
        private CheckBox chkShortcuts;
        private CheckBox chkAutostart;
        private ComboBox cmbLaunch;
        private ProgressBar progress;
        private Label lblStatus;
        private Button btnInstall;
        private Button btnCancel;
        private bool busy;

        public SetupForm()
        {
            InitializeComponent();
        }

        private void InitializeComponent()
        {
            this.Text = SetupUtil.AppTitle + " — установка";
            this.Font = new Font("Segoe UI", 9F);
            this.FormBorderStyle = FormBorderStyle.FixedDialog;
            this.MaximizeBox = false;
            this.MinimizeBox = false;
            this.StartPosition = FormStartPosition.CenterScreen;
            this.AutoScaleMode = AutoScaleMode.Font;
            this.ClientSize = new Size(580, 492);

            Label lblTitle = new Label();
            lblTitle.Text = "Установка Kufar Трекеров";
            lblTitle.Font = new Font("Segoe UI", 14F, FontStyle.Bold);
            lblTitle.AutoSize = true;
            lblTitle.Location = new Point(22, 16);
            this.Controls.Add(lblTitle);

            Label lblSub = new Label();
            lblSub.Text = "Kufar Дом Трекер и Kufar Участки Трекер — два трекера цен с Kufar и Realt.by в одной установке.";
            lblSub.ForeColor = Color.FromArgb(90, 107, 97);
            lblSub.AutoSize = true;
            lblSub.Location = new Point(26, 52);
            this.Controls.Add(lblSub);

            Label lblDir = new Label();
            lblDir.Text = "Папка установки:";
            lblDir.AutoSize = true;
            lblDir.Location = new Point(26, 88);
            this.Controls.Add(lblDir);

            txtDir = new TextBox();
            txtDir.Location = new Point(26, 110);
            txtDir.Size = new Size(420, 23);
            txtDir.Text = SetupUtil.DefaultInstallDir();
            this.Controls.Add(txtDir);

            btnBrowse = new Button();
            btnBrowse.Text = "Обзор…";
            btnBrowse.Location = new Point(456, 108);
            btnBrowse.Size = new Size(98, 27);
            btnBrowse.Click += delegate { BrowseDir(); };
            this.Controls.Add(btnBrowse);

            Label lblNote = new Label();
            lblNote.Text = "Установка для текущего пользователя — права администратора не нужны. Node.js уже встроен.";
            lblNote.ForeColor = Color.FromArgb(90, 107, 97);
            lblNote.AutoSize = true;
            lblNote.Location = new Point(26, 144);
            this.Controls.Add(lblNote);

            chkShortcuts = new CheckBox();
            chkShortcuts.Text = "Создать ярлыки на рабочем столе и в меню «Пуск»";
            chkShortcuts.AutoSize = true;
            chkShortcuts.Checked = true;
            chkShortcuts.Location = new Point(26, 176);
            this.Controls.Add(chkShortcuts);

            chkAutostart = new CheckBox();
            chkAutostart.Text = "Запускать трекеры при входе в Windows (в трее)";
            chkAutostart.AutoSize = true;
            chkAutostart.Checked = false;
            chkAutostart.Location = new Point(26, 202);
            this.Controls.Add(chkAutostart);

            Label lblLaunch = new Label();
            lblLaunch.Text = "После установки:";
            lblLaunch.AutoSize = true;
            lblLaunch.Location = new Point(26, 238);
            this.Controls.Add(lblLaunch);

            cmbLaunch = new ComboBox();
            cmbLaunch.DropDownStyle = ComboBoxStyle.DropDownList;
            cmbLaunch.Location = new Point(152, 234);
            cmbLaunch.Size = new Size(250, 23);
            cmbLaunch.Items.Add("Оба трекера");
            cmbLaunch.Items.Add("Только Kufar Дом Трекер");
            cmbLaunch.Items.Add("Только Kufar Участки Трекер");
            cmbLaunch.Items.Add("Не запускать");
            cmbLaunch.SelectedIndex = 0;
            this.Controls.Add(cmbLaunch);

            Label lblInfo = new Label();
            lblInfo.Text =
                "Обе программы используют общий движок и могут работать одновременно. В шапке каждой есть переключатель «Дома ↔ Участки».\r\n\r\n" +
                "История цен хранится в папках data и data-land внутри папки установки. Удалить программы можно в «Параметры → Приложения» " +
                "(uninstall.exe) — при удалении данные сохраняются, если не отметить их удаление.";
            lblInfo.ForeColor = Color.FromArgb(90, 107, 97);
            lblInfo.AutoSize = true;
            lblInfo.MaximumSize = new Size(528, 0);
            lblInfo.Location = new Point(26, 274);
            this.Controls.Add(lblInfo);

            progress = new ProgressBar();
            progress.Location = new Point(26, 380);
            progress.Size = new Size(528, 18);
            progress.Style = ProgressBarStyle.Continuous;
            progress.Minimum = 0;
            progress.Maximum = 100;
            progress.Visible = false;
            this.Controls.Add(progress);

            lblStatus = new Label();
            lblStatus.Text = "";
            lblStatus.ForeColor = Color.FromArgb(90, 107, 97);
            lblStatus.AutoSize = true;
            lblStatus.Location = new Point(26, 404);
            this.Controls.Add(lblStatus);

            btnInstall = new Button();
            btnInstall.Text = "Установить";
            btnInstall.Location = new Point(340, 444);
            btnInstall.Size = new Size(110, 32);
            btnInstall.Click += delegate { StartInstall(); };
            this.Controls.Add(btnInstall);

            btnCancel = new Button();
            btnCancel.Text = "Отмена";
            btnCancel.Location = new Point(460, 444);
            btnCancel.Size = new Size(94, 32);
            btnCancel.Click += delegate { if (!busy) this.Close(); };
            this.Controls.Add(btnCancel);

            this.AcceptButton = btnInstall;
            this.CancelButton = btnCancel;
        }

        private void BrowseDir()
        {
            using (FolderBrowserDialog dlg = new FolderBrowserDialog())
            {
                dlg.Description = "Куда установить Kufar Трекеры";
                dlg.ShowNewFolderButton = true;
                try { dlg.SelectedPath = txtDir.Text; }
                catch { }
                if (dlg.ShowDialog(this) == DialogResult.OK && !string.IsNullOrEmpty(dlg.SelectedPath))
                {
                    txtDir.Text = dlg.SelectedPath;
                }
            }
        }

        private void UI(Action action)
        {
            if (this.IsDisposed) return;
            try { this.BeginInvoke(action); }
            catch { }
        }

        private void OnProgress(int pct, string text)
        {
            UI(delegate
            {
                if (this.IsDisposed) return;
                if (pct < 0) pct = 0;
                if (pct > 100) pct = 100;
                progress.Value = pct;
                if (!string.IsNullOrEmpty(text)) lblStatus.Text = text;
            });
        }

        private void SetBusy(bool value)
        {
            busy = value;
            txtDir.Enabled = !value;
            btnBrowse.Enabled = !value;
            chkShortcuts.Enabled = !value;
            chkAutostart.Enabled = !value;
            cmbLaunch.Enabled = !value;
            btnInstall.Enabled = !value;
            btnCancel.Enabled = !value;
            progress.Visible = true;
            if (value)
            {
                progress.Value = 0;
                lblStatus.Text = "Установка…";
            }
        }

        private void StartInstall()
        {
            string dir;
            try { dir = SetupUtil.FullDir(txtDir.Text); }
            catch (Exception ex)
            {
                MessageBox.Show(this, ex.Message, SetupUtil.AppTitle, MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return;
            }
            if (dir.Length <= 3)
            {
                MessageBox.Show(this, "Нельзя устанавливать в корень диска — выберите папку.", SetupUtil.AppTitle, MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return;
            }
            txtDir.Text = dir;
            InstallOptions o = new InstallOptions();
            o.Dir = dir;
            o.Shortcuts = chkShortcuts.Checked;
            o.Autostart = chkAutostart.Checked;
            switch (cmbLaunch.SelectedIndex)
            {
                case 0: o.Launch = "both"; break;
                case 1: o.Launch = "house"; break;
                case 2: o.Launch = "land"; break;
                default: o.Launch = "none"; break;
            }
            SetBusy(true);
            Thread t = new Thread(delegate()
            {
                try
                {
                    Installer.Install(o, OnProgress);
                    UI(delegate
                    {
                        lblStatus.Text = "Установка завершена.";
                        try { SetupUtil.Launch(o.Dir, o.Launch); }
                        catch { }
                        MessageBox.Show(
                            this,
                            "Установка завершена.\n\nПапка установки:\n" + o.Dir +
                                "\n\nЗапустить трекеры можно ярлыками на рабочем столе или в меню «Пуск».",
                            SetupUtil.AppTitle,
                            MessageBoxButtons.OK,
                            MessageBoxIcon.Information);
                        this.Close();
                    });
                }
                catch (Exception ex)
                {
                    UI(delegate
                    {
                        SetBusy(false);
                        progress.Visible = false;
                        lblStatus.Text = "";
                        MessageBox.Show(
                            this,
                            "Не удалось установить:\n" + ex.Message,
                            SetupUtil.AppTitle,
                            MessageBoxButtons.OK,
                            MessageBoxIcon.Error);
                    });
                }
            });
            t.IsBackground = true;
            t.Start();
        }
    }

    /// <summary>Окно удаления (uninstall.exe)</summary>
    internal sealed class UninstallForm : Form
    {
        private readonly string installDir;
        private CheckBox chkData;
        private ProgressBar progress;
        private Label lblStatus;
        private Button btnRemove;
        private Button btnCancel;
        private bool busy;

        public UninstallForm(string dir)
        {
            installDir = dir;
            InitializeComponent();
        }

        private void InitializeComponent()
        {
            this.Text = SetupUtil.AppTitle + " — удаление";
            this.Font = new Font("Segoe UI", 9F);
            this.FormBorderStyle = FormBorderStyle.FixedDialog;
            this.MaximizeBox = false;
            this.MinimizeBox = false;
            this.StartPosition = FormStartPosition.CenterScreen;
            this.AutoScaleMode = AutoScaleMode.Font;
            this.ClientSize = new Size(530, 340);

            Label lblTitle = new Label();
            lblTitle.Text = "Удаление Kufar Трекеров";
            lblTitle.Font = new Font("Segoe UI", 14F, FontStyle.Bold);
            lblTitle.AutoSize = true;
            lblTitle.Location = new Point(22, 16);
            this.Controls.Add(lblTitle);

            Label lblDir = new Label();
            lblDir.Text =
                "Программы будут удалены из папки:\r\n" + installDir +
                "\r\n\r\nЯрлыки на рабочем столе и в меню «Пуск», а также записи автозагрузки будут удалены.";
            lblDir.AutoSize = true;
            lblDir.MaximumSize = new Size(480, 0);
            lblDir.Location = new Point(26, 56);
            this.Controls.Add(lblDir);

            chkData = new CheckBox();
            chkData.Text = "Удалить также базы данных и историю цен (папки data и data-land)";
            chkData.AutoSize = true;
            chkData.Checked = false;
            chkData.Location = new Point(26, 170);
            this.Controls.Add(chkData);

            Label lblNote = new Label();
            lblNote.Text =
                "Если галочку не ставить, история цен, настройки и избранное сохранятся в папках data и data-land — " +
                "их можно будет использовать при следующей установке.";
            lblNote.ForeColor = Color.FromArgb(90, 107, 97);
            lblNote.AutoSize = true;
            lblNote.MaximumSize = new Size(478, 0);
            lblNote.Location = new Point(26, 198);
            this.Controls.Add(lblNote);

            progress = new ProgressBar();
            progress.Location = new Point(26, 258);
            progress.Size = new Size(478, 16);
            progress.Style = ProgressBarStyle.Continuous;
            progress.Minimum = 0;
            progress.Maximum = 100;
            progress.Visible = false;
            this.Controls.Add(progress);

            lblStatus = new Label();
            lblStatus.Text = "";
            lblStatus.ForeColor = Color.FromArgb(90, 107, 97);
            lblStatus.AutoSize = true;
            lblStatus.Location = new Point(26, 280);
            this.Controls.Add(lblStatus);

            btnRemove = new Button();
            btnRemove.Text = "Удалить";
            btnRemove.Location = new Point(320, 296);
            btnRemove.Size = new Size(96, 30);
            btnRemove.Click += delegate { StartUninstall(); };
            this.Controls.Add(btnRemove);

            btnCancel = new Button();
            btnCancel.Text = "Отмена";
            btnCancel.Location = new Point(424, 296);
            btnCancel.Size = new Size(84, 30);
            btnCancel.Click += delegate { if (!busy) this.Close(); };
            this.Controls.Add(btnCancel);

            this.AcceptButton = btnRemove;
            this.CancelButton = btnCancel;
        }

        private void UI(Action action)
        {
            if (this.IsDisposed) return;
            try { this.BeginInvoke(action); }
            catch { }
        }

        private void OnProgress(int pct, string text)
        {
            UI(delegate
            {
                if (this.IsDisposed) return;
                if (pct < 0) pct = 0;
                if (pct > 100) pct = 100;
                progress.Value = pct;
                if (!string.IsNullOrEmpty(text)) lblStatus.Text = text;
            });
        }

        private void StartUninstall()
        {
            busy = true;
            chkData.Enabled = false;
            btnRemove.Enabled = false;
            btnCancel.Enabled = false;
            progress.Visible = true;
            lblStatus.Text = "Удаление…";
            bool deleteData = chkData.Checked;
            Thread t = new Thread(delegate()
            {
                try
                {
                    Installer.Uninstall(installDir, deleteData, OnProgress);
                    UI(delegate
                    {
                        lblStatus.Text = "Удаление завершено.";
                        MessageBox.Show(
                            this,
                            deleteData
                                ? "Программы и данные удалены."
                                : "Программы удалены. История цен сохранена в папках data и data-land.",
                            SetupUtil.AppTitle,
                            MessageBoxButtons.OK,
                            MessageBoxIcon.Information);
                        this.Close();
                    });
                }
                catch (Exception ex)
                {
                    UI(delegate
                    {
                        busy = false;
                        chkData.Enabled = true;
                        btnRemove.Enabled = true;
                        btnCancel.Enabled = true;
                        progress.Visible = false;
                        lblStatus.Text = "";
                        MessageBox.Show(
                            this,
                            "Не удалось удалить:\n" + ex.Message,
                            SetupUtil.AppTitle,
                            MessageBoxButtons.OK,
                            MessageBoxIcon.Error);
                    });
                }
            });
            t.IsBackground = true;
            t.Start();
        }
    }

    internal static class Program
    {
        private const string HelpText =
            "KufarTrackerSetup.exe — установка Kufar Трекеров (дома и участки).\n\n" +
            "Аргументы командной строки:\n" +
            "  --silent              установка без окна (код выхода 0 — успех)\n" +
            "  --dir=<папка>         папка установки (по умолчанию %LOCALAPPDATA%\\Programs\\KufarTracker)\n" +
            "  --no-shortcuts        не создавать ярлыки на рабочем столе и в меню «Пуск»\n" +
            "  --autostart           добавить оба трекера в автозагрузку Windows\n" +
            "  --launch=both|house|land|none   что запустить после установки (в --silent по умолчанию none)\n\n" +
            "Удаление (uninstall.exe в папке установки):\n" +
            "  uninstall.exe                 окно удаления\n" +
            "  uninstall.exe --silent        удаление без окна (данные сохраняются)\n" +
            "  uninstall.exe --silent --delete-data   удалить также data и data-land";

        private static void LogError(string text)
        {
            try
            {
                File.AppendAllText(
                    Path.Combine(Path.GetTempPath(), "KufarTrackerSetup.log"),
                    DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + " " + text + "\r\n",
                    Encoding.UTF8);
            }
            catch { }
        }

        [STAThread]
        private static int Main(string[] args)
        {
            bool silent = false;
            bool uninstall = false;
            bool deleteData = false;
            bool dirSpecified = false;
            bool launchSpecified = false;
            InstallOptions opt = new InstallOptions();
            opt.Dir = SetupUtil.DefaultInstallDir();
            opt.Shortcuts = true;
            opt.Autostart = false;
            opt.Launch = "none";

            string exePath = Application.ExecutablePath;
            string exeName = Path.GetFileName(exePath).ToLowerInvariant();
            if (exeName.StartsWith("uninstall")) uninstall = true;

            for (int i = 0; i < args.Length; i++)
            {
                string a = args[i] ?? "";
                string lower = a.ToLowerInvariant();
                if (lower == "--uninstall") uninstall = true;
                else if (lower == "--silent" || lower == "/s") silent = true;
                else if (lower == "--delete-data") deleteData = true;
                else if (lower == "--no-shortcuts") opt.Shortcuts = false;
                else if (lower == "--autostart") opt.Autostart = true;
                else if (lower == "--dir" && i + 1 < args.Length)
                {
                    opt.Dir = args[++i];
                    dirSpecified = true;
                }
                else if (lower.StartsWith("--dir="))
                {
                    opt.Dir = a.Substring(6);
                    dirSpecified = true;
                }
                else if (lower.StartsWith("--launch="))
                {
                    opt.Launch = lower.Substring(9);
                    launchSpecified = true;
                }
                else if (lower == "--help" || lower == "-h" || lower == "/?")
                {
                    if (!silent)
                    {
                        MessageBox.Show(HelpText, SetupUtil.AppTitle, MessageBoxButtons.OK, MessageBoxIcon.Information);
                    }
                    return 0;
                }
            }
            if (opt.Launch != "both" && opt.Launch != "house" && opt.Launch != "land" && opt.Launch != "none")
            {
                opt.Launch = "none";
            }

            if (silent)
            {
                try
                {
                    if (uninstall)
                    {
                        string dir = dirSpecified ? SetupUtil.FullDir(opt.Dir) : Path.GetDirectoryName(exePath);
                        Installer.Uninstall(dir, deleteData, delegate(int p, string s) { });
                        return 0;
                    }
                    opt.Dir = SetupUtil.FullDir(opt.Dir);
                    if (opt.Dir.Length <= 3) throw new InvalidOperationException("Нельзя устанавливать в корень диска.");
                    if (!launchSpecified) opt.Launch = "none";
                    Installer.Install(opt, delegate(int p, string s) { });
                    if (opt.Launch != "none") SetupUtil.Launch(opt.Dir, opt.Launch);
                    return 0;
                }
                catch (Exception ex)
                {
                    LogError("silent " + (uninstall ? "uninstall" : "install") + " failed: " + ex);
                    return 1;
                }
            }

            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            if (uninstall)
            {
                string dir;
                try { dir = dirSpecified ? SetupUtil.FullDir(opt.Dir) : Path.GetDirectoryName(exePath); }
                catch { dir = Path.GetDirectoryName(exePath); }
                using (UninstallForm f = new UninstallForm(dir))
                {
                    Application.Run(f);
                }
            }
            else
            {
                using (SetupForm f = new SetupForm())
                {
                    Application.Run(f);
                }
            }
            return 0;
        }
    }
}
