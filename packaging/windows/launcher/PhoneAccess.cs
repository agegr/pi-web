// Phone access: the tray menu's switch runs EasyTier next to the server, which
// carries a phone's connection to Pi Web's port on 127.0.0.1 from any network.
// packaging/phone-access does the work, for the macOS app too; this starts and
// stops it, and opens the page it serves to set a phone up.
//
// Like access from other devices, never without the password: a phone's request
// reaches the server from 127.0.0.1, as one from this PC does.

using System;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Text;
using System.Windows.Forms;

namespace PiWeb
{
    sealed class PhoneAccess
    {
        const string SetupLine = "setup ";

        public static bool Enabled
        {
            get { return Settings.Get("PhoneAccess") is int on && on == 1 && RemoteAccess.Password != null; }
            set { Settings.Set("PhoneAccess", value ? 1 : 0); }
        }

        readonly Control ui;
        readonly Action<string> open;
        readonly Action<string> log;
        /// Why it ended, for a user who waits for the page.
        readonly Action<string> failed;
        Process process;
        IntPtr job = IntPtr.Zero;
        string setupUrl;
        /// The page was asked for before it had an address.
        bool opensWhenReady;

        public PhoneAccess(Control ui, Action<string> open, Action<string> log, Action<string> failed)
        {
            this.ui = ui;
            this.open = open;
            this.log = log;
            this.failed = failed;
        }

        public bool IsRunning { get { return process != null && !process.HasExited; } }

        public void Start(string payload, string port, string logs)
        {
            Stop();
            var info = new ProcessStartInfo(Path.Combine(payload, "node", "node.exe"),
                "-r \"" + Path.Combine(payload, "exit-with-app.cjs") + "\" \"" + Path.Combine(payload, "phone-access", "main.mjs") + "\"")
            {
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                StandardOutputEncoding = Encoding.UTF8,
                RedirectStandardError = true,
                StandardErrorEncoding = Encoding.UTF8,
                WorkingDirectory = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),
            };
            var env = info.EnvironmentVariables;
            env["PI_WEB_APP_PID"] = Process.GetCurrentProcess().Id.ToString(CultureInfo.InvariantCulture);
            env["PI_WEB_PHONE_PORT"] = port;
            env["PI_WEB_PHONE_PASSWORD"] = RemoteAccess.Password;
            env["PI_WEB_PHONE_NETWORK"] = Path.Combine(Settings.DataDir, "phone-access.json");
            env["PI_WEB_PHONE_LOG"] = Path.Combine(logs, "phone-access.log");
            env["PI_WEB_PHONE_STRINGS"] = L.File;

            var started = new Process { StartInfo = info };
            // Its one line: "setup <url>".
            started.OutputDataReceived += (sender, e) =>
            {
                if (e.Data == null || !e.Data.StartsWith(SetupLine, StringComparison.Ordinal)) return;
                var url = e.Data.Substring(SetupLine.Length);
                ui.BeginInvoke(new Action(() =>
                {
                    if (process != started) return;
                    setupUrl = url;
                    if (opensWhenReady) OpenSetup();
                }));
            };
            // It writes here only why it ends, which closes the stream.
            var errors = new StringBuilder();
            started.ErrorDataReceived += (sender, e) =>
            {
                if (e.Data != null)
                {
                    log("[phone access] " + e.Data);
                    if (errors.Length < 1000) errors.AppendLine(e.Data);
                    return;
                }
                if (process != started) return;  // Stopped by this app, which may be ending.
                ui.BeginInvoke(new Action(() =>
                {
                    if (process != started || !opensWhenReady) return;
                    Stop();
                    failed(errors.ToString().Trim());
                }));
            };
            started.Start();
            process = started;
            job = KillOnCloseJob.Create(started, log);
            started.BeginOutputReadLine();
            started.BeginErrorReadLine();
        }

        /// Ends node.exe, and with it easytier-core.exe (node's job).
        public void Stop()
        {
            KillOnCloseJob.End(process, ref job);
            process = null;
            setupUrl = null;
            opensWhenReady = false;
        }

        public void OpenSetup()
        {
            opensWhenReady = setupUrl == null;
            if (setupUrl != null) open(setupUrl);
        }
    }
}
