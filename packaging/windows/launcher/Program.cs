// Pi Web.exe: a tray shell around the pi-web launcher (bin/pi-web.js) for
// Windows, the counterpart of packaging/macos/launcher.
//
//   Pi Web.exe                              this, the tray icon
//     └─ payload\node\node.exe pi-web.js    the npm package's launcher, unchanged
//          └─ next-server                   in node's own kill-on-close job (libuv)
//               └─ easytier-core.exe        phone access, when Settings turns it on
//
// Each menu item stands for a start option or a command of pi-web: what Pi Web
// itself does (phone access among it) stays in Pi Web.
//
// It runs where it was unzipped: Windows has no signed bundle to keep intact.
//
// .NET Framework 4.8 ships with Windows 10 and 11, so nothing else installs.

using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

namespace PiWeb
{
    static class Program
    {
        [STAThread]
        static void Main(string[] args)
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            var app = new TrayApp();
            if (app.Start(Array.IndexOf(args, LoginItem.Argument) >= 0)) Application.Run(app);
        }
    }

    sealed class TrayApp : ApplicationContext
    {
        public const string AppName = "Pi Web";
        const string ReleasesUrl = "https://github.com/agegr/pi-web/releases";

        readonly PiWebCommand command = new PiWebCommand(Path.Combine(Path.GetDirectoryName(Application.ExecutablePath), "payload"));
        string port = Port.Initial;
        readonly Control ui = new Control();
        readonly UpdateCheck updates = new UpdateCheck();
        Mutex single;
        NotifyIcon tray;
        ToolStripMenuItem remoteItem;
        ToolStripMenuItem portItem;
        /// Check for Updates, or once one is found, Download Pi Web <version>.
        ToolStripMenuItem updateItem;
        readonly List<ToolStripItem> remoteDetails = new List<ToolStripItem>();
        System.Windows.Forms.Timer updateTimer;
        Icon plainIcon;
        Icon badgedIcon;
        Process server;
        IntPtr job = IntPtr.Zero;
        StreamWriter log;
        string logPath;
        /// The log's last lines, for the alert when the server stops: the
        /// file cannot be read back while this app still writes it.
        readonly Queue<string> logTail = new Queue<string>();
        bool quitting;
        /// Whether the running server listens on the network: the tray menu
        /// shows this, not the stored switch, so the user can always turn off
        /// what runs.
        bool serverRemote;

        string Url { get { return "http://127.0.0.1:" + port; } }

        /// False when there is nothing to run: another copy serves the page,
        /// or the port is taken and the user chose.
        public bool Start(bool atLogin)
        {
            ui.CreateControl();

            // Opening the app again opens the page, as on macOS.
            bool first;
            single = new Mutex(true, @"Local\io.github.agegr.pi-web", out first);
            if (!first)
            {
                if (!atLogin) OpenUrl();
                return false;
            }
            LoginItem.Refresh();

            // Something already answers there: most often a Pi Web that runs
            // already (`npx @agegr/pi-web`, `pi-web`), so offer to open it.
            while (Port.InUse(port))
            {
                var choice = Dialog.Show(L.T("port.inUse.title", port), L.T("port.inUse.detail"),
                    L.T("port.inUse.open"), L.T("port.inUse.other"), L.T("button.quit"));
                if (choice != 1)
                {
                    if (choice == 0) OpenUrl();
                    return false;
                }
                var other = PortDialog.Ask(L.T("port.otherTitle"), L.T("port.otherDetail"), L.T("button.ok"),
                    Port.Suggestion(port), null);
                if (other == null) continue;
                Port.Stored = other;
                port = other;
            }

            BuildTray();
            try
            {
                StartServer(!atLogin);
            }
            catch (Exception error)
            {
                Fail(error.Message, false);
                return false;
            }
            // At login the network may not be up yet, and a failed check
            // waits a day for the next one.
            StartUpdateChecks(atLogin ? 5 * 60 * 1000 : 5000);
            return true;
        }

        // MARK: Server

        void StartServer(bool opensPage)
        {
            if (!command.Complete) throw new Exception(L.T("error.payloadMissing"));

            var logs = Path.Combine(Settings.DataDir, "Logs");
            Directory.CreateDirectory(logs);
            logPath = Path.Combine(logs, "server.log");
            lock (this)
            {
                if (log != null) log.Dispose();
                log = new StreamWriter(logPath, false, new UTF8Encoding(false)) { AutoFlush = true };
                logTail.Clear();
            }

            if (!Settings.MovedToPiWeb) MoveOldSettings();
            // Never on the network without a password: a switch left on next
            // to one that is gone (removed in Settings, say) goes off.
            var remote = RemoteAccess.Enabled && command.HasPassword();
            if (RemoteAccess.Enabled && !remote) RemoteAccess.Enabled = false;

            // exit-with-app.cjs stops the server once this app is gone: a second
            // line behind the job below, should the job not take.
            var info = command.Info("-r " + Quote(command.Preload) + " " + Quote(command.Script)
                + " --port " + Quote(port) + " --hostname " + (remote ? "0.0.0.0" : "127.0.0.1"));
            info.RedirectStandardOutput = true;
            info.RedirectStandardError = true;
            info.RedirectStandardInput = true;
            info.StandardOutputEncoding = Encoding.UTF8;
            info.StandardErrorEncoding = Encoding.UTF8;
            var env = info.EnvironmentVariables;
            env["PI_WEB_APP_PID"] = Process.GetCurrentProcess().Id.ToString(CultureInfo.InvariantCulture);
            if (!opensPage) env["PI_WEB_NO_OPEN"] = "1";

            var process = new Process { StartInfo = info, EnableRaisingEvents = true };
            process.OutputDataReceived += (sender, e) => WriteLog(e.Data);
            process.ErrorDataReceived += (sender, e) => WriteLog(e.Data);
            process.Exited += (sender, e) => ui.BeginInvoke(new Action(() => ServerExited(process)));
            process.Start();
            job = KillOnCloseJob.Create(process, WriteLog);
            process.BeginOutputReadLine();
            process.BeginErrorReadLine();
            server = process;
            serverRemote = remote;
        }

        /// Once; a failure leaves Pi Web to start without them and is tried
        /// again at the next start. What was kept stays for an older app.
        void MoveOldSettings()
        {
            var problem = command.MoveOldSettings(RemoteAccess.OldPassword ?? "", Settings.Get("PhoneAccess") is int on && on == 1);
            if (problem == null) Settings.MovedToPiWeb = true;
            else WriteLog("[Pi Web] the old settings were not moved to Pi Web: " + problem);
        }

        void WriteLog(string line)
        {
            if (line == null) return;
            lock (this)
            {
                logTail.Enqueue(line);
                while (logTail.Count > 8) logTail.Dequeue();
                try { log.WriteLine(line); } catch (ObjectDisposedException) { }
            }
        }

        /// Only the current server's own exit is news: one this app ended to
        /// restart or quit is not.
        void ServerExited(Process process)
        {
            if (quitting || process != server) return;
            Fail(L.T("error.serverStopped", process.ExitCode.ToString(CultureInfo.InvariantCulture)), true);
        }

        /// Ends node.exe, and with it next-server (node's job). Windows has no
        /// SIGTERM to forward: pi-web's own `pi-web stop` ends the tree too.
        void StopServer()
        {
            var stopping = server;
            server = null;
            KillOnCloseJob.End(stopping, ref job);
        }

        /// A new address takes effect only in a new server. The open pages
        /// reconnect by themselves, except at a new port.
        void RestartServer(bool opensPage = false)
        {
            StopServer();
            try
            {
                StartServer(opensPage);
            }
            catch (Exception error)
            {
                Fail(error.Message, false);
            }
        }

        // MARK: Tray

        void BuildTray()
        {
            var menu = new ContextMenuStrip { RightToLeft = L.Direction };
            var open = menu.Items.Add(L.T("menu.open"), null, (s, e) => OpenUrl());
            open.Font = new Font(open.Font, FontStyle.Bold);
            menu.Items.Add(L.T("menu.showLog"), null, (s, e) => ShowLog());
            menu.Items.Add(new ToolStripSeparator());
            remoteItem = new ToolStripMenuItem(L.T("remote.menu"), null, (s, e) => ToggleRemoteAccess());
            menu.Items.Add(remoteItem);
            // Also with no password: one set here guards phone access, which
            // Pi Web's Settings turns on.
            menu.Items.Add(L.T("remote.changeMenu"), null, (s, e) => ChangePassword());
            portItem = new ToolStripMenuItem("", null, (s, e) => ChangePort());
            menu.Items.Add(portItem);
            var loginItem = new ToolStripMenuItem(L.T("login.menu"), null, (s, e) => ToggleLoginItem());
            menu.Items.Add(loginItem);
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add(AppName + " " + UpdateCheck.Current, null, (s, e) => Open(ReleasesUrl));
            updateItem = new ToolStripMenuItem(L.T("update.checkMenu"), null, (s, e) =>
            {
                if (updates.Available != null) OfferUpdate(updates.Available);
                else CheckForUpdates();
            });
            menu.Items.Add(updateItem);
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add(L.T("menu.quit"), null, (s, e) => ExitThread());
            menu.Opening += (s, e) =>
            {
                portItem.Text = L.T("port.menu", port);
                loginItem.Checked = LoginItem.Enabled;
                RefreshRemoteItems(menu);
                UpdateSeen();
            };

            plainIcon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            tray = new NotifyIcon
            {
                Icon = plainIcon,
                Text = AppName,
                ContextMenuStrip = menu,
                Visible = true,
            };
            tray.MouseClick += (s, e) => { if (e.Button == MouseButtons.Left) OpenUrl(); };
        }

        /// The addresses to copy follow the switch and the current network:
        /// rebuilt each time the menu opens.
        void RefreshRemoteItems(ContextMenuStrip menu)
        {
            foreach (var item in remoteDetails) menu.Items.Remove(item);
            remoteDetails.Clear();
            remoteItem.Checked = serverRemote;
            if (!serverRemote) return;
            var index = menu.Items.IndexOf(remoteItem);
            foreach (var address in RemoteAccess.Addresses())
            {
                var url = "http://" + address + ":" + port;
                InsertDetail(menu, ++index, L.T("remote.copy", url), () => Clipboard.SetText(url));
            }
        }

        void InsertDetail(ContextMenuStrip menu, int index, string text, Action clicked)
        {
            var item = new ToolStripMenuItem(text, null, (s, e) => clicked());
            remoteDetails.Add(item);
            menu.Items.Insert(index, item);
        }

        void OpenUrl()
        {
            Open(Url);
        }

        static void Open(string url)
        {
            try { Process.Start(new ProcessStartInfo(url) { UseShellExecute = true }); }
            catch (Win32Exception) { }
        }

        void ShowLog()
        {
            if (logPath != null) Process.Start("explorer.exe", "/select," + Quote(logPath));
        }

        static void ToggleLoginItem()
        {
            try { LoginItem.Enabled = !LoginItem.Enabled; }
            catch (Exception error) { Dialog.Show(L.T("login.failed"), error.Message, L.T("button.ok")); }
        }

        // MARK: Remote access

        void ToggleRemoteAccess()
        {
            if (serverRemote)
            {
                RemoteAccess.Enabled = false;
                RestartServer();
                return;
            }
            if (!ConfirmAccess(L.T("remote.title"), L.T("remote.detail"))) return;
            RemoteAccess.Enabled = true;
            RestartServer();
        }

        /// Asks before turning access on, for a password too when there is none.
        bool ConfirmAccess(string title, string detail)
        {
            if (command.HasPassword())
                return Dialog.Show(title, detail, L.T("remote.turnOn"), L.T("button.cancel")) == 0;
            var password = PasswordDialog.Ask(title, detail, L.T("remote.turnOn"));
            return password != null && SavePassword(password);
        }

        /// `pi-web set-password`: the running server takes it at once.
        void ChangePassword()
        {
            var password = PasswordDialog.Ask(L.T("remote.changeTitle"), L.T("remote.changeDetail"), L.T("remote.changeButton"));
            if (password != null) SavePassword(password);
        }

        bool SavePassword(string password)
        {
            var problem = command.SetPassword(password);
            if (problem != null) Dialog.Show(L.T("password.failed"), problem, L.T("button.ok"));
            return problem == null;
        }

        void ChangePort()
        {
            var chosen = PortDialog.Ask(L.T("port.title"), L.T("port.detail"), L.T("remote.changeButton"), port, port);
            if (chosen == null || chosen == port) return;
            Port.Stored = chosen;
            port = chosen;
            RestartServer(true);
        }

        // MARK: Updates

        /// Soon after the start and once a day. The app does not replace itself (Windows
        /// keeps a running .exe locked): it downloads the new zip in the
        /// browser and says how to put it in place.
        void StartUpdateChecks(int delay)
        {
            updateTimer = new System.Windows.Forms.Timer { Interval = delay };
            updateTimer.Tick += async (s, e) =>
            {
                updateTimer.Interval = 24 * 60 * 60 * 1000;
                AvailableUpdate update;
                try { update = await updates.Latest(); }
                catch (Exception) { return; }  // Nobody asked: try again tomorrow.
                if (update != null && !quitting) UpdateAvailable(update);
            };
            updateTimer.Start();
        }

        /// The user asked, so this check answers in a dialog whatever it finds.
        async void CheckForUpdates()
        {
            updateItem.Text = L.T("update.checking");
            updateItem.Enabled = false;
            var failed = false;
            try { await updates.Latest(); }
            catch (Exception) { failed = true; }
            if (quitting) return;
            updateItem.Enabled = true;
            // The daily check may have found one meanwhile.
            if (updates.Available != null)
            {
                UpdateAvailable(updates.Available);
                UpdateSeen();
                OfferUpdate(updates.Available);
                return;
            }
            updateItem.Text = L.T("update.checkMenu");
            if (failed) Dialog.Show(L.T("update.checkFailed"), L.T("update.tryLater"), L.T("button.ok"));
            else Dialog.Show(L.T("update.upToDate", UpdateCheck.Current), "", L.T("button.ok"));
        }

        void UpdateAvailable(AvailableUpdate update)
        {
            updateItem.Text = L.T("update.downloadMenu", update.Version);
            WriteLog("[Pi Web] Pi Web " + update.Version + " is available");
            // A red dot on the tray icon, not a dialog: nothing interrupts.
            // Choosing the menu item still shows how to put it in place.
            if (Settings.SeenUpdateVersion != update.Version) ShowUpdateBadge(update);
        }

        /// The update's red dot and tooltip, or the plain icon.
        void ShowUpdateBadge(AvailableUpdate update)
        {
            if (update == null)
            {
                tray.Icon = plainIcon;
                tray.Text = AppName;
                return;
            }
            if (badgedIcon == null) badgedIcon = Badged(plainIcon);
            tray.Icon = badgedIcon;
            var tip = L.T("update.title", update.Version);
            tray.Text = tip.Length > 63 ? tip.Substring(0, 63) : tip;  // NotifyIcon's limit
        }

        /// Opening the menu is seeing the update: the dot goes, for this
        /// version for good; the menu item stays.
        void UpdateSeen()
        {
            var update = updates.Available;
            if (update == null || Settings.SeenUpdateVersion == update.Version) return;
            Settings.SeenUpdateVersion = update.Version;
            ShowUpdateBadge(null);
        }

        /// The icon with a red dot in its top right corner, ringed in white so
        /// it shows on a dark taskbar and a light one.
        static Icon Badged(Icon icon)
        {
            var size = SystemInformation.SmallIconSize;
            using (var bitmap = new Bitmap(size.Width, size.Height))
            {
                using (var graphics = Graphics.FromImage(bitmap))
                using (var plain = new Icon(icon, size))
                {
                    graphics.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
                    graphics.DrawIcon(plain, new Rectangle(Point.Empty, size));
                    var dot = size.Width * 0.45f;
                    var corner = new RectangleF(size.Width - dot, 0, dot, dot);
                    using (var ring = new SolidBrush(Color.White)) graphics.FillEllipse(ring, corner);
                    corner.Inflate(-dot * 0.15f, -dot * 0.15f);
                    using (var red = new SolidBrush(Color.FromArgb(0xE5, 0x39, 0x35))) graphics.FillEllipse(red, corner);
                }
                var handle = bitmap.GetHicon();
                // An Icon from a handle does not own it: copy it, then free the handle.
                using (var owner = Icon.FromHandle(handle))
                {
                    var copy = (Icon)owner.Clone();
                    Native.DestroyIcon(handle);
                    return copy;
                }
            }
        }

        void OfferUpdate(AvailableUpdate update)
        {
            var choice = Dialog.Show(L.T("update.title", update.Version), L.T("update.downloadDetail"),
                L.T("update.download"), L.T("update.later"));
            if (choice == 0) Open(update.Url);
        }

        // MARK: Quit

        void Fail(string message, bool withLog)
        {
            var detail = message;
            if (withLog)
            {
                lock (this)
                {
                    if (logTail.Count > 0) detail += "\n\n" + string.Join("\n", logTail);
                }
            }
            var choice = withLog
                ? Dialog.Show(L.T("error.title"), detail, L.T("button.quit"), L.T("error.showLog"))
                : Dialog.Show(L.T("error.title"), detail, L.T("button.quit"));
            if (choice == 1) ShowLog();
            ExitThread();
        }

        protected override void ExitThreadCore()
        {
            quitting = true;
            if (updateTimer != null) updateTimer.Stop();
            StopServer();
            if (tray != null) tray.Visible = false;
            if (single != null) single.Dispose();
            lock (this)
            {
                if (log != null) log.Dispose();
            }
            base.ExitThreadCore();
        }

        static string Quote(string path)
        {
            return "\"" + path + "\"";
        }
    }

    /// Text in the Windows display language, from the same tables as the
    /// macOS app: payload\locales\<lang>.lproj\Localizable.strings, one
    /// `"key" = "value";` per line (packaging/locales/strings.mjs).
    static class L
    {
        // Static fields initialize in textual order: Load uses the two before `table`.
        static readonly Regex Line = new Regex("^\"((?:[^\"\\\\]|\\\\.)*)\"\\s*=\\s*\"((?:[^\"\\\\]|\\\\.)*)\";\\s*$");
        static readonly string lang = Pick(CultureInfo.CurrentUICulture);
        static readonly Dictionary<string, string> table = Load();

        /// Of the language shown, not of Windows: English text stays left to right.
        public static readonly RightToLeft Direction =
            CultureInfo.GetCultureInfo(lang).TextInfo.IsRightToLeft ? RightToLeft.Yes : RightToLeft.No;

        public static string T(string key, params string[] args)
        {
            string format;
            if (!table.TryGetValue(key, out format)) format = key;
            var next = 0;
            return Regex.Replace(format, "%@", m => next < args.Length ? args[next++] : "");
        }

        static Dictionary<string, string> Load()
        {
            var result = new Dictionary<string, string>();
            foreach (var name in new[] { "en", lang })
            {
                var file = FileOf(name);
                if (!File.Exists(file)) continue;
                foreach (var line in File.ReadAllLines(file, Encoding.UTF8))
                {
                    var match = Line.Match(line);
                    if (match.Success) result[Unescape(match.Groups[1].Value)] = Unescape(match.Groups[2].Value);
                }
            }
            return result;
        }

        static string FileOf(string lang)
        {
            return Path.Combine(Path.GetDirectoryName(Application.ExecutablePath), "payload", "locales", lang + ".lproj", "Localizable.strings");
        }

        static string Unescape(string text)
        {
            return Regex.Replace(text, "\\\\(.)", m => m.Groups[1].Value == "n" ? "\n" : m.Groups[1].Value);
        }

        /// The first of the culture and its parents that has a table: zh-CN and
        /// zh-SG reach zh-Hans, zh-TW, zh-HK and zh-MO zh-Hant, fr-CA fr.
        static string Pick(CultureInfo culture)
        {
            for (var c = culture; c != null && c.Name != ""; c = c.Parent)
                if (File.Exists(FileOf(c.Name))) return c.Name;
            return "en";
        }
    }

    /// A message with buttons of its own words (MessageBox only has OK, Yes,
    /// No...). Returns the index of the button clicked, or the last one when
    /// the window is closed.
    static class Dialog
    {
        public static int Show(string title, string text, params string[] buttons)
        {
            using (var form = NewForm())
            {
                var layout = NewLayout(form, title, text);
                var result = buttons.Length - 1;
                AddButtons(form, layout, buttons, index => result = index);
                form.ShowDialog();
                return result;
            }
        }

        public static Form NewForm()
        {
            var form = new Form
            {
                Text = TrayApp.AppName,
                FormBorderStyle = FormBorderStyle.FixedDialog,
                StartPosition = FormStartPosition.CenterScreen,
                MaximizeBox = false,
                MinimizeBox = false,
                ShowInTaskbar = true,
                TopMost = true,
                AutoSize = true,
                AutoSizeMode = AutoSizeMode.GrowAndShrink,
                Font = SystemFonts.MessageBoxFont,
                RightToLeft = L.Direction,
                RightToLeftLayout = true,
            };
            form.Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            return form;
        }

        /// The title and text; the caller adds its own controls below them.
        public static FlowLayoutPanel NewLayout(Form form, string title, string text)
        {
            var layout = new FlowLayoutPanel
            {
                FlowDirection = FlowDirection.TopDown,
                AutoSize = true,
                Padding = new Padding(16),
            };
            layout.Controls.Add(new Label
            {
                Text = title,
                AutoSize = true,
                MaximumSize = new Size(440, 0),
                Font = new Font(form.Font.FontFamily, form.Font.Size * 1.2f, FontStyle.Bold),
                Margin = new Padding(0, 0, 0, 8),
            });
            if (text != "") layout.Controls.Add(new Label { Text = text, AutoSize = true, MaximumSize = new Size(440, 0) });
            form.Controls.Add(layout);
            return layout;
        }

        /// What was wrong with the last answer, in red above the fields.
        public static void AddProblem(FlowLayoutPanel layout, string problem)
        {
            layout.Controls.Add(new Label
            {
                Text = problem,
                AutoSize = true,
                MaximumSize = new Size(440, 0),
                ForeColor = Color.Firebrick,
                Margin = new Padding(0, 8, 0, 0),
            });
        }

        /// The first button is the default (Enter), the last one Esc.
        public static void AddButtons(Form form, FlowLayoutPanel layout, string[] buttons, Action<int> chosen)
        {
            var row = new FlowLayoutPanel
            {
                FlowDirection = FlowDirection.RightToLeft,
                AutoSize = true,
                Margin = new Padding(0, 16, 0, 0),
                MinimumSize = new Size(440, 0),
            };
            for (var i = 0; i < buttons.Length; i++)
            {
                var index = i;
                var button = new Button { Text = buttons[i], AutoSize = true, MinimumSize = new Size(88, 0) };
                button.Click += (s, e) => { chosen(index); form.Close(); };
                row.Controls.Add(button);
                if (i == 0) form.AcceptButton = button;
                if (i == buttons.Length - 1 && i > 0) form.CancelButton = button;
            }
            layout.Controls.Add(row);
        }

        /// Grey text in an empty box (the Win32 cue banner).
        public static void Cue(TextBox box, string text)
        {
            box.HandleCreated += (s, e) => Native.SendMessage(box.Handle, Native.EM_SETCUEBANNER, (IntPtr)1, text);
        }
    }

    /// Ties a node.exe to this app: a kill-on-close job that only this app
    /// holds. When the app ends, however it ends (Task Manager included),
    /// Windows ends node.exe, and what node started (next-server,
    /// easytier-core) goes with node's own job. Children that break away from
    /// that one (the browser it opens) stay.
    static class KillOnCloseJob
    {
        public static IntPtr Create(Process process, Action<string> log)
        {
            var job = Native.CreateJobObject(IntPtr.Zero, null);
            if (job == IntPtr.Zero)
            {
                Failed("CreateJobObject", log);
                return job;
            }
            var limits = new Native.JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
            limits.BasicLimitInformation.LimitFlags = Native.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
                | Native.JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK;
            var size = Marshal.SizeOf(typeof(Native.JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
            var buffer = Marshal.AllocHGlobal(size);
            try
            {
                Marshal.StructureToPtr(limits, buffer, false);
                if (!Native.SetInformationJobObject(job, Native.JobObjectExtendedLimitInformation, buffer, (uint)size))
                    Failed("SetInformationJobObject", log);
                else if (!Native.AssignProcessToJobObject(job, process.Handle))
                    Failed("AssignProcessToJobObject", log);
            }
            finally
            {
                Marshal.FreeHGlobal(buffer);
            }
            return job;
        }

        /// The process still runs, and Quit still stops it; only an app that
        /// ends without Quit (a crash, Task Manager) would leave it running.
        /// Not reason enough to refuse to start, but worth a line in the log.
        static void Failed(string call, Action<string> log)
        {
            log("[Pi Web] " + call + " failed (Windows error " + Marshal.GetLastWin32Error()
                + "): node.exe is not tied to this app, and outlives it if the app ends without Quit.");
        }

        public static void End(Process process, ref IntPtr job)
        {
            if (process != null)
            {
                try
                {
                    if (!process.HasExited)
                    {
                        process.Kill();
                        process.WaitForExit(5000);
                    }
                }
                catch (InvalidOperationException) { }
                catch (Win32Exception) { }
            }
            if (job != IntPtr.Zero)
            {
                Native.CloseHandle(job);
                job = IntPtr.Zero;
            }
        }
    }

    static class Native
    {
        public const int EM_SETCUEBANNER = 0x1501;

        [DllImport("user32.dll", SetLastError = true)]
        public static extern bool DestroyIcon(IntPtr icon);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        public static extern IntPtr SendMessage(IntPtr window, int message, IntPtr wParam, string lParam);

        public const int JobObjectExtendedLimitInformation = 9;
        public const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x2000;
        public const uint JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK = 0x1000;

        [StructLayout(LayoutKind.Sequential)]
        public struct JOBOBJECT_BASIC_LIMIT_INFORMATION
        {
            public long PerProcessUserTimeLimit;
            public long PerJobUserTimeLimit;
            public uint LimitFlags;
            public UIntPtr MinimumWorkingSetSize;
            public UIntPtr MaximumWorkingSetSize;
            public uint ActiveProcessLimit;
            public UIntPtr Affinity;
            public uint PriorityClass;
            public uint SchedulingClass;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct IO_COUNTERS
        {
            public ulong ReadOperationCount;
            public ulong WriteOperationCount;
            public ulong OtherOperationCount;
            public ulong ReadTransferCount;
            public ulong WriteTransferCount;
            public ulong OtherTransferCount;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION
        {
            public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
            public IO_COUNTERS IoInfo;
            public UIntPtr ProcessMemoryLimit;
            public UIntPtr JobMemoryLimit;
            public UIntPtr PeakProcessMemoryUsed;
            public UIntPtr PeakJobMemoryUsed;
        }

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        public static extern IntPtr CreateJobObject(IntPtr attributes, string name);

        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern bool SetInformationJobObject(IntPtr job, int infoClass, IntPtr info, uint length);

        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);

        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern bool CloseHandle(IntPtr handle);
    }
}
