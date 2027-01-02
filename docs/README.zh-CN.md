# Pi Web

[English](../README.md) | [繁體中文](./README.zh-TW.md) | [日本語](./README.ja.md) | [Русский](./README.ru.md)

[pi 编程智能体](https://github.com/earendil-works/pi)的本地浏览器界面。Pi Web 与 pi 共用本机配置和会话文件，可在浏览器中查找和继续对话、运行智能体、配置模型与资源，并查看项目文件。

<a href="https://agegr.github.io/pi-web/"><img src="https://raw.githubusercontent.com/agegr/pi-web/main/docs/website.svg" height="56" alt="Pi Web website: agegr.github.io/pi-web"></a>

中文微信群：请查看 [GitHub Discussions 帖子](https://github.com/agegr/pi-web/discussions/271)。

![Pi Web 展示包含结构化 Markdown、工具调用和项目导航的 pi 会话](https://raw.githubusercontent.com/agegr/pi-web/main/docs/screenshot2.png)

## 功能

- **会话工作区**：按项目查找、继续、重命名、导出和删除对话，并查看运行状态、上下文占用、花费和压缩信息。
- **两种分支方式**：**新会话**会从较早的消息创建独立会话文件；**从此处编辑**会在当前会话内创建分支。
- **引用其他会话**：在输入框输入 `#`，选一个对话，就能把它的（有长度上限的）记录作为历史上下文带进你的消息。
- **项目文件工具**：浏览和上传文件、查看 Git Diff，并预览源码、Markdown、图片、音频、PDF 和 DOCX；文件变化后会自动刷新。
- **Git worktree**：从侧边栏切换 checkout，同时把同一仓库不同 worktree 的会话归在一起。
- **网页配置**：无需离开 Pi Web，即可管理 Provider 登录和 API Key、模型、模型测试、插件包及技能。
- **英文、简体中文、繁体中文、韩文、俄文、阿拉伯文、法文和日文界面**：Pi Web 首次打开时跟随浏览器语言，也可在「设置 → 常规 → 语言」中切换语言。

## 快速开始

### 桌面版

| | 下载 | 系统要求 | 注意事项 |
| --- | --- | --- | --- |
| **Mac** | [Apple 芯片](https://github.com/agegr/pi-web/releases/latest/download/Pi-Web-macos-arm64.zip) · [Intel](https://github.com/agegr/pi-web/releases/latest/download/Pi-Web-macos-x64.zip) | macOS 13.5 或更高 | 拖进“应用程序”再打开。首次打开被拦下时，到 系统设置 → 隐私与安全性 点**仍要打开**，或在终端运行 `xattr -dr com.apple.quarantine "/Applications/Pi Web.app"`。[详细说明](./macos-app.zh-CN.md) |
| **Windows** | [x64](https://github.com/agegr/pi-web/releases/latest/download/Pi-Web-windows-x64.zip) · [Arm64](https://github.com/agegr/pi-web/releases/latest/download/Pi-Web-windows-arm64.zip) | Windows 10 或 11 | 解压到长期存放的文件夹，不要放在 Program Files。SmartScreen 提示时，点**更多信息** → **仍要运行**。[详细说明](./windows-app.zh-CN.md) |

### 通过 npm

Pi Web 要求 Node.js 22.19.0 或更高版本。先用 `node --version` 检查版本，然后运行：

```bash
npx @agegr/pi-web@latest
```

如果没有自动打开浏览器，请访问 [http://127.0.0.1:30141](http://127.0.0.1:30141)。

如需全局安装 `pi-web` 命令：

```bash
npm install -g @agegr/pi-web@latest
pi-web
```

命令：

```bash
pi-web version          # 打印已安装的版本
pi-web status           # 列出正在运行的服务
pi-web stop [--port N]  # 停止正在运行的服务
pi-web open [--port N]  # 在浏览器中打开正在运行的服务
pi-web update [--check] # 更新全局 npm 安装
pi-web set-password     # 设置登录密码
```

更新时先运行 `pi-web stop`，再运行 `pi-web update`。卸载时运行 `npm uninstall -g @agegr/pi-web`。

## 配置

`pi-web` 命令的选项。命令行参数优先于对应的环境变量。

| 参数或环境变量 | 用途 | 默认值 |
| --- | --- | --- |
| `--help`、`-h` | 打印启动选项并退出 | — |
| `--port <端口>`、`-p <端口>` 或 `PORT` | 服务端口 | `30141` |
| `--hostname <主机>`、`-H <主机>` 或 `PI_WEB_HOSTNAME` | 监听主机名 | `127.0.0.1` |
| `--no-open` 或 `PI_WEB_NO_OPEN=1` | 不自动打开浏览器 | 自动打开 |
| `PI_WEB_APP_NAME` | 安装后的 PWA 名称 | `Pi Web` |
| `PI_WEB_SKIP_VERSION_CHECK=1` | 关闭 Pi Web 的更新检查 | 未设置 |
| `PI_WEB_ALLOWED_HOSTS` | Pi Web 还接受的主机名，例如反向代理的主机名，用逗号分隔 | 未设置 |
| `PI_WEB_FRAME_ANCESTORS` | 允许用 iframe 嵌入 Pi Web 的来源，用逗号分隔 | 仅限同源 |
| `PI_WEB_WORKTREE_BASE_SUFFIX` | 新建 worktree 所在文件夹名的后缀 | `-worktrees` |
| `PI_WEB_PASSWORD` | 登录密码，优先于在设置里或用 `pi-web set-password` 设的密码；API 客户端用 Basic Auth，用户名 `pi` | 不设密码 |
| `PI_WEB_EASYTIER` | 手机访问使用的 `easytier-core` 路径，设了就不用下载 | 在设置里下载 |
| `PI_WEB_IDLE_TIMEOUT_MS` | 会话空闲多少毫秒后关闭；`0` 表示不关闭 | `600000`（10 分钟） |
| `PI_WEB_SHUTDOWN_DEADLINE_MS` | 留给扩展处理 `session_shutdown` 的毫秒数 | `5000`（5 秒） |
| `PI_CODEMODE_MAX_WORKERS` | 所有会话合计可同时运行的 codemode 脚本数；每个脚本最多用 256 MB | `8` |

例如：

```bash
pi-web -p 8080 --no-open
PI_WEB_APP_NAME='工作 Pi' pi-web
```

### 远程访问

能访问 Pi Web 的人，都能通过智能体在你的电脑上执行命令。桌面版在菜单里选**允许其他设备访问**并设置密码即可。通过 npm 运行时，只有设置了足够长的随机密码、并且在可信网络中，才监听非回环地址：

```bash
pi-web set-password
pi-web --hostname 0.0.0.0
```

新密码对正在运行的 Pi Web 立即生效。它保存在 pi 的 agent 目录下的 `pi-web-password`，只有你自己能读；也可以用 `PI_WEB_PASSWORD` 只为某一次启动设密码。

密码不会加密连接。要通过互联网访问，可以用**设置 › 手机访问**（测试版），它为手机建立加密连接，或者用反向代理提供 HTTPS，或者用 VPN；使用反向代理时把代理的主机名加入 `PI_WEB_ALLOWED_HOSTS`。

在不支持 Shared Worker 的浏览器里（部分 Android 浏览器），明文 HTTP 下同时开着很多会话、终端或预览时请求会排队；见 [Serving Pi Web over HTTP/2](./http2.md)。

### Docker

每个版本都会向 `ghcr.io/agegr/pi-web` 发布镜像，见 [Running Pi Web in Docker](./docker.md)。

### HTTP 代理

模型请求会走 `HTTP_PROXY`、`HTTPS_PROXY` 和 `NO_PROXY` 里的代理。

macOS 或 Linux：

```bash
HTTP_PROXY=http://127.0.0.1:7890 \
HTTPS_PROXY=http://127.0.0.1:7890 \
NO_PROXY=localhost,127.0.0.1 \
npx @agegr/pi-web@latest
```

Windows PowerShell：

```powershell
$env:HTTP_PROXY = "http://127.0.0.1:7890"
$env:HTTPS_PROXY = "http://127.0.0.1:7890"
$env:NO_PROXY = "localhost,127.0.0.1"
npx @agegr/pi-web@latest
```

## 注意事项

- **和 pi 共用**：Pi Web 使用 pi 的 `~/.pi/agent`（或 `PI_CODING_AGENT_DIR`），会话、模型、设置和登录状态两边都一样。要共用会话，就把 Pi Web 运行在 pi 所在的地方：同一台机器、容器或 WSL。
- **文件访问**：文件浏览器只显示 Pi Web 已知的项目文件夹，不能浏览整个磁盘。
- **Git worktree**：见 [Pi Web 里的 Worktree](./worktrees.zh-CN.md)。
- **集成接口**：嵌入 Pi Web 的应用可以替换会话行的右键菜单，服务端的 pi 扩展可以让会话不因空闲被关闭；见 [Integration Hooks](./integrations.md)。

## 插件

Pi Web 可以直接使用 [pi 的插件](./extensions.zh-CN.md)。除此之外，插件在这里还能做到比终端更多的事：在聊天里或侧边标签页里显示可以操作的[网页卡片](./integrations.md#web-cards-for-extension-tools-and-commands)。下面这些 Pi Web 自己的插件，展示了卡片能做什么：

| 额外的能力 | 示例插件 | 功能 |
| --- | --- | --- |
| 工具调用变成聊天里可以操作的卡片 | [`npm:@agegr/pi-ask-user`](../examples/pi-ask-user/README.md) | AI 向你提选择题，可以先试 `/ask-user-demo` |
| 你和 AI 在聊天旁边操作同一张卡片 | [`npm:@agegr/pi-tic-tac-toe`](../examples/pi-tic-tac-toe/README.md) | `/tic-tac-toe`：和 AI 下井字棋 |
| 侧边标签页里的 3D 画面，实时跟随 AI 的状态 | [`npm:@agegr/pi-buddy`](../examples/pi-buddy/README.md) | `/buddy`：会对 AI 状态作出反应的 3D 机器人 |
| 卡片里可以有实时画面、声音和触控操作 | [`npm:@agegr/pi-remote-desktop`](../examples/pi-remote-desktop/README.md) | `/desktop`：用手机查看和控制运行 Pi Web 的电脑（Mac 或 Windows） |

安装时，在 **设置 › 插件** 里填表中的名称，或运行 `pi install <名称>`，再开一个新会话。

## 开发

```bash
npm install
npm run dev
```

开发服务器运行在 [http://127.0.0.1:30141](http://127.0.0.1:30141)。常用检查命令：

```bash
npm test
node_modules/.bin/tsc --noEmit
npm run lint
```

`npm run build` 会替换 `.next/` 里的正式构建。如果这个目录里正运行着 `npm start` 的服务，不要执行它。

开始做新功能之前，请先阅读[参与贡献](./CONTRIBUTING.zh-CN.md)，了解哪些改动在范围内以及提交 PR 前的检查项。

贡献者文档：[国际化](./i18n.md)和[发布流程](./release.md)。

## 仓库结构

```text
app/             Next.js 界面和 API 路由
components/      React 界面组件
hooks/           客户端状态和交互 hooks
lib/             会话、智能体、模型、文件、Git 和安全逻辑
public/          静态资源和 PWA 文件
bin/             npm CLI 入口及启动参数解析
packaging/       macOS 和 Windows 桌面版
docs/            面向用户和贡献者的专题文档
demo/            发布到 GitHub Pages 的静态演示站（见 demo/README.md）
```

开发说明和 `docs/agents/` 下的专题笔记见 [AGENTS.md](../AGENTS.md)。

## 许可证

[MIT](../LICENSE)
