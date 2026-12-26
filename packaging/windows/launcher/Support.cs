// The tray app's settings, remote access, update check and password dialog.

using System;
using System.Collections.Generic;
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

        /// The update whose red dot the user has seen (opened the menu on).
        public static string SeenUpdateVersion
        {
            get { return Get("SeenUpdateVersion") as string; }
            set { Set("SeenUpdateVersion", value); }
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

    /// Access from other devices: the tray menu's switch binds the server to
    /// every interface (PI_WEB_HOSTNAME=0.0.0.0) behind a password the user
    /// sets (PI_WEB_PASSWORD). Never one without the other.
    ///
    /// The password is kept encrypted for this Windows user (DPAPI), so only
    /// their login can read it back, and an app update does not lose it.
    static class RemoteAccess
    {
        /// Short enough to type on a phone; pi-web throttles wrong passwords
        /// (lib/auth-throttle.ts), which is what keeps guessing slow.
        public const int MinimumLength = 8;
        static readonly byte[] Entropy = Encoding.UTF8.GetBytes("io.github.agegr.pi-web remote access");

        static string PasswordPath
        {
            get { return Path.Combine(Settings.DataDir, "remote-access-password"); }
        }

        public static bool Enabled
        {
            get { return Settings.Get("RemoteAccess") is int on && on == 1 && Password != null; }
            set { Settings.Set("RemoteAccess", value ? 1 : 0); }
        }

        public static string Password
        {
            get
            {
                try
                {
                    var plain = ProtectedData.Unprotect(File.ReadAllBytes(PasswordPath), Entropy, DataProtectionScope.CurrentUser);
                    var text = Encoding.UTF8.GetString(plain);
                    return text.Length > 0 ? text : null;
                }
                catch (IOException) { return null; }
                catch (UnauthorizedAccessException) { return null; }
                catch (CryptographicException) { return null; }
            }
            set
            {
                Directory.CreateDirectory(Settings.DataDir);
                File.WriteAllBytes(PasswordPath,
                    ProtectedData.Protect(Encoding.UTF8.GetBytes(value), Entropy, DataProtectionScope.CurrentUser));
            }
        }

        /// The password that turns access on when there is none. It starts
        /// with both switches off: one stored next to a password that is gone
        /// since (deleted with its folder, say) must not come back on with
        /// this one.
        public static void SetFirstPassword(string password)
        {
            Enabled = false;
            PhoneAccess.Enabled = false;
            Password = password;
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

    sealed class AvailableUpdate
    {
        public string Version;
        public string Url;
    }

    /// The latest published release (a draft is not one) of the repository,
    /// and this app's zip in it: Pi-Web-windows-<arch>.zip.
    sealed class UpdateCheck
    {
        /// Set PI_WEB_UPDATE_URL to try it against a local copy of the feed.
        readonly string feed = Environment.GetEnvironmentVariable("PI_WEB_UPDATE_URL")
            ?? "https://api.github.com/repos/agegr/pi-web/releases/latest";
        static readonly HttpClient Http = CreateClient();

        public AvailableUpdate Available { get; private set; }

        static HttpClient CreateClient()
        {
            var client = new HttpClient { Timeout = TimeSpan.FromSeconds(30) };
            // api.github.com refuses a request without one.
            client.DefaultRequestHeaders.UserAgent.ParseAdd("Pi-Web/" + Current);
            client.DefaultRequestHeaders.Accept.ParseAdd("application/vnd.github+json");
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
        /// when that cannot be told: offline, rate-limited, a feed in another
        /// shape, or a newer release without this app's zip.
        public async Task<AvailableUpdate> Latest()
        {
            var json = await Http.GetStringAsync(feed);
            Release release;
            using (var stream = new MemoryStream(Encoding.UTF8.GetBytes(json)))
                release = (Release)new DataContractJsonSerializer(typeof(Release)).ReadObject(stream);
            if (release.Tag == null) throw new InvalidDataException("no tag_name in the feed");
            var version = release.Tag.TrimStart('v');
            if (!IsNewer(version, Current)) return null;
            var name = "Pi-Web-windows-" + Arch + ".zip";
            var asset = (release.Assets ?? new Asset[0]).FirstOrDefault(a => a.Name == name);
            if (asset == null || asset.Url == null) throw new InvalidDataException("no " + name + " in " + release.Tag);
            Available = new AvailableUpdate { Version = version, Url = asset.Url };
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

        [DataContract]
        sealed class Release
        {
            [DataMember(Name = "tag_name")] public string Tag = null;
            [DataMember(Name = "assets")] public Asset[] Assets = null;
        }

        [DataContract]
        sealed class Asset
        {
            [DataMember(Name = "name")] public string Name = null;
            [DataMember(Name = "browser_download_url")] public string Url = null;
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
