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
- The app has no window. It lives in the notification area (the system tray) as the Pi Web icon: click it to open Pi Web, right-click it for Open Pi Web, Show Server Log, Allow Access from Other Devices, Change Password, Port, Start at Login, the version, Check for Updates and Quit Pi Web. Windows may tuck it under the **^** arrow; drag it out to keep it in view. A notification says so the first time you open the app.
- Run Pi Web.exe again while it runs and it opens the page.
- Quit stops the server. Ending Pi Web.exe any other way, Task Manager included, stops it too.
- If its port is already taken, most often by a Pi Web started with `npx` or `pi-web`, the app offers to open what runs there or to use another port.
- **Port: 30141…** in the tray icon's menu changes the port. Pi Web restarts at the new address; bookmarks, an installed web app (PWA) and what the browser keeps for Pi Web, such as the theme, stay with the old one.
- **Start at Login** in the tray icon's menu starts Pi Web each time you sign in to Windows, without opening the page: click the icon to open it. Task Manager lists it under Startup apps, where you can turn it off too. After a restart, Pi Web answers only once you have signed in.
- Menus follow the Windows display language: English, Simplified and Traditional Chinese, Japanese, Korean, Russian, Arabic and French.

Pi Web for Windows reads and writes the same `%USERPROFILE%\.pi\agent` as the `pi` CLI and the npm version of Pi Web: sessions, settings, models and plugins are shared. The app's own Node.js comes last in the `PATH` its commands see: a Node.js you installed stays the one your projects use.

## Access from Other Devices

To use Pi Web from a phone or tablet on the same Wi-Fi, choose **Allow Access from Other Devices** in the tray icon's menu. Without a password, it asks you to set one of at least 8 characters first. Pi Web restarts listening on the network; the menu then copies its address (`http://<this PC's address>:<port>`). Choose the item again to turn it off. The first time, Windows Defender Firewall asks whether node.exe may accept connections: allow it on private networks.

Anyone on that network who has the password can run commands on this PC, and the connection is not encrypted: turn it on only on a network you trust, and use [phone access](#phone-access) or a trusted VPN to reach Pi Web from elsewhere. A sleeping PC does not answer.

## The Password

Once a password is set, Pi Web asks for it in every browser, this PC's included, whether access from other devices is on or not. **Change Password…** in the tray icon's menu sets a new one, also when you have forgotten the old one. Pi Web keeps running: every device signs in again with the new password, and phones stay set up. To go without a password, remove it in Pi Web's Settings.

The password is kept as plain text in `%USERPROFILE%\.pi\agent\pi-web-password`, in your own profile folder like pi's `auth.json`, and shared with `pi-web` from npm.

## Phone Access

To use Pi Web from a phone away from home, open **Settings › Phone access** in Pi Web. It asks for a password if there is none, turns phone access on and shows the code to scan with the [Pi Web app for Android](https://github.com/agegr/pi-web-android/releases/latest). The app brings EasyTier, which carries the connection, along: nothing is downloaded. Windows Defender Firewall may ask about easytier-core.exe: allowing it makes a direct connection more likely. Phones set up with an earlier version keep working.

The network's key is kept in `%USERPROFILE%\.pi\agent\pi-web-phone-access.json`, in your own profile folder.

## The Tray Menu and `pi-web`

The tray icon's menu starts the same server as the `pi-web` command, and its items are that command's options: **Port** is `--port`, **Allow Access from Other Devices** is `--hostname 0.0.0.0` (off: `--hostname 127.0.0.1`), and **Change Password…** runs `pi-web set-password`. A `PI_WEB_HOSTNAME` or `PI_WEB_PASSWORD` in your environment does not apply to the app: the menu and the password file decide.

## Updates

When a new version is released, a red dot appears on the tray icon, and **Check for Updates…** in its menu becomes **Download Pi Web <version>…**. The dot goes once you open the menu; the item stays until you update. Downloading opens the new zip in your browser. Then quit Pi Web and extract the zip over your Pi Web folder: Windows keeps a running app's files locked, so the app does not replace itself.

Pi Web looks for a new version when it starts and once a day; **Check for Updates…** looks right away. The version above it opens the [releases page](https://github.com/agegr/pi-web/releases), with what changed in each version.

## Files

| Path | What |
| --- | --- |
| The `Pi Web` folder you extracted | The app, with its Node.js and Pi Web |
| `%LOCALAPPDATA%\Pi Web\remote-access-password`, `phone-access.json` | The password and the phone access key of older versions. This one copied them to pi's folder at its first start; they stay for going back |
| `HKEY_CURRENT_USER\Software\Pi Web` | The app's switches |
| `%LOCALAPPDATA%\Pi Web\Logs\server.log` | The last run's server log (tray icon → Show Server Log) |
| `%USERPROFILE%\.pi\agent\` | pi's data, shared with the CLI, the password (`pi-web-password`) and the phone access key (`pi-web-phone-access.json`) included |

To uninstall, turn off **Start at Login** if you use it, then quit Pi Web and delete the `Pi Web` folder (Shift+Delete skips the Recycle Bin and is much faster for its thousands of files), `%LOCALAPPDATA%\Pi Web` and the registry key `HKEY_CURRENT_USER\Software\Pi Web`. Leave `%USERPROFILE%\.pi\agent` unless you want to remove pi's data too.

## Building It

`packaging/windows/build-app.sh` builds the zip (the launcher needs the .NET SDK and the Visual Studio C++ tools); `.github/workflows/windows-app.yml` runs it for each release and starts the result. See the script's header for its options.
