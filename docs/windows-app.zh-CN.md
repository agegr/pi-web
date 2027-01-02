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
- 这个应用没有窗口，它在通知区域（系统托盘）中显示为 Pi Web 图标：单击打开 Pi Web，右键点击可以选择 打开 Pi Web、显示服务器日志、允许其他设备访问、更改密码、端口、登录时启动、版本号、检查更新、退出 Pi Web。Windows 可能会把它收进 **^** 箭头里，把它拖出来就能一直看到。第一次打开时会有一条通知说明这一点。
- Pi Web 运行时再次运行 Pi Web.exe，会打开页面。
- 退出会同时停止服务。用其他方式结束 Pi Web.exe（包括任务管理器），服务也会一起停止。
- 如果端口已被占用（多半是用 `npx` 或 `pi-web` 启动的 Pi Web），应用会提示你打开正在那里运行的 Pi Web，或换一个端口。
- 托盘图标菜单里的**端口：30141…**可以更改端口。Pi Web 会以新地址重启；书签、已安装的网页应用（PWA）以及浏览器为 Pi Web 保存的内容（例如主题）都属于旧地址，不会带过来。
- 在托盘图标的菜单里勾选**登录时启动**，每次登录 Windows 后 Pi Web 会自动启动，但不打开页面：单击图标即可打开。任务管理器的“启动应用”里会列出它，在那里也可以关闭。电脑重启后，要等你登录，Pi Web 才能访问。
- 菜单语言跟随 Windows 的显示语言：英文、简体中文、繁体中文、日文、韩文、俄文、阿拉伯文和法文。

Windows 版 Pi Web 读写的 `%USERPROFILE%\.pi\agent` 和 `pi` 命令行、npm 版 Pi Web 是同一个：会话、设置、模型和插件都是共用的。应用自带的 Node.js 排在命令所用 `PATH` 的最后：你自己装的 Node.js 仍然是你的项目使用的那个。

## 从其他设备访问

想在同一 Wi-Fi 下用手机或平板使用 Pi Web，就在托盘图标的菜单中选择**允许其他设备访问**。还没有密码时，会先让你设置一个至少 8 个字符的密码。Pi Web 会重启并开始在网络上监听；之后可以在菜单里复制访问地址（`http://<这台电脑的地址>:<端口>`）。再次选择该项即可关闭。第一次开启时，Windows Defender 防火墙会询问是否允许 node.exe 接受连接：在专用网络上允许即可。

同一网络中知道密码的人可以在这台电脑上执行命令，而且连接不加密：只在你信任的网络中开启，要从其他地方访问，请使用[手机远程访问](#手机远程访问)或可信的 VPN。电脑睡眠时无法访问。

## 密码

设置密码后，所有浏览器（包括这台电脑上的）都需要用它登录，不论是否允许其他设备访问。托盘图标菜单中的**更改密码…**可以设置新密码，忘了旧密码时也可以用。Pi Web 不会重启：所有设备需要用新密码重新登录，手机无需重新设置。想不用密码，请在 Pi Web 的设置中移除它。

密码以明文保存在你用户目录下的 `%USERPROFILE%\.pi\agent\pi-web-password`，和 pi 的 `auth.json` 一样，与 npm 版的 `pi-web` 共用。

## 手机远程访问

想在外面用手机访问家里的 Pi Web，就在 Pi Web 中打开**设置 › 手机访问**。没有密码时它会先让你设置一个，然后开启手机远程访问，并显示用 [Pi Web 安卓应用](https://github.com/agegr/pi-web-android/releases/latest)扫描的二维码。负责连接的 EasyTier 随应用附带，不需要另外下载。Windows Defender 防火墙可能会询问 easytier-core.exe：允许它更容易直接连上。用旧版本设置过的手机可以继续使用。

网络的密钥保存在你用户目录下的 `%USERPROFILE%\.pi\agent\pi-web-phone-access.json`。

## 托盘菜单与 `pi-web`

托盘图标菜单启动的服务和 `pi-web` 命令相同，菜单项就是这个命令的选项：**端口**是 `--port`，**允许其他设备访问**是 `--hostname 0.0.0.0`（关闭时是 `--hostname 127.0.0.1`），**更改密码…**运行 `pi-web set-password`。环境中的 `PI_WEB_HOSTNAME` 和 `PI_WEB_PASSWORD` 对应用不起作用：由菜单和密码文件决定。

## 更新

有新版本发布时，托盘图标上会出现一个红点，菜单里的**检查更新…**会变成**下载 Pi Web <版本>…**。打开一次菜单红点就会消失，这一项会一直留到你更新为止。选择下载会在浏览器中下载新的 zip。然后退出 Pi Web，把 zip 解压覆盖到原来的 Pi Web 文件夹：Windows 会锁住正在运行的程序的文件，所以应用不会自己替换自己。

Pi Web 启动时会检查一次新版本，之后每天检查一次；想马上检查，就选**检查更新…**。它上面的版本号会打开[发布页面](https://github.com/agegr/pi-web/releases)，可以查看每个版本的更新内容。

## 文件

| 路径 | 内容 |
| --- | --- |
| 你解压出来的 `Pi Web` 文件夹 | 应用本身，以及它的 Node.js 和 Pi Web |
| `%LOCALAPPDATA%\Pi Web\remote-access-password`, `phone-access.json` | 旧版本保存的密码和手机访问密钥。新版首次启动时已复制到 pi 的目录，留着供退回旧版使用 |
| `HKEY_CURRENT_USER\Software\Pi Web` | 应用的开关设置 |
| `%LOCALAPPDATA%\Pi Web\Logs\server.log` | 最近一次运行的服务器日志（托盘图标 → 显示服务器日志） |
| `%USERPROFILE%\.pi\agent\` | pi 的数据，与命令行共用，包括密码（`pi-web-password`）和手机访问密钥（`pi-web-phone-access.json`） |

卸载：如果开启了**登录时启动**，先把它关掉；然后退出 Pi Web，删除 `Pi Web` 文件夹（用 Shift+Delete 跳过回收站，删除几千个文件会快很多）、`%LOCALAPPDATA%\Pi Web` 和注册表项 `HKEY_CURRENT_USER\Software\Pi Web`。除非也想删除 pi 的数据，否则保留 `%USERPROFILE%\.pi\agent`。

## 构建

`packaging/windows/build-app.sh` 构建 zip（启动器需要 .NET SDK 和 Visual Studio C++ 工具）；`.github/workflows/windows-app.yml` 在每次发布时运行它，并实际启动结果进行检查。可用选项见脚本开头的说明。
