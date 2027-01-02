// The tray app's settings, the pi-web commands it runs, remote access, update
// check and password dialog.

using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Runtime.Serialization;
using System.Runtime.Serialization.Json;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Win32;

namespace PiWeb
{
    /// HKCU\Software\Pi Web for switches, %LOCALAPPDATA%\Pi Web for files.
    static class Settings
    {
        const string Key = @"Software\Pi Web";

        public static string DataDir
        {
            get { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), TrayApp.AppName); }
        }

        public static object Get(string name)
        {
            using (var key = Registry.CurrentUser.OpenSubKey(Key))
                return key == null ? null : key.GetValue(name);
        }

        public static void Set(string name, object value)
        {
            using (var key = Registry.CurrentUser.CreateSubKey(Key))
                key.SetValue(name, value);
        }

        /// Whether what older versions kept here went to Pi Web (MoveOldSettings).
        public static bool MovedToPiWeb
        {
            get { return Get("MovedToPiWeb") is int moved && moved == 1; }
            set { Set("MovedToPiWeb", value ? 1 : 0); }
        }

        /// The update whose red dot the user has seen (opened the menu on).
        public static string SeenUpdateVersion
        {
            get { return Get("SeenUpdateVersion") as string; }
            set { Set("SeenUpdateVersion", value); }
        }

        /// Whether the notification that says where the icon is was shown.
        public static bool HintShown
        {
            get { return Get("HintShown") is int shown && shown == 1; }
            set { Set("HintShown", value ? 1 : 0); }
        }
    }

    /// Start at Login: this app in the user's Run key. Task Manager and
    /// Settings list it, and turn it off in a key of their own
    /// (StartupApproved, an odd first byte), so the menu reads both.
    static class LoginItem
    {
        /// How Windows starts the app then: it opens no page.
        public const string Argument = "--login";
        const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
        const string ApprovedKey = @"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";

        static string Command { get { return "\"" + Application.ExecutablePath + "\" " + Argument; } }

        public static bool Enabled
        {
            get
            {
                var approved = Read(ApprovedKey) as byte[];
                return Read(RunKey) != null && (approved == null || approved.Length == 0 || approved[0] % 2 == 0);
            }
            set
            {
                using (var key = Registry.CurrentUser.CreateSubKey(ApprovedKey)) key.DeleteValue(TrayApp.AppName, false);
                using (var key = Registry.CurrentUser.CreateSubKey(RunKey))
                {
                    if (value) key.SetValue(TrayApp.AppName, Command);
                    else key.DeleteValue(TrayApp.AppName, false);
                }
            }
        }

        /// The folder may have moved, or a new version run from another one:
        /// the copy the user opened last is the one that starts.
        public static void Refresh()
        {
            try
            {
                var current = Read(RunKey);
                if (current == null || Equals(current, Command)) return;
                using (var key = Registry.CurrentUser.CreateSubKey(RunKey)) key.SetValue(TrayApp.AppName, Command);
            }
            catch (Exception error) when (error is IOException || error is UnauthorizedAccessException) { }
        }

        static object Read(string path)
        {
            using (var key = Registry.CurrentUser.OpenSubKey(path))
                return key == null ? null : key.GetValue(TrayApp.AppName);
        }
    }

    /// The port the server listens on: the one chosen in the tray menu, else
    /// PORT from the app's environment, else 30141.
    static class Port
    {
        const string Default = "30141";
        public const int Min = 1024;
        public const int Max = 65535;

        /// The Fetch standard's bad ports: browsers do not open them, and
        /// Next.js refuses to start on most (its get-reserved-port.js).
        static readonly int[] Reserved =
        {
            1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080,
        };

        public static string Stored
        {
            get { return Settings.Get("Port") is int number && Allowed(number) ? Text(number) : null; }
            set { Settings.Set("Port", int.Parse(value, CultureInfo.InvariantCulture)); }
        }

        public static string Initial
        {
            get { return Stored ?? Environment.GetEnvironmentVariable("PORT") ?? Default; }
        }

        static bool Allowed(int number)
        {
            return number >= Min && number <= Max && !Reserved.Contains(number);
        }

        public static string Text(int number)
        {
            return number.ToString(CultureInfo.InvariantCulture);
        }

        /// Whether something answers on the port already, or Windows keeps it
        /// for itself (Hyper-V and WSL set ranges aside, which can change at
        /// each boot).
        public static bool InUse(string port)
        {
            int number;
            if (!int.TryParse(port, NumberStyles.None, CultureInfo.InvariantCulture, out number) || number <= 0 || number > Max) return false;
            using (var client = new TcpClient())
            {
                try
                {
                    var attempt = client.BeginConnect("127.0.0.1", number, null, null);
                    if (attempt.AsyncWaitHandle.WaitOne(500) && client.Connected) return true;
                }
                catch (SocketException) { }
            }
            var listener = new TcpListener(IPAddress.Loopback, number);
            try
            {
                listener.Start();
                return false;
            }
            catch (SocketException) { return true; }
            finally { listener.Stop(); }
        }

        public static bool Available(int number)
        {
            return Allowed(number) && !InUse(Text(number));
        }

        /// The next port up that the server could take, to suggest.
        public static string Suggestion(string port)
        {
            int start;
            if (!int.TryParse(port, NumberStyles.None, CultureInfo.InvariantCulture, out start)) return "";
            for (var number = start + 1; number <= start + 20; number++)
                if (Available(number)) return Text(number);
            return "";
        }
    }

    /// The npm package's launcher, bin/pi-web.js, under the bundled Node.js:
    /// the server and the commands this app runs.
    sealed class PiWebCommand
    {
        public readonly string Script;
        /// Ends the server once this app is gone (packaging/exit-with-app.cjs).
        public readonly string Preload;
        readonly string mover;
        readonly string payload;
        readonly string nodeDir;
        readonly string node;

        public PiWebCommand(string payload)
        {
            this.payload = payload;
            nodeDir = Path.Combine(payload, "node");
            node = Path.Combine(nodeDir, "node.exe");
            Script = Path.Combine(payload, "app", "node_modules", "@agegr", "pi-web", "bin", "pi-web.js");
            Preload = Path.Combine(payload, "exit-with-app.cjs");
            mover = Path.Combine(payload, "move-old-settings.cjs");
        }

        public bool Complete
        {
            get { return File.Exists(node) && File.Exists(Script) && File.Exists(Preload) && File.Exists(mover); }
        }

        public ProcessStartInfo Info(string arguments)
        {
            var info = new ProcessStartInfo(node, arguments)
            {
                UseShellExecute = false,
                CreateNoWindow = true,
                WorkingDirectory = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),
            };
            var env = info.EnvironmentVariables;
            // The bundled Node comes last: a Node the user installed stays the
            // one their own projects get.
            env["PATH"] = (env["PATH"] ?? "") + ";" + nodeDir;
            // The menu alone decides where the server listens, and Pi Web's own
            // file holds the password: a PI_WEB_HOSTNAME or PI_WEB_PASSWORD this
            // app inherited must not open it to the network or replace that one.
            env.Remove("PI_WEB_HOSTNAME");
            env.Remove("PI_WEB_PASSWORD");
            // Phone access runs the EasyTier that comes with the app.
            env["PI_WEB_EASYTIER"] = Path.Combine(payload, "easytier", "easytier-core.exe");
            return info;
        }

        /// `pi-web set-password --check`: whether Pi Web has a password.
        public bool HasPassword()
        {
            try
            {
                using (var process = Process.Start(Info(Quote(Script) + " set-password --check")))
                {
                    process.WaitForExit();
                    return process.ExitCode == 0;
                }
            }
            catch (Win32Exception) { return false; }
        }

        /// `pi-web set-password`, the password on its input. Null once it is
        /// saved, else why it is not.
        public string SetPassword(string password)
        {
            return Run(Quote(Script) + " set-password", password);
        }

        /// What older versions of this app kept in their own folder goes to
        /// pi's agent folder (packaging/move-old-settings.cjs). Null once done.
        public string MoveOldSettings(string password, bool phoneAccess)
        {
            return Run(Quote(mover) + " " + Quote(Script) + " " + Quote(Path.Combine(Settings.DataDir, "phone-access.json"))
                + (phoneAccess ? " on" : " off"), password);
        }

        string Run(string arguments, string input)
        {
            var info = Info(arguments);
            info.RedirectStandardInput = true;
            info.RedirectStandardError = true;
            info.StandardErrorEncoding = Encoding.UTF8;
            try
            {
                using (var process = Process.Start(info))
                {
                    // Bytes, not the writer, whose encoding is the ANSI code page
                    // (where that is UTF-8, .NET has put a BOM in front already,
                    // which both skip).
                    var bytes = new UTF8Encoding(false).GetBytes(input);
                    process.StandardInput.BaseStream.Write(bytes, 0, bytes.Length);
                    process.StandardInput.Close();
                    var errors = process.StandardError.ReadToEnd().Trim();
                    process.WaitForExit();
                    if (process.ExitCode == 0) return null;
                    return errors != "" ? errors : "exit code " + process.ExitCode.ToString(CultureInfo.InvariantCulture);
                }
            }
            catch (Exception error) when (error is Win32Exception || error is IOException)
            {
                return error.Message;
            }
        }

        static string Quote(string path)
        {
            return "\"" + path + "\"";
        }
    }

    /// Access from other devices: the tray menu's switch has the server listen
    /// on every interface (--hostname 0.0.0.0), never without Pi Web's
    /// password (`pi-web set-password`).
    static class RemoteAccess
    {
        /// Short enough to type on a phone; pi-web throttles wrong passwords
        /// (lib/auth-throttle.ts), which is what keeps guessing slow.
        public const int MinimumLength = 8;
        static readonly byte[] Entropy = Encoding.UTF8.GetBytes("io.github.agegr.pi-web remote access");

        public static bool Enabled
        {
            get { return Settings.Get("RemoteAccess") is int on && on == 1; }
            set { Settings.Set("RemoteAccess", value ? 1 : 0); }
        }

        /// The password older versions of this app kept, encrypted for this
        /// Windows user (DPAPI). They still read it, so it stays.
        public static string OldPassword
        {
            get
            {
                try
                {
                    var stored = File.ReadAllBytes(Path.Combine(Settings.DataDir, "remote-access-password"));
                    var text = Encoding.UTF8.GetString(ProtectedData.Unprotect(stored, Entropy, DataProtectionScope.CurrentUser));
                    return text.Length > 0 ? text : null;
                }
                catch (IOException) { return null; }
                catch (UnauthorizedAccessException) { return null; }
                catch (CryptographicException) { return null; }
            }
        }

        /// The IPv4 addresses other devices can reach, as pi-web prints them
        /// under "Reachable at" (bin/network-addresses.js).
        public static List<string> Addresses()
        {
            var found = new List<string>();
            foreach (var network in NetworkInterface.GetAllNetworkInterfaces())
            {
                if (network.OperationalStatus != OperationalStatus.Up
                    || network.NetworkInterfaceType == NetworkInterfaceType.Loopback
                    || network.NetworkInterfaceType == NetworkInterfaceType.Tunnel) continue;
                foreach (var unicast in network.GetIPProperties().UnicastAddresses)
                {
                    var address = unicast.Address;
                    if (address.AddressFamily != AddressFamily.InterNetwork || IPAddress.IsLoopback(address)) continue;
                    var text = address.ToString();
                    if (!found.Contains(text)) found.Add(text);
                }
            }
            return found;
        }
    }

    /// What the release's file for this app says of its zip, as
    /// packaging/update-feed.mjs writes it.
    [DataContract]
    sealed class AvailableUpdate
    {
        [DataMember(Name = "version")] public string Version = null;
        [DataMember(Name = "url")] public string Url = null;
    }

    /// The file the latest published release (a draft is not one) of the
    /// repository carries for this app: Pi-Web-windows-<arch>.json.
    sealed class UpdateCheck
    {
        /// Set PI_WEB_UPDATE_URL to try it against a local copy of the feed.
        readonly string feed = Environment.GetEnvironmentVariable("PI_WEB_UPDATE_URL")
            ?? "https://github.com/agegr/pi-web/releases/latest/download/Pi-Web-windows-" + Arch + ".json";
        static readonly HttpClient Http = CreateClient();

        public AvailableUpdate Available { get; private set; }

        static HttpClient CreateClient()
        {
            var client = new HttpClient { Timeout = TimeSpan.FromSeconds(30) };
            client.DefaultRequestHeaders.UserAgent.ParseAdd("Pi-Web/" + Current);
            return client;
        }

        public static string Current
        {
            get
            {
                var info = FileVersionInfo.GetVersionInfo(Application.ExecutablePath);
                return info.FileMajorPart + "." + info.FileMinorPart + "." + info.FileBuildPart;
            }
        }

        /// The architecture this copy was built for (payload\arch, written by
        /// build-app.sh), so an x64 copy on an Arm PC stays x64.
        static string Arch
        {
            get
            {
                try
                {
                    var file = Path.Combine(Path.GetDirectoryName(Application.ExecutablePath), "payload", "arch");
                    return File.ReadAllText(file).Trim();
                }
                catch (IOException) { return "x64"; }
            }
        }

        /// Null when the latest release is not newer than this app. Throws
        /// when that cannot be told: offline, a feed in another shape, or a
        /// release without this app's file.
        public async Task<AvailableUpdate> Latest()
        {
            var json = await Http.GetStringAsync(feed);
            AvailableUpdate update;
            using (var stream = new MemoryStream(Encoding.UTF8.GetBytes(json)))
                update = (AvailableUpdate)new DataContractJsonSerializer(typeof(AvailableUpdate)).ReadObject(stream);
            if (update.Version == null || update.Url == null) throw new InvalidDataException("no version or url in the feed");
            if (!IsNewer(update.Version, Current)) return null;
            Available = update;
            return Available;
        }

        public static bool IsNewer(string candidate, string current)
        {
            var a = Parts(candidate);
            var b = Parts(current);
            for (var i = 0; i < Math.Max(a.Length, b.Length); i++)
            {
                var x = i < a.Length ? a[i] : 0;
                var y = i < b.Length ? b[i] : 0;
                if (x != y) return x > y;
            }
            return false;
        }

        static int[] Parts(string version)
        {
            return version.Split('.').Select(part =>
            {
                int number;
                return int.TryParse(part, NumberStyles.None, CultureInfo.InvariantCulture, out number) ? number : 0;
            }).ToArray();
        }
    }

    /// A port the server can take, or the current one unchanged.
    static class PortDialog
    {
        public static string Ask(string title, string detail, string button, string initial, string current)
        {
            var text = initial;
            string problem = null;
            while (true)
            {
                using (var form = Dialog.NewForm())
                {
                    var layout = Dialog.NewLayout(form, title, detail);
                    if (problem != null) Dialog.AddProblem(layout, problem);
                    var box = new TextBox { Text = text, Width = 300, Margin = new Padding(0, 12, 0, 0) };
                    layout.Controls.Add(box);
                    var ok = false;
                    Dialog.AddButtons(form, layout, new[] { button, L.T("button.cancel") }, index => ok = index == 0);
                    form.ActiveControl = box;
                    form.ShowDialog();
                    if (!ok) return null;
                    text = box.Text.Trim();
                }
                int number;
                if (!int.TryParse(text, NumberStyles.None, CultureInfo.InvariantCulture, out number)
                    || number < Port.Min || number > Port.Max)
                    problem = L.T("port.invalid");
                else if (Port.Text(number) == current || Port.Available(number))
                    return Port.Text(number);
                else
                    problem = L.T("port.unavailable", Port.Text(number));
            }
        }
    }

    /// A password typed twice, at least RemoteAccess.MinimumLength long.
    static class PasswordDialog
    {
        public static string Ask(string title, string detail, string button)
        {
            string problem = null;
            while (true)
            {
                string first, second;
                if (!Show(title, detail, problem, button, out first, out second)) return null;
                if (first.Length < RemoteAccess.MinimumLength)
                    problem = L.T("remote.tooShort", RemoteAccess.MinimumLength.ToString(CultureInfo.InvariantCulture));
                else if (first != second)
                    problem = L.T("remote.mismatch");
                else
                    return first;
            }
        }

        static bool Show(string title, string detail, string problem, string button, out string first, out string second)
        {
            using (var form = Dialog.NewForm())
            {
                var layout = Dialog.NewLayout(form, title, detail);
                if (problem != null) Dialog.AddProblem(layout, problem);
                var one = new TextBox { UseSystemPasswordChar = true, Width = 300, Margin = new Padding(0, 12, 0, 0) };
                var two = new TextBox { UseSystemPasswordChar = true, Width = 300, Margin = new Padding(0, 6, 0, 0) };
                Dialog.Cue(one, L.T("remote.password", RemoteAccess.MinimumLength.ToString(CultureInfo.InvariantCulture)));
                Dialog.Cue(two, L.T("remote.repeat"));
                layout.Controls.Add(one);
                layout.Controls.Add(two);
                var ok = false;
                Dialog.AddButtons(form, layout, new[] { button, L.T("button.cancel") }, index => ok = index == 0);
                form.ActiveControl = one;
                form.ShowDialog();
                first = one.Text;
                second = two.Text;
                return ok;
            }
        }
    }
}
