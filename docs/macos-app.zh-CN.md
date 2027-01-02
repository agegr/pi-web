# Mac 版 Pi Web

Pi Web.app 会启动 Pi Web 服务，并在浏览器中打开 Pi Web。

[English](./macos-app.md)

## 安装

1. 下载适合你的 Mac 的 zip：
   - [Apple 芯片（M1 及更新）](https://github.com/agegr/pi-web/releases/latest/download/Pi-Web-macos-arm64.zip)
   - [Intel](https://github.com/agegr/pi-web/releases/latest/download/Pi-Web-macos-x64.zip)

   不确定是哪种？打开苹果菜单 → 关于本机：显示**芯片**的是 Apple 芯片，显示**处理器**的是 Intel。
2. 打开 zip，把 **Pi Web** 拖到**应用程序**文件夹。
3. 从“应用程序”中打开 Pi Web。

需要 macOS 13.5 或更新版本。

## 第一次打开

这个 App 没有经过 Apple 公证，所以第一次打开时 macOS 会拦下来，提示 Apple 无法验证 Pi Web。只需要处理一次：

1. 在提示框中点**完成**。
2. 打开**系统设置 → 隐私与安全性**，滚动到**安全性**，在关于 Pi Web 的那一行旁边点**仍要打开**。
3. 在接下来的提示框中再点**仍要打开**，并输入密码。

这个按钮在被拦下后大约一小时内有效；如果找不到了，再打开一次 Pi Web，重复以上步骤。之后通过 App 自身更新时不会再出现这一步。

也可以不走上面的步骤：把 Pi Web 拖进“应用程序”后，先别打开，在“终端”里运行：

```bash
xattr -dr com.apple.quarantine "/Applications/Pi Web.app"
```

它只去掉浏览器给 Pi Web 加的下载标记，macOS 就不再检查这个 App 的来源。只用于从上面的链接下载的 zip。

如果 macOS 提示 Pi Web **已损坏**，说明下载不完整，请重新下载。

## 使用

- Pi Web 会在默认浏览器中打开。第一次启动最多需要半分钟，之后大约一秒。
- 这个 App 没有窗口，也不在 Dock 中显示，它在菜单栏里显示为一个带 **π** 的对话气泡，第一次打开时会在图标旁提示一次。菜单里有：打开 Pi Web、显示服务器日志、允许其他设备访问、更改密码、端口、登录时启动、版本号、检查更新、退出 Pi Web。如果你在浏览器中把 Pi Web 安装成了应用（PWA），Dock 里就只有那一个 Pi Web 图标。
- Pi Web 运行时再次打开 Pi Web.app，会打开页面。菜单栏把 π 收起来时也可以这样回到 Pi Web。
- 从 π 菜单退出会同时停止服务。
- 如果端口已被占用（多半是用 `npx` 或 `pi-web` 启动的 Pi Web），App 会提示你打开正在那里运行的 Pi Web，或换一个端口。
- π 菜单里的**端口：30141…**可以更改端口。Pi Web 会以新地址重启；书签、已安装的网页应用（PWA）以及浏览器为 Pi Web 保存的内容（例如主题）都属于旧地址，不会带过来。
- 在 π 菜单里勾选**登录时启动**，每次登录后 Pi Web 会自动启动，但不打开页面：需要时在 π 菜单中选择“打开 Pi Web”。macOS 会把它列在 系统设置 → 通用 → 登录项 中，在那里也可以关闭。电脑重启后，要等你登录，Pi Web 才能访问。
- 菜单语言跟随 macOS：英文、简体中文、繁体中文、日文、韩文、俄文、阿拉伯文和法文。

Pi Web.app 读写的 `~/.pi/agent` 和 `pi` 命令行、npm 版 Pi Web 是同一个：会话、设置、模型和插件都是共用的。

Agent 和终端运行的命令使用与“终端”App 里的 shell 相同的环境：`~/.zprofile` 和 `~/.zshrc` 设置的 `PATH` 和变量都在，所以 Homebrew、nvm、conda 装的工具和你在那里 export 的 API key 都能用。App 在服务启动时读取它们：改了这些文件后，从 π 菜单退出 Pi Web 再重新打开。App 自带的 Node.js 排在这个 `PATH` 的最后：你自己装的 Node.js 仍然是你的项目使用的那个。

## 从其他设备访问

想在同一 Wi-Fi 下用手机或平板使用 Pi Web，就在 π 菜单中选择**允许其他设备访问**。还没有密码时，会先让你设置一个至少 8 个字符的密码。Pi Web 会重启并开始在网络上监听；之后可以在 π 菜单里复制访问地址（`http://<这台 Mac 的地址>:<端口>`）。再次选择该项即可关闭。

同一网络中知道密码的人可以在这台 Mac 上执行命令，而且连接不加密：只在你信任的网络中开启，要从其他地方访问，请使用[手机远程访问](#手机远程访问)或可信的 VPN。Mac 睡眠时无法访问。

## 密码

设置密码后，所有浏览器（包括这台 Mac 上的）都需要用它登录，不论是否允许其他设备访问。π 菜单中的**更改密码…**可以设置新密码，忘了旧密码时也可以用。Pi Web 不会重启：所有设备需要用新密码重新登录，手机无需重新设置。想不用密码，请在 Pi Web 的设置中移除它。

密码保存在 `~/.pi/agent/pi-web-password`，只有你的用户可以读取，与 npm 版的 `pi-web` 共用。

## 手机远程访问

想在外面用手机访问家里的 Pi Web，就在 Pi Web 中打开**设置 › 手机访问**。没有密码时它会先让你设置一个，然后开启手机远程访问，并显示用 [Pi Web 安卓应用](https://github.com/agegr/pi-web-android/releases/latest)扫描的二维码。负责连接的 EasyTier 随 App 附带，不需要另外下载。用旧版本设置过的手机可以继续使用。

网络的密钥保存在 `~/.pi/agent/pi-web-phone-access.json`，只有你的用户可以读取。

## π 菜单与 `pi-web`

π 菜单启动的服务和 `pi-web` 命令相同，菜单项就是这个命令的选项：**端口**是 `--port`，**允许其他设备访问**是 `--hostname 0.0.0.0`（关闭时是 `--hostname 127.0.0.1`），**更改密码…**运行 `pi-web set-password`。环境中的 `PI_WEB_HOSTNAME` 和 `PI_WEB_PASSWORD` 对 App 不起作用：由菜单和密码文件决定。

## 更新

有新版本发布时，菜单栏的图标上会出现一个红点，π 菜单里的**检查更新…**会变成**更新到 <版本>…**。打开一次菜单红点就会消失，这一项会一直留到你更新为止。更新会下载新版 App 并校验，然后重启 Pi Web（正在运行的会话会停止），已经打开的页面会保留。App 需要放在你有写入权限的文件夹里，例如“应用程序”：直接在“下载”文件夹中打开的 App 无法替换自己，会提示你先移动。

Pi Web 启动时会检查一次新版本，之后每天检查一次；想马上检查，就选**检查更新…**。它上面的版本号会打开[发布页面](https://github.com/agegr/pi-web/releases)，可以查看每个版本的更新内容。

## 文件

| 路径 | 内容 |
| --- | --- |
| `/Applications/Pi Web.app` | App 本身 |
| `~/Library/Caches/Pi Web/runtime/` | 服务使用的 Node.js 和 Pi Web 副本，每个版本第一次启动时生成。它是缓存：Time Machine 不备份它，删掉后 App 会重新生成 |
| `~/Library/Application Support/Pi Web/remote-access-password`, `phone-access.json` | 旧版本保存的密码和手机访问密钥。新版首次启动时已复制到 pi 的目录，留着供退回旧版使用 |
| `~/Library/Logs/Pi Web/server.log` | 最近一次运行的服务器日志（π → 显示服务器日志） |
| `~/.pi/agent/` | pi 的数据，与命令行共用，包括密码（`pi-web-password`）和手机访问密钥（`pi-web-phone-access.json`） |

卸载：退出 Pi Web，把 App 拖进废纸篓即可。剩下的东西都很小，只有运行时副本较大，它是缓存，清理缓存时会一并清掉；想删干净，再删除 `~/Library/Caches/Pi Web`、`~/Library/Application Support/Pi Web` 和 `~/Library/Logs/Pi Web`。除非也想删除 pi 的数据，否则保留 `~/.pi/agent`。

## 构建

`packaging/macos/build-app.sh` 构建 App 和它的 zip；`.github/workflows/macos-app.yml` 在每次发布时运行它。可用选项见脚本开头的说明。
