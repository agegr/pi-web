# Windows 版 Pi Web

Windows 版 Pi Web 会启动 Pi Web 服务，并在浏览器中打开 Pi Web。

[English](./windows-app.md)

## 安装

1. 下载适合你的电脑的 zip：
   - [x64（大多数电脑）](https://github.com/agegr/pi-web/releases/latest/download/Pi-Web-windows-x64.zip)
   - [Arm64（骁龙等 Arm 电脑）](https://github.com/agegr/pi-web/releases/latest/download/Pi-Web-windows-arm64.zip)

   不确定是哪种？打开 设置 → 系统 → 系统信息：**系统类型**会写明 x64 或 ARM。
2. 右键点击 zip → **全部解压缩…**，解压到一个长期保留的文件夹，例如你的用户文件夹。不要放在 Program Files 下：Pi Web 需要在自己的文件夹里写入文件。zip 里有几千个小文件，Windows 自带的解压要花几分钟；装了 [7-Zip](https://www.7-zip.org/) 的话用它解压会快很多。
3. 打开 **Pi Web** 文件夹，运行 **Pi Web.exe**。想从开始菜单启动，可以右键点击它 → **固定到“开始”屏幕**。

需要 Windows 10 或 11。

## 第一次打开

这个应用没有使用 Windows 代码签名证书签名，所以第一次打开时，Microsoft Defender SmartScreen 可能会提示“Windows 已保护你的电脑”。点**更多信息**，再点**仍要运行**。只需要一次。

## Shell 命令

pi 通过 Bash 执行命令，而 Windows 自带的系统里没有 Bash。可以安装 [Git for Windows](https://git-scm.com/download/win)（它带有 Git Bash），或者在 Pi Web 的 设置 → 常规 中打开**使用 PowerShell 替代 Bash**。

## 使用

- Pi Web 会在默认浏览器中打开。
- 这个应用没有窗口，它在通知区域（系统托盘）中显示为 Pi Web 图标：单击打开 Pi Web，右键点击可以选择 打开 Pi Web、显示服务器日志、端口、登录时启动、版本号、检查更新、退出 Pi Web。Windows 可能会把它收进 **^** 箭头里，把它拖出来就能一直看到。
- Pi Web 运行时再次运行 Pi Web.exe，会打开页面。
- 退出会同时停止服务。用其他方式结束 Pi Web.exe（包括任务管理器），服务也会一起停止。
- 如果端口已被占用（多半是用 `npx` 或 `pi-web` 启动的 Pi Web），应用会提示你打开正在那里运行的 Pi Web，或换一个端口。
- 托盘图标菜单里的**端口：30141…**可以更改端口。Pi Web 会以新地址重启；书签、已安装的网页应用（PWA）以及浏览器为 Pi Web 保存的内容（例如主题）都属于旧地址，不会带过来。
- 在托盘图标的菜单里勾选**登录时启动**，每次登录 Windows 后 Pi Web 会自动启动，但不打开页面：单击图标即可打开。任务管理器的“启动应用”里会列出它，在那里也可以关闭。电脑重启后，要等你登录，Pi Web 才能访问。
- 菜单语言跟随 Windows 的显示语言：英文、简体中文、繁体中文、韩文和俄文。

Windows 版 Pi Web 读写的 `%USERPROFILE%\.pi\agent` 和 `pi` 命令行、npm 版 Pi Web 是同一个：会话、设置、模型和插件都是共用的。应用自带的 Node.js 排在命令所用 `PATH` 的最后：你自己装的 Node.js 仍然是你的项目使用的那个。

## 从其他设备访问

想在同一 Wi-Fi 下用手机或平板使用 Pi Web，就在托盘图标的菜单中选择**允许其他设备访问**，并设置一个至少 8 个字符的密码。Pi Web 会重启并开始在网络上监听；之后可以在菜单里复制访问地址（`http://<这台电脑的地址>:<端口>`），或者更改密码。所有浏览器（包括这台电脑上的）都需要用这个密码登录一次。再次选择该项即可关闭。第一次开启时，Windows Defender 防火墙会询问是否允许 node.exe 接受连接：在专用网络上允许即可。

同一网络中知道密码的人可以在这台电脑上执行命令，而且连接不加密：只在你信任的网络中开启，要从其他地方访问，请使用[手机远程访问](#手机远程访问)或可信的 VPN。电脑睡眠时无法访问。密码加密保存在 `%LOCALAPPDATA%\Pi Web\remote-access-password`，只有你的 Windows 账户可以解开。

## 手机远程访问

这个功能还在测试，可能会有问题，欢迎[反馈](https://github.com/agegr/pi-web/issues)。

想在外面用安卓手机访问家里的 Pi Web，就在托盘图标的菜单中选择**手机远程访问（测试版）**并设置密码（如果已经为其他设备设置过，就用同一个）。Pi Web 会重启，并打开一个设置手机的页面。在手机上安装 [Pi Web 安卓应用](https://github.com/agegr/pi-web-android/releases/latest)（安卓 10 或以上），用它扫描页面上的二维码，就会自动连接并登录。它可以保存多台电脑并随时切换。

也可以改用 EasyTier 应用：

1. 在手机上安装 [EasyTier](https://easytier.cn/guide/download.html)。
2. 在页面上展开**方法二：安卓手机上的 EasyTier 应用**，用相机扫描里面的二维码并复制得到的文字，或者点**复制配置**，把文字发到手机。在 EasyTier 中添加新网络，选择**编辑为文件**，用复制的文字替换全部内容，保存后运行网络。
3. 在手机浏览器中打开 `http://127.0.0.1:<端口>` 并登录。浏览器认为这个地址是安全的，所以可以把 Pi Web 安装为应用。

iPhone 用的是 App Store 里的 [EasyTier](https://apps.apple.com/app/easytier/id6788989728)（付费，iOS 16 以上，中国大陆区未上架）。在页面上下载配置，把文件传到 iPhone，例如用隔空投送；在 EasyTier 的**管理**中选择**导入配置**。也可以复制配置发到 iPhone，在**管理**中创建网络，选择**编辑为文本**，替换全部内容并保存。连接后用 Safari 打开同一个地址并登录。不要用 iPhone 的相机扫描二维码：它会提供用网页搜索这段文字，而里面有网络的密钥。这种方式还没有在真实的 iPhone 上测试过。

托盘图标的菜单中的**连接手机…**可以再次打开这个页面。页面会列出已连接的手机（直连并显示延迟，或者经哪个节点中转）和各个节点。也可以在这里生成新密钥（之前设置过的手机会全部失效）或更换节点：装有 Pi Web 应用的手机在 30 天内连接一次就会自动更新，使用 EasyTier 应用的手机需要重新设置。

- **怎么连接**：应用自带 [EasyTier](https://github.com/EasyTier/EasyTier)，由它让电脑和手机直接连接并加密。节点是帮两边找到对方的服务器，有一台能用就行。多数家庭宽带和手机网络可以直接连接，也有一些不行，这时流量会经过默认节点中转，节点看不到内容，但速度较慢；想更快，可以换成自己的、支持中转的节点，或者改用 [Tailscale](https://tailscale.com/) 等其他 VPN。
- **开放了什么**：只开放 Pi Web 的端口和 Pi Web 应用使用的端口，只有持有密钥的手机能连，而且仍然需要密码。Pi Web 本身只监听 `127.0.0.1`。EasyTier 会监听自己的端口，并可能请路由器开放这个端口（UPnP）。 Windows Defender 防火墙可能会询问 easytier-core.exe：允许它更容易直接连上。
- **不要把二维码和配置给别人**：拿到网络密钥的人可以加入这个网络，并冒充这台电脑。Pi Web 应用会发现并拒绝连接；EasyTier 应用不会，你的登录信息就会发给对方。如果泄露了，请在页面上点**生成新密钥**，再重新设置手机。
- 使用 EasyTier 应用时，它需要在手机上保持运行；如果安卓会在后台停掉它，请为它关闭电池优化。在安卓上，这种方式不占用手机唯一的 VPN 位置：请保持**无 TUN 模式**开启。iPhone 上的 EasyTier 本身就是 VPN，连接时其他 VPN 会断开。
- 更改 Pi Web 的端口后，需要重新设置手机。电脑睡眠时无法访问。

网络的密钥保存在你用户目录下的 `%LOCALAPPDATA%\Pi Web\phone-access.json`。

## 更新

有新版本发布时，托盘图标上会出现一个红点，菜单里的**检查更新…**会变成**下载 Pi Web <版本>…**。打开一次菜单红点就会消失，这一项会一直留到你更新为止。选择下载会在浏览器中下载新的 zip。然后退出 Pi Web，把 zip 解压覆盖到原来的 Pi Web 文件夹：Windows 会锁住正在运行的程序的文件，所以应用不会自己替换自己。

Pi Web 启动时会检查一次新版本，之后每天检查一次；想马上检查，就选**检查更新…**。它上面的版本号会打开[发布页面](https://github.com/agegr/pi-web/releases)，可以查看每个版本的更新内容。

## 文件

| 路径 | 内容 |
| --- | --- |
| 你解压出来的 `Pi Web` 文件夹 | 应用本身，以及它的 Node.js 和 Pi Web |
| `%LOCALAPPDATA%\Pi Web\remote-access-password` | 其他设备访问用的密码（加密保存，设置过才有） |
| `%LOCALAPPDATA%\Pi Web\phone-access.json` | 手机远程访问的网络密钥（开启过才有） |
| `HKEY_CURRENT_USER\Software\Pi Web` | 应用的开关设置 |
| `%LOCALAPPDATA%\Pi Web\Logs\server.log` | 最近一次运行的服务器日志（托盘图标 → 显示服务器日志） |
| `%LOCALAPPDATA%\Pi Web\Logs\phone-access.log` | 最近一次运行的手机远程访问日志 |
| `%USERPROFILE%\.pi\agent\` | pi 的数据，与命令行共用 |

卸载：如果开启了**登录时启动**，先把它关掉；然后退出 Pi Web，删除 `Pi Web` 文件夹（用 Shift+Delete 跳过回收站，删除几千个文件会快很多）、`%LOCALAPPDATA%\Pi Web` 和注册表项 `HKEY_CURRENT_USER\Software\Pi Web`。除非也想删除 pi 的数据，否则保留 `%USERPROFILE%\.pi\agent`。

## 构建

`packaging/windows/build-app.sh` 构建 zip（启动器需要 .NET SDK 和 Visual Studio C++ 工具）；`.github/workflows/windows-app.yml` 在每次发布时运行它，并实际启动结果进行检查。可用选项见脚本开头的说明。
