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

Or, in place of these steps, run this in Terminal after dragging Pi Web into Applications and before opening it:

```bash
xattr -dr com.apple.quarantine "/Applications/Pi Web.app"
```

It removes the mark a browser puts on a download, for Pi Web only, so macOS does not check who made the app. Use it only for a zip from the links above.

If macOS says Pi Web **is damaged**, the download is incomplete. Download it again.

## Using It

- Pi Web opens in your default browser. The first start takes up to half a minute, the next ones about a second.
- The app has no window and no Dock icon. It lives in the menu bar as **π**: Open Pi Web, Show Server Log, Port, Start at Login, the version, Check for Updates, Quit Pi Web. If you installed Pi Web as an app from the browser (PWA), that is the one Pi Web icon in the Dock.
- Open Pi Web.app again while it runs and it opens the page. This also works when the menu bar hides the π.
- Quit from the π menu stops the server.
- If its port is already taken, most often by a Pi Web started with `npx` or `pi-web`, the app offers to open what runs there or to use another port.
- **Port: 30141…** in the π menu changes the port. Pi Web restarts at the new address; bookmarks, an installed web app (PWA) and what the browser keeps for Pi Web, such as the theme, stay with the old one.
- **Start at Login** in the π menu starts Pi Web each time you log in, without opening the page: choose Open Pi Web in the π menu when you need it. macOS lists it under System Settings → General → Login Items, where you can turn it off too. After a restart, Pi Web answers only once you have logged in.
- Menus follow the macOS language: English, Simplified and Traditional Chinese, Korean and Russian.

Pi Web.app reads and writes the same `~/.pi/agent` as the `pi` CLI and the npm version of Pi Web: sessions, settings, models and plugins are shared.

Commands the agent and the terminal run see the same environment as a shell in Terminal: the `PATH` and variables your `~/.zprofile` and `~/.zshrc` set, so tools from Homebrew, nvm or conda and API keys you export there work. The app reads them when the server starts: after editing those files, quit Pi Web from the π menu and open it again. The app's own Node.js comes last in that `PATH`: a Node.js you installed stays the one your projects use.

## Access from Other Devices

To use Pi Web from a phone or tablet on the same Wi-Fi, choose **Allow Access from Other Devices** in the π menu and set a password of at least 8 characters. Pi Web restarts listening on the network; the π menu then copies its address (`http://<this Mac's address>:<port>`) and changes the password. Every browser signs in once with it, this Mac's included. Choose the item again to turn it off.

Anyone on that network who has the password can run commands on this Mac, and the connection is not encrypted: turn it on only on a network you trust, and use [phone access](#phone-access-from-anywhere) or a trusted VPN to reach Pi Web from elsewhere. A sleeping Mac does not answer. The password is kept in `~/Library/Application Support/Pi Web/remote-access-password`, readable by your user only.

## Phone Access from Anywhere

This feature is in beta: expect rough edges, and [report what goes wrong](https://github.com/agegr/pi-web/issues).

To use Pi Web from an Android phone away from home, choose **Phone Access from Anywhere (Beta)** in the π menu and set a password (the one for other devices, if you have set it). Pi Web restarts, and a page opens that sets the phone up. Install the [Pi Web app for Android](https://github.com/agegr/pi-web-android/releases/latest) (Android 10 or later) on the phone and scan the code on the page with it: it connects and signs in by itself. It keeps several computers and switches between them.

The EasyTier app works too:

1. Install [EasyTier](https://easytier.cn/en/guide/download.html) on the phone.
2. On the page, open **Option 2: EasyTier app on Android**, scan the code there with the camera and copy the text, or choose **Copy Configuration** and send the text to the phone. In EasyTier, add a new network, choose **Edit as File**, replace everything there with the text, save it and run the network.
3. Open `http://127.0.0.1:<port>` in the phone's browser and sign in. The browser treats this address as secure, so it can install Pi Web as an app.

On an iPhone, use [EasyTier](https://apps.apple.com/app/easytier/id6788989728) from the App Store (paid, iOS 16 or later, not sold in mainland China). Download the configuration on the page and send the file to the iPhone, with AirDrop for example; in EasyTier, choose **Import Config** under **Management**. Or copy the configuration over, create a network there, choose **Edit in Text**, replace everything and save. Connect, then open the same address in Safari and sign in. Do not scan the code with the iPhone's camera: it offers to search the web for the text, which holds the network's key. This way has not been tried on a real iPhone.

**Connect a Phone…** in the π menu opens the page again. It lists the connected phones, each with the way it comes (directly, with the time there and back, or relayed by a node), and the nodes. There you also create a new key, which locks out every phone set up before, and change the nodes: a phone with the Pi Web app gets the new ones by itself when it connects within 30 days, one with the EasyTier app has to be set up again.

- **How it connects**: [EasyTier](https://github.com/EasyTier/EasyTier), which comes with the app, connects the two directly and encrypts the connection. Servers, the nodes, introduce them, and one of them is enough. Most home and mobile networks allow a direct connection. Some do not: the traffic then goes through a default node, which cannot read it. That is slower; a node of your own that relays, or another VPN such as [Tailscale](https://tailscale.com/), can be faster.
- **What it opens**: only Pi Web's port and the one the Pi Web app uses, only to phones that have the key, and only behind the password. Pi Web itself stays on `127.0.0.1`. EasyTier listens on a port of its own and may ask your router to open that one (UPnP).
- **Keep the codes and the configuration to yourself**: whoever has the network's key can join the network and pose as this computer. The Pi Web app notices and refuses; the EasyTier app does not, and would send your sign-in there. If one got out, choose **Create a New Key** on the page and set the phones up again.
- With the EasyTier app, EasyTier must keep running on the phone; exempt it from battery optimization if Android stops it. On Android this leaves the phone's one VPN slot free: keep **No TUN Mode** on. On an iPhone, EasyTier is a VPN itself, and another one disconnects.
- After you change Pi Web's port, set the phone up again. A sleeping Mac does not answer.

The network's key is kept in `~/Library/Application Support/Pi Web/phone-access.json`, readable by your user only.

## Updates

When a new version is released, a red dot appears on the π in the menu bar, and **Check for Updates…** in the π menu becomes **Update to <version>…**. The dot goes once you open the menu; the item stays until you update. Updating downloads the new app, checks it, restarts Pi Web (running sessions stop) and keeps the pages you have open. The app must be in a folder you can write to, such as Applications: one opened straight from Downloads cannot replace itself, and says so.

Pi Web looks for a new version when it starts and once a day; **Check for Updates…** looks right away. The version above it opens the [releases page](https://github.com/agegr/pi-web/releases), with what changed in each version.

## Files

| Path | What |
| --- | --- |
| `/Applications/Pi Web.app` | The app |
| `~/Library/Caches/Pi Web/runtime/` | The server's copy of Node.js and Pi Web, made at the first start of each version. A cache: Time Machine skips it, and the app makes it again if it is gone |
| `~/Library/Application Support/Pi Web/remote-access-password` | The password for other devices, when you set one |
| `~/Library/Application Support/Pi Web/phone-access.json` | The key of the phone access network, once you turn it on |
| `~/Library/Logs/Pi Web/server.log` | The last run's server log (π → Show Server Log) |
| `~/Library/Logs/Pi Web/phone-access.log` | The last run's phone access log |
| `~/.pi/agent/` | pi's data, shared with the CLI |

To uninstall, quit Pi Web and move the app to the Trash. What stays is small, apart from the runtime copy, a cache that cache cleaners remove too; to remove everything, also delete `~/Library/Caches/Pi Web`, `~/Library/Application Support/Pi Web` and `~/Library/Logs/Pi Web`. Leave `~/.pi/agent` unless you want to remove pi's data too.

## Building It

`packaging/macos/build-app.sh` builds the app and its zip; `.github/workflows/macos-app.yml` runs it for each release. See the script's header for its options.
