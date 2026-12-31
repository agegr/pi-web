# Pi Web for Windows

Pi Web for Windows starts the Pi Web server and opens Pi Web in your browser.

[简体中文](./windows-app.zh-CN.md)

## Install

1. Download the zip for your PC:
   - [x64 (most PCs)](https://github.com/agegr/pi-web/releases/latest/download/Pi-Web-windows-x64.zip)
   - [Arm64 (Snapdragon and other Arm PCs)](https://github.com/agegr/pi-web/releases/latest/download/Pi-Web-windows-arm64.zip)

   Not sure which? Settings → System → About: **System type** says x64 or ARM.
2. Right-click the zip → **Extract All…**, and extract it to a folder you keep, such as your user folder. Not Program Files: Pi Web writes inside its own folder. The zip holds thousands of small files, which Windows' own extractor takes minutes over; [7-Zip](https://www.7-zip.org/), if you have it, is much faster.
3. Open the **Pi Web** folder and run **Pi Web.exe**. To start it from the Start menu, right-click it → **Pin to Start**.

It needs Windows 10 or 11.

## The First Launch

The app is not signed with a Windows code-signing certificate, so Microsoft Defender SmartScreen may stop the first launch with "Windows protected your PC". Click **More info**, then **Run anyway**. This happens once.

## Shell Commands

pi runs commands through Bash, which Windows does not have. Either install [Git for Windows](https://git-scm.com/download/win), which brings Git Bash, or turn on **Use PowerShell instead of Bash** in Pi Web's Settings → General.

## Using It

- Pi Web opens in your default browser.
- The app has no window. It lives in the notification area (the system tray) as the Pi Web icon: click it to open Pi Web, right-click it for Open Pi Web, Show Server Log, Port, Start at Login, the version, Check for Updates and Quit Pi Web. Windows may tuck it under the **^** arrow; drag it out to keep it in view.
- Run Pi Web.exe again while it runs and it opens the page.
- Quit stops the server. Ending Pi Web.exe any other way, Task Manager included, stops it too.
- If its port is already taken, most often by a Pi Web started with `npx` or `pi-web`, the app offers to open what runs there or to use another port.
- **Port: 30141…** in the tray icon's menu changes the port. Pi Web restarts at the new address; bookmarks, an installed web app (PWA) and what the browser keeps for Pi Web, such as the theme, stay with the old one.
- **Start at Login** in the tray icon's menu starts Pi Web each time you sign in to Windows, without opening the page: click the icon to open it. Task Manager lists it under Startup apps, where you can turn it off too. After a restart, Pi Web answers only once you have signed in.
- Menus follow the Windows display language: English, Simplified and Traditional Chinese, Korean and Russian.

Pi Web for Windows reads and writes the same `%USERPROFILE%\.pi\agent` as the `pi` CLI and the npm version of Pi Web: sessions, settings, models and plugins are shared. The app's own Node.js comes last in the `PATH` its commands see: a Node.js you installed stays the one your projects use.

## Access from Other Devices

To use Pi Web from a phone or tablet on the same Wi-Fi, choose **Allow Access from Other Devices** in the tray icon's menu and set a password of at least 8 characters. Pi Web restarts listening on the network; the menu then copies its address (`http://<this PC's address>:<port>`) and changes the password. Every browser signs in once with it, this PC's included. Choose the item again to turn it off. The first time, Windows Defender Firewall asks whether node.exe may accept connections: allow it on private networks.

Anyone on that network who has the password can run commands on this PC, and the connection is not encrypted: turn it on only on a network you trust, and use [phone access](#phone-access-from-anywhere) or a trusted VPN to reach Pi Web from elsewhere. A sleeping PC does not answer. The password is kept encrypted for your Windows account in `%LOCALAPPDATA%\Pi Web\remote-access-password`.

## Phone Access from Anywhere

This feature is in beta: expect rough edges, and [report what goes wrong](https://github.com/agegr/pi-web/issues).

To use Pi Web from an Android phone away from home, choose **Phone Access from Anywhere (Beta)** in the tray icon's menu and set a password (the one for other devices, if you have set it). Pi Web restarts, and a page opens that sets the phone up. Install the [Pi Web app for Android](https://github.com/agegr/pi-web-android/releases/latest) (Android 10 or later) on the phone and scan the code on the page with it: it connects and signs in by itself. It keeps several computers and switches between them.

The EasyTier app works too:

1. Install [EasyTier](https://easytier.cn/en/guide/download.html) on the phone.
2. On the page, open **Option 2: EasyTier app on Android**, scan the code there with the camera and copy the text, or choose **Copy Configuration** and send the text to the phone. In EasyTier, add a new network, choose **Edit as File**, replace everything there with the text, save it and run the network.
3. Open `http://127.0.0.1:<port>` in the phone's browser and sign in. The browser treats this address as secure, so it can install Pi Web as an app.

On an iPhone, use [EasyTier](https://apps.apple.com/app/easytier/id6788989728) from the App Store (paid, iOS 16 or later, not sold in mainland China). Download the configuration on the page and send the file to the iPhone, with AirDrop for example; in EasyTier, choose **Import Config** under **Management**. Or copy the configuration over, create a network there, choose **Edit in Text**, replace everything and save. Connect, then open the same address in Safari and sign in. Do not scan the code with the iPhone's camera: it offers to search the web for the text, which holds the network's key. This way has not been tried on a real iPhone.

**Connect a Phone…** in the tray icon's menu opens the page again. It lists the connected phones, each with the way it comes (directly, with the time there and back, or relayed by a node), and the nodes. There you also create a new key, which locks out every phone set up before, and change the nodes: a phone with the Pi Web app gets the new ones by itself when it connects within 30 days, one with the EasyTier app has to be set up again.

- **How it connects**: [EasyTier](https://github.com/EasyTier/EasyTier), which comes with the app, connects the two directly and encrypts the connection. Servers, the nodes, introduce them, and one of them is enough. Most home and mobile networks allow a direct connection. Some do not: the traffic then goes through a default node, which cannot read it. That is slower; a node of your own that relays, or another VPN such as [Tailscale](https://tailscale.com/), can be faster.
- **What it opens**: only Pi Web's port and the one the Pi Web app uses, only to phones that have the key, and only behind the password. Pi Web itself stays on `127.0.0.1`. EasyTier listens on a port of its own and may ask your router to open that one (UPnP). Windows Defender Firewall may ask about easytier-core.exe: allowing it makes a direct connection more likely.
- **Keep the codes and the configuration to yourself**: whoever has the network's key can join the network and pose as this computer. The Pi Web app notices and refuses; the EasyTier app does not, and would send your sign-in there. If one got out, choose **Create a New Key** on the page and set the phones up again.
- With the EasyTier app, EasyTier must keep running on the phone; exempt it from battery optimization if Android stops it. On Android this leaves the phone's one VPN slot free: keep **No TUN Mode** on. On an iPhone, EasyTier is a VPN itself, and another one disconnects.
- After you change Pi Web's port, set the phone up again. A sleeping PC does not answer.

The network's key is kept in `%LOCALAPPDATA%\Pi Web\phone-access.json`, in your own profile folder.

## Updates

When a new version is released, a red dot appears on the tray icon, and **Check for Updates…** in its menu becomes **Download Pi Web <version>…**. The dot goes once you open the menu; the item stays until you update. Downloading opens the new zip in your browser. Then quit Pi Web and extract the zip over your Pi Web folder: Windows keeps a running app's files locked, so the app does not replace itself.

Pi Web looks for a new version when it starts and once a day; **Check for Updates…** looks right away. The version above it opens the [releases page](https://github.com/agegr/pi-web/releases), with what changed in each version.

## Files

| Path | What |
| --- | --- |
| The `Pi Web` folder you extracted | The app, with its Node.js and Pi Web |
| `%LOCALAPPDATA%\Pi Web\remote-access-password` | The password for other devices, encrypted, when you set one |
| `%LOCALAPPDATA%\Pi Web\phone-access.json` | The key of the phone access network, once you turn it on |
| `HKEY_CURRENT_USER\Software\Pi Web` | The app's switches |
| `%LOCALAPPDATA%\Pi Web\Logs\server.log` | The last run's server log (tray icon → Show Server Log) |
| `%LOCALAPPDATA%\Pi Web\Logs\phone-access.log` | The last run's phone access log |
| `%USERPROFILE%\.pi\agent\` | pi's data, shared with the CLI |

To uninstall, turn off **Start at Login** if you use it, then quit Pi Web and delete the `Pi Web` folder (Shift+Delete skips the Recycle Bin and is much faster for its thousands of files), `%LOCALAPPDATA%\Pi Web` and the registry key `HKEY_CURRENT_USER\Software\Pi Web`. Leave `%USERPROFILE%\.pi\agent` unless you want to remove pi's data too.

## Building It

`packaging/windows/build-app.sh` builds the zip (the launcher needs the .NET SDK and the Visual Studio C++ tools); `.github/workflows/windows-app.yml` runs it for each release and starts the result. See the script's header for its options.
