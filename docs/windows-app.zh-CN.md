# Windows 版 Pi Web

Windows 版 Pi Web 不需要 Node.js，也不需要终端：它自带 Node.js 和 Pi Web，会自己启动服务，并在浏览器中打开 Pi Web。

[English](./windows-app.md)

## 安装

1. 下载适合你的电脑的 zip：
   - [x64（大多数电脑）](https://github.com/agegr/pi-web/releases/latest/download/Pi-Web-windows-x64.zip)
   - [Arm64（骁龙等 Arm 电脑）](https://github.com/agegr/pi-web/releases/latest/download/Pi-Web-windows-arm64.zip)

   不确定是哪种？打开 设置 → 系统 → 系统信息：**系统类型**会写明 x64 或 ARM。
2. 右键点击 zip → **全部解压缩…**，解压到一个长期保留的文件夹，例如你的用户文件夹。不要放在 Program Files 下：Pi Web 需要在自己的文件夹里写入文件。
3. 打开 **Pi Web** 文件夹，运行 **Pi Web.exe**。想从开始菜单启动，可以右键点击它 → **固定到“开始”屏幕**。

需要 Windows 10 或 11。

## 第一次打开

这个应用没有使用 Windows 代码签名证书签名，所以第一次打开时，Microsoft Defender SmartScreen 可能会提示“Windows 已保护你的电脑”。点**更多信息**，再点**仍要运行**。只需要一次。

## Shell 命令

pi 通过 Bash 执行命令，而 Windows 自带的系统里没有 Bash。可以安装 [Git for Windows](https://git-scm.com/download/win)（它带有 Git Bash），或者在 Pi Web 的 设置 → 常规 中打开**使用 PowerShell 替代 Bash**。

## 使用

- Pi Web 会在默认浏览器中打开。
- 这个应用没有窗口，它在通知区域（系统托盘）中显示为 Pi Web 图标：单击打开 Pi Web，右键点击可以选择 打开 Pi Web、显示服务器日志、退出 Pi Web。Windows 可能会把它收进 **^** 箭头里，把它拖出来就能一直看到。
- Pi Web 运行时再次运行 Pi Web.exe，会打开页面。
- 退出会同时停止服务。用其他方式结束 Pi Web.exe（包括任务管理器），服务也会一起停止。
- 如果 30141 端口已被占用（多半是用 `npx` 或 `pi-web` 启动的 Pi Web），应用会提示你打开正在那里运行的 Pi Web。
- 菜单语言跟随 Windows 的显示语言：英文、简体中文、繁体中文、韩文和俄文。

Windows 版 Pi Web 读写的 `%USERPROFILE%\.pi\agent` 和 `pi` 命令行、npm 版 Pi Web 是同一个：会话、设置、模型和插件都是共用的。应用自带的 Node.js 排在命令所用 `PATH` 的最后：你自己装的 Node.js 仍然是你的项目使用的那个。

## 更新

这个首个版本还不能自动更新。要更新，先退出 Pi Web，下载新的 zip，解压覆盖原来的文件夹（或者解压到一个新文件夹）。

## 文件

| 路径 | 内容 |
| --- | --- |
| 你解压出来的 `Pi Web` 文件夹 | 应用本身，以及它的 Node.js 和 Pi Web |
| `%LOCALAPPDATA%\Pi Web\Logs\server.log` | 最近一次运行的服务器日志（托盘图标 → 显示服务器日志） |
| `%USERPROFILE%\.pi\agent\` | pi 的数据，与命令行共用 |

卸载：退出 Pi Web，删除 `Pi Web` 文件夹和 `%LOCALAPPDATA%\Pi Web`。除非也想删除 pi 的数据，否则保留 `%USERPROFILE%\.pi\agent`。

## 构建

`packaging/windows/build-app.sh` 构建 zip（启动器需要 .NET SDK）；`.github/workflows/windows-app.yml` 在每次发布时运行它，并把结果实际启动一次。可用选项见脚本开头的说明。
