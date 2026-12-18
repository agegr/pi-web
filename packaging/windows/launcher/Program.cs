// Pi Web.exe: a tray shell around the pi-web launcher (bin/pi-web.js) for
// Windows, the counterpart of packaging/macos/launcher.
//
//   Pi Web.exe                              this, the tray icon
//     └─ payload\node\node.exe pi-web.js    the npm package's launcher, unchanged
//          └─ next-server                   in node's own kill-on-close job (libuv)
//
// It runs where it was unzipped: Windows has no signed bundle to keep intact,
// so the server's write to its own .next (bin/rotate-preview-secrets.js)
// needs only a folder the user can write to.
//
// .NET Framework 4.8 ships with Windows 10 and 11, so nothing else installs.

using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Net.Sockets;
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
        static void Main()
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            var app = new TrayApp();
            if (app.Start()) Application.Run(app);
        }
    }

    sealed class TrayApp : ApplicationContext
    {
        const string AppName = "Pi Web";
        const string DefaultPort = "30141";

        readonly string appDir = Path.GetDirectoryName(Application.ExecutablePath);
        readonly string port = Environment.GetEnvironmentVariable("PORT") ?? DefaultPort;
        readonly Control ui = new Control();
        Mutex single;
        NotifyIcon tray;
        Process server;
        IntPtr job = IntPtr.Zero;
        StreamWriter log;
        string logPath;
        /// The log's last lines, for the alert when the server stops: the
        /// file cannot be read back while this app still writes it.
        readonly Queue<string> logTail = new Queue<string>();
        bool quitting;

        string Url { get { return "http://127.0.0.1:" + port; } }

        /// False when there is nothing to run: another copy serves the page,
        /// or the port is taken and the user chose.
        public bool Start()
        {
            ui.CreateControl();

            // Opening the app again opens the page, as on macOS.
            bool first;
            single = new Mutex(true, @"Local\io.github.agegr.pi-web", out first);
            if (!first)
            {
                OpenUrl();
                return false;
            }

            // Something already answers there: most often a Pi Web that runs
            // already (`npx @agegr/pi-web`, `pi-web`), so offer to open it.
            if (PortInUse())
            {
                var choice = Dialog.Show(L.T("port.inUse.title", port), L.T("port.inUse.detail"),
                    L.T("port.inUse.open"), L.T("button.quit"));
                if (choice == 0) OpenUrl();
                return false;
            }

            BuildTray();
            try
            {
                StartServer();
            }
            catch (Exception error)
            {
                Fail(error.Message, false);
                return false;
            }
            return true;
        }

        bool PortInUse()
        {
            int number;
            if (!int.TryParse(port, out number) || number <= 0 || number > 65535) return false;
            using (var client = new TcpClient())
            {
                try
                {
                    var attempt = client.BeginConnect("127.0.0.1", number, null, null);
                    return attempt.AsyncWaitHandle.WaitOne(500) && client.Connected;
                }
                catch (SocketException)
                {
                    return false;
                }
            }
        }

        // MARK: Server

        void StartServer()
        {
            var payload = Path.Combine(appDir, "payload");
            var nodeDir = Path.Combine(payload, "node");
            var node = Path.Combine(nodeDir, "node.exe");
            var script = Path.Combine(payload, "app", "node_modules", "@agegr", "pi-web", "bin", "pi-web.js");
            if (!File.Exists(node) || !File.Exists(script)) throw new Exception(L.T("error.payloadMissing"));

            var logs = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), AppName, "Logs");
            Directory.CreateDirectory(logs);
            logPath = Path.Combine(logs, "server.log");
            log = new StreamWriter(logPath, false, new UTF8Encoding(false)) { AutoFlush = true };

            var info = new ProcessStartInfo(node, Quote(script))
            {
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                RedirectStandardInput = true,
                StandardOutputEncoding = Encoding.UTF8,
                StandardErrorEncoding = Encoding.UTF8,
                WorkingDirectory = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),
            };
            var env = info.EnvironmentVariables;
            // The bundled Node comes last: a Node the user installed stays the
            // one their own projects get.
            env["PATH"] = (env["PATH"] ?? "") + ";" + nodeDir;
            // This app serves this computer only. A PI_WEB_HOSTNAME or
            // PI_WEB_PASSWORD it inherited must not expose the server.
            env["PI_WEB_HOSTNAME"] = "127.0.0.1";
            env.Remove("PI_WEB_PASSWORD");

            var process = new Process { StartInfo = info, EnableRaisingEvents = true };
            process.OutputDataReceived += (sender, e) => WriteLog(e.Data);
            process.ErrorDataReceived += (sender, e) => WriteLog(e.Data);
            process.Exited += (sender, e) => ui.BeginInvoke(new Action(() => ServerExited(process.ExitCode)));
            process.Start();
            KillWithThisApp(process);
            process.BeginOutputReadLine();
            process.BeginErrorReadLine();
            server = process;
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

        /// Puts node.exe in a kill-on-close job that only this app holds: when
        /// the app ends, however it ends (Task Manager included), Windows
        /// ends node.exe, and next-server goes with node's own job. Children
        /// that node starts beyond that (the browser it opens) break away.
        void KillWithThisApp(Process process)
        {
            job = Native.CreateJobObject(IntPtr.Zero, null);
            if (job == IntPtr.Zero)
            {
                JobFailed("CreateJobObject");
                return;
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
                    JobFailed("SetInformationJobObject");
                else if (!Native.AssignProcessToJobObject(job, process.Handle))
                    JobFailed("AssignProcessToJobObject");
            }
            finally
            {
                Marshal.FreeHGlobal(buffer);
            }
        }

        /// The server still runs, and Quit still stops it; only an app that
        /// ends without Quit (a crash, Task Manager) would leave it running.
        /// Not reason enough to refuse to start, but worth a line in the log.
        void JobFailed(string call)
        {
            WriteLog("[Pi Web] " + call + " failed (Windows error " + Marshal.GetLastWin32Error()
                + "): node.exe is not tied to this app, and outlives it if the app ends without Quit.");
        }

        void ServerExited(int code)
        {
            if (quitting) return;
            Fail(L.T("error.serverStopped", code.ToString(CultureInfo.InvariantCulture)), true);
        }

        /// Ends node.exe, and with it next-server (node's job). Windows has no
        /// SIGTERM to forward: pi-web's own `pi-web stop` ends the tree too.
        void StopServer()
        {
            quitting = true;
            if (server != null && !server.HasExited)
            {
                try
                {
                    server.Kill();
                    server.WaitForExit(5000);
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

        // MARK: Tray

        void BuildTray()
        {
            var menu = new ContextMenuStrip();
            var open = menu.Items.Add(L.T("menu.open"), null, (s, e) => OpenUrl());
            open.Font = new Font(open.Font, FontStyle.Bold);
            menu.Items.Add(L.T("menu.showLog"), null, (s, e) => ShowLog());
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add(L.T("menu.quit"), null, (s, e) => ExitThread());

            tray = new NotifyIcon
            {
                Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath),
                Text = AppName,
                ContextMenuStrip = menu,
                Visible = true,
            };
            tray.MouseClick += (s, e) => { if (e.Button == MouseButtons.Left) OpenUrl(); };
        }

        void OpenUrl()
        {
            try { Process.Start(new ProcessStartInfo(Url) { UseShellExecute = true }); }
            catch (Win32Exception) { }
        }

        void ShowLog()
        {
            if (logPath != null) Process.Start("explorer.exe", "/select," + Quote(logPath));
        }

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
        // Before `table`: static fields initialize in textual order, and Load uses it.
        static readonly Regex Line = new Regex("^\"((?:[^\"\\\\]|\\\\.)*)\"\\s*=\\s*\"((?:[^\"\\\\]|\\\\.)*)\";\\s*$");
        static readonly Dictionary<string, string> table = Load();

        public static string T(string key, params string[] args)
        {
            string format;
            if (!table.TryGetValue(key, out format)) format = key;
            var next = 0;
            return Regex.Replace(format, "%@", m => next < args.Length ? args[next++] : "");
        }

        static Dictionary<string, string> Load()
        {
            var dir = Path.Combine(Path.GetDirectoryName(Application.ExecutablePath), "payload", "locales");
            var result = new Dictionary<string, string>();
            foreach (var lang in new[] { "en", Pick(CultureInfo.CurrentUICulture) })
            {
                var file = Path.Combine(dir, lang + ".lproj", "Localizable.strings");
                if (!File.Exists(file)) continue;
                foreach (var line in File.ReadAllLines(file, Encoding.UTF8))
                {
                    var match = Line.Match(line);
                    if (match.Success) result[Unescape(match.Groups[1].Value)] = Unescape(match.Groups[2].Value);
                }
            }
            return result;
        }

        static string Unescape(string text)
        {
            return Regex.Replace(text, "\\\\(.)", m => m.Groups[1].Value == "n" ? "\n" : m.Groups[1].Value);
        }

        /// zh-CN and zh-SG reach zh-Hans, zh-TW, zh-HK and zh-MO zh-Hant,
        /// through .NET's culture parents.
        static string Pick(CultureInfo culture)
        {
            var known = new[] { "zh-Hans", "zh-Hant", "ko", "ru", "en" };
            for (var c = culture; c != null && c.Name != ""; c = c.Parent)
            {
                foreach (var lang in known)
                    if (string.Equals(c.Name, lang, StringComparison.OrdinalIgnoreCase)) return lang;
            }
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
            using (var form = new Form())
            {
                form.Text = "Pi Web";
                form.FormBorderStyle = FormBorderStyle.FixedDialog;
                form.StartPosition = FormStartPosition.CenterScreen;
                form.MaximizeBox = false;
                form.MinimizeBox = false;
                form.ShowInTaskbar = true;
                form.TopMost = true;
                form.AutoSize = true;
                form.AutoSizeMode = AutoSizeMode.GrowAndShrink;
                form.Font = SystemFonts.MessageBoxFont;
                form.Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);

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
                layout.Controls.Add(new Label { Text = text, AutoSize = true, MaximumSize = new Size(440, 0) });

                var row = new FlowLayoutPanel
                {
                    FlowDirection = FlowDirection.RightToLeft,
                    AutoSize = true,
                    Anchor = AnchorStyles.Right,
                    Margin = new Padding(0, 16, 0, 0),
                    MinimumSize = new Size(440, 0),
                };
                var result = buttons.Length - 1;
                for (var i = 0; i < buttons.Length; i++)
                {
                    var index = i;
                    var button = new Button { Text = buttons[i], AutoSize = true, MinimumSize = new Size(88, 0) };
                    button.Click += (s, e) => { result = index; form.Close(); };
                    row.Controls.Add(button);
                    if (i == 0) form.AcceptButton = button;
                }
                layout.Controls.Add(row);
                form.Controls.Add(layout);
                form.ShowDialog();
                return result;
            }
        }
    }

    static class Native
    {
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
