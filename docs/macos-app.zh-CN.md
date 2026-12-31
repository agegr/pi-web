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
- 这个 App 没有窗口，也不在 Dock 中显示，它在菜单栏里显示为 **π**：打开 Pi Web、显示服务器日志、端口、登录时启动、版本号、检查更新、退出 Pi Web。如果你在浏览器中把 Pi Web 安装成了应用（PWA），Dock 里就只有那一个 Pi Web 图标。
- Pi Web 运行时再次打开 Pi Web.app，会打开页面。菜单栏把 π 收起来时也可以这样回到 Pi Web。
- 从 π 菜单退出会同时停止服务。
- 如果端口已被占用（多半是用 `npx` 或 `pi-web` 启动的 Pi Web），App 会提示你打开正在那里运行的 Pi Web，或换一个端口。
- π 菜单里的**端口：30141…**可以更改端口。Pi Web 会以新地址重启；书签、已安装的网页应用（PWA）以及浏览器为 Pi Web 保存的内容（例如主题）都属于旧地址，不会带过来。
- 在 π 菜单里勾选**登录时启动**，每次登录后 Pi Web 会自动启动，但不打开页面：需要时在 π 菜单中选择“打开 Pi Web”。macOS 会把它列在 系统设置 → 通用 → 登录项 中，在那里也可以关闭。电脑重启后，要等你登录，Pi Web 才能访问。
- 菜单语言跟随 macOS：英文、简体中文、繁体中文、韩文和俄文。

Pi Web.app 读写的 `~/.pi/agent` 和 `pi` 命令行、npm 版 Pi Web 是同一个：会话、设置、模型和插件都是共用的。

Agent 和终端运行的命令使用与“终端”App 里的 shell 相同的环境：`~/.zprofile` 和 `~/.zshrc` 设置的 `PATH` 和变量都在，所以 Homebrew、nvm、conda 装的工具和你在那里 export 的 API key 都能用。App 在服务启动时读取它们：改了这些文件后，从 π 菜单退出 Pi Web 再重新打开。App 自带的 Node.js 排在这个 `PATH` 的最后：你自己装的 Node.js 仍然是你的项目使用的那个。

## 从其他设备访问

想在同一 Wi-Fi 下用手机或平板使用 Pi Web，就在 π 菜单中选择**允许其他设备访问**，并设置一个至少 8 个字符的密码。Pi Web 会重启并开始在网络上监听；之后可以在 π 菜单里复制访问地址（`http://<这台 Mac 的地址>:<端口>`），或者更改密码。所有浏览器（包括这台 Mac 上的）都需要用这个密码登录一次。再次选择该项即可关闭。

同一网络中知道密码的人可以在这台 Mac 上执行命令，而且连接不加密：只在你信任的网络中开启，要从其他地方访问，请使用[手机远程访问](#手机远程访问)或可信的 VPN。Mac 睡眠时无法访问。密码保存在 `~/Library/Application Support/Pi Web/remote-access-password`，只有你的用户可以读取。

## 手机远程访问

这个功能还在测试，可能会有问题，欢迎[反馈](https://github.com/agegr/pi-web/issues)。

想在外面用安卓手机访问家里的 Pi Web，就在 π 菜单中选择**手机远程访问（测试版）**并设置密码（如果已经为其他设备设置过，就用同一个）。Pi Web 会重启，并打开一个设置手机的页面。在手机上安装 [Pi Web 安卓应用](https://github.com/agegr/pi-web-android/releases/latest)（安卓 10 或以上），用它扫描页面上的二维码，就会自动连接并登录。它可以保存多台电脑并随时切换。

也可以改用 EasyTier 应用：

1. 在手机上安装 [EasyTier](https://easytier.cn/guide/download.html)。
2. 在页面上展开**方法二：安卓手机上的 EasyTier 应用**，用相机扫描里面的二维码并复制得到的文字，或者点**复制配置**，把文字发到手机。在 EasyTier 中添加新网络，选择**编辑为文件**，用复制的文字替换全部内容，保存后运行网络。
3. 在手机浏览器中打开 `http://127.0.0.1:<端口>` 并登录。浏览器认为这个地址是安全的，所以可以把 Pi Web 安装为应用。

iPhone 用的是 App Store 里的 [EasyTier](https://apps.apple.com/app/easytier/id6788989728)（付费，iOS 16 以上，中国大陆区未上架）。在页面上下载配置，把文件传到 iPhone，例如用隔空投送；在 EasyTier 的**管理**中选择**导入配置**。也可以复制配置发到 iPhone，在**管理**中创建网络，选择**编辑为文本**，替换全部内容并保存。连接后用 Safari 打开同一个地址并登录。不要用 iPhone 的相机扫描二维码：它会提供用网页搜索这段文字，而里面有网络的密钥。这种方式还没有在真实的 iPhone 上测试过。

π 菜单中的**连接手机…**可以再次打开这个页面。页面会列出已连接的手机（直连并显示延迟，或者经哪个节点中转）和各个节点。也可以在这里生成新密钥（之前设置过的手机会全部失效）或更换节点：装有 Pi Web 应用的手机在 30 天内连接一次就会自动更新，使用 EasyTier 应用的手机需要重新设置。

- **怎么连接**：应用自带 [EasyTier](https://github.com/EasyTier/EasyTier)，由它让电脑和手机直接连接并加密。节点是帮两边找到对方的服务器，有一台能用就行。多数家庭宽带和手机网络可以直接连接，也有一些不行，这时流量会经过默认节点中转，节点看不到内容，但速度较慢；想更快，可以换成自己的、支持中转的节点，或者改用 [Tailscale](https://tailscale.com/) 等其他 VPN。
- **开放了什么**：只开放 Pi Web 的端口和 Pi Web 应用使用的端口，只有持有密钥的手机能连，而且仍然需要密码。Pi Web 本身只监听 `127.0.0.1`。EasyTier 会监听自己的端口，并可能请路由器开放这个端口（UPnP）。
- **不要把二维码和配置给别人**：拿到网络密钥的人可以加入这个网络，并冒充这台电脑。Pi Web 应用会发现并拒绝连接；EasyTier 应用不会，你的登录信息就会发给对方。如果泄露了，请在页面上点**生成新密钥**，再重新设置手机。
- 使用 EasyTier 应用时，它需要在手机上保持运行；如果安卓会在后台停掉它，请为它关闭电池优化。在安卓上，这种方式不占用手机唯一的 VPN 位置：请保持**无 TUN 模式**开启。iPhone 上的 EasyTier 本身就是 VPN，连接时其他 VPN 会断开。
- 更改 Pi Web 的端口后，需要重新设置手机。Mac 睡眠时无法访问。

网络的密钥保存在 `~/Library/Application Support/Pi Web/phone-access.json`，只有你的用户可以读取。

## 更新

有新版本发布时，菜单栏的 π 上会出现一个红点，π 菜单里的**检查更新…**会变成**更新到 <版本>…**。打开一次菜单红点就会消失，这一项会一直留到你更新为止。更新会下载新版 App 并校验，然后重启 Pi Web（正在运行的会话会停止），已经打开的页面会保留。App 需要放在你有写入权限的文件夹里，例如“应用程序”：直接在“下载”文件夹中打开的 App 无法替换自己，会提示你先移动。

Pi Web 启动时会检查一次新版本，之后每天检查一次；想马上检查，就选**检查更新…**。它上面的版本号会打开[发布页面](https://github.com/agegr/pi-web/releases)，可以查看每个版本的更新内容。

## 文件

| 路径 | 内容 |
| --- | --- |
| `/Applications/Pi Web.app` | App 本身 |
| `~/Library/Caches/Pi Web/runtime/` | 服务使用的 Node.js 和 Pi Web 副本，每个版本第一次启动时生成。它是缓存：Time Machine 不备份它，删掉后 App 会重新生成 |
| `~/Library/Application Support/Pi Web/remote-access-password` | 其他设备访问用的密码（设置过才有） |
| `~/Library/Application Support/Pi Web/phone-access.json` | 手机远程访问的网络密钥（开启过才有） |
| `~/Library/Logs/Pi Web/server.log` | 最近一次运行的服务器日志（π → 显示服务器日志） |
| `~/Library/Logs/Pi Web/phone-access.log` | 最近一次运行的手机远程访问日志 |
| `~/.pi/agent/` | pi 的数据，与命令行共用 |

卸载：退出 Pi Web，把 App 拖进废纸篓即可。剩下的东西都很小，只有运行时副本较大，它是缓存，清理缓存时会一并清掉；想删干净，再删除 `~/Library/Caches/Pi Web`、`~/Library/Application Support/Pi Web` 和 `~/Library/Logs/Pi Web`。除非也想删除 pi 的数据，否则保留 `~/.pi/agent`。

## 构建

`packaging/macos/build-app.sh` 构建 App 和它的 zip；`.github/workflows/macos-app.yml` 在每次发布时运行它。可用选项见脚本开头的说明。
