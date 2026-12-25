# Pi Web for Mac

Pi Web.app starts the Pi Web server and opens Pi Web in your browser.

[简体中文](./macos-app.zh-CN.md)

## Install

1. Download the zip for your Mac:
   - [Apple silicon (M1 and later)](https://github.com/agegr/pi-web/releases/latest/download/Pi-Web-macos-arm64.zip)
   - [Intel](https://github.com/agegr/pi-web/releases/latest/download/Pi-Web-macos-x64.zip)

   Not sure which? Apple menu → About This Mac: **Chip** means Apple silicon, **Processor** means Intel.
2. Open the zip and drag **Pi Web** into **Applications**.
3. Open Pi Web from Applications.

The app needs macOS 13.5 or later.

## The First Launch

The app is not notarized by Apple, so macOS stops the first launch with a message that Apple could not verify Pi Web. This happens once:

1. Click **Done** in that message.
2. Open **System Settings → Privacy & Security** and scroll to **Security**. Next to the line about Pi Web, click **Open Anyway**.
3. Click **Open Anyway** again in the next message and enter your password.

The button appears for about an hour after the blocked launch; if it is gone, open Pi Web again and repeat. Updates from the app itself skip this step.

If macOS says Pi Web **is damaged**, the download is incomplete. Download it again.

## Using It

- Pi Web opens in your default browser. The first start takes up to half a minute, the next ones about a second.
- The app has no window and no Dock icon. It lives in the menu bar as **π**: Open Pi Web, Show Server Log, Port, Start at Login, the version, Check for Updates, Quit Pi Web. If you installed Pi Web as an app from the browser (PWA), that is the one Pi Web icon in the Dock.
- Open Pi Web.app again while it runs and it opens the page. This also works when the menu bar hides the π.
- A browser bookmark to `piweb://open` opens Pi Web: if neither the app nor a `pi-web` server is running, the app starts and opens the page; if Pi Web already answers on the port, it just opens the page. The browser asks once whether to open Pi Web. Only `piweb://open` is accepted.
- Quit from the π menu stops the server.
- If its port is already taken, most often by a Pi Web started with `npx` or `pi-web`, the app offers to open what runs there or to use another port.
- **Port: 30141…** in the π menu changes the port. Pi Web restarts at the new address; bookmarks, an installed web app (PWA) and what the browser keeps for Pi Web, such as the theme, stay with the old one.
- **Start at Login** in the π menu starts Pi Web each time you log in, without opening the page: choose Open Pi Web in the π menu when you need it. macOS lists it under System Settings → General → Login Items, where you can turn it off too. After a restart, Pi Web answers only once you have logged in.
- Menus follow the macOS language: English, Simplified and Traditional Chinese, Korean and Russian.

Pi Web.app reads and writes the same `~/.pi/agent` as the `pi` CLI and the npm version of Pi Web: sessions, settings, models and plugins are shared.

Commands the agent and the terminal run see the same environment as a shell in Terminal: the `PATH` and variables your `~/.zprofile` and `~/.zshrc` set, so tools from Homebrew, nvm or conda and API keys you export there work. The app reads them when the server starts: after editing those files, quit Pi Web from the π menu and open it again. The app's own Node.js comes last in that `PATH`: a Node.js you installed stays the one your projects use.

## Access from Other Devices

To use Pi Web from a phone or tablet on the same Wi-Fi, choose **Allow Access from Other Devices** in the π menu and set a password of at least 8 characters. Pi Web restarts listening on the network; the π menu then copies its address (`http://<this Mac's address>:<port>`) and changes the password. Every browser signs in once with it, this Mac's included. Choose the item again to turn it off.

Anyone on that network who has the password can run commands on this Mac, and the connection is not encrypted: turn it on only on a network you trust, and use a trusted VPN to reach Pi Web from elsewhere. A sleeping Mac does not answer. The password is kept in `~/Library/Application Support/Pi Web/remote-access-password`, readable by your user only.

## Updates

When a new version is released, a red dot appears on the π in the menu bar, and **Check for Updates…** in the π menu becomes **Update to <version>…**. The dot goes once you open the menu; the item stays until you update. Updating downloads the new app, checks it, restarts Pi Web (running sessions stop) and keeps the pages you have open. The app must be in a folder you can write to, such as Applications: one opened straight from Downloads cannot replace itself, and says so.

Pi Web looks for a new version when it starts and once a day; **Check for Updates…** looks right away. The version above it opens the [releases page](https://github.com/agegr/pi-web/releases), with what changed in each version.

## Files

| Path | What |
| --- | --- |
| `/Applications/Pi Web.app` | The app |
| `~/Library/Caches/Pi Web/runtime/` | The server's copy of Node.js and Pi Web, made at the first start of each version. A cache: Time Machine skips it, and the app makes it again if it is gone |
| `~/Library/Application Support/Pi Web/` | The password for other devices, when you set one |
| `~/Library/Application Support/Pi Web/remote-access-password` | The password for other devices, when you set one |
| `~/Library/Logs/Pi Web/server.log` | The last run's server log (π → Show Server Log) |
| `~/.pi/agent/` | pi's data, shared with the CLI |

To uninstall, quit Pi Web and move the app to the Trash. What stays is small, apart from the runtime copy, a cache that cache cleaners remove too; to remove everything, also delete `~/Library/Caches/Pi Web`, `~/Library/Application Support/Pi Web` and `~/Library/Logs/Pi Web`. Leave `~/.pi/agent` unless you want to remove pi's data too.

## Building It

`packaging/macos/build-app.sh` builds the app and its zip; `.github/workflows/macos-app.yml` runs it for each release. See the script's header for its options.
