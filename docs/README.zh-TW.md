# Pi Web

[English](../README.md) | [简体中文](./README.zh-CN.md) | [日本語](./README.ja.md) | [Русский](./README.ru.md)

[pi coding agent](https://github.com/earendil-works/pi) 的本機瀏覽器介面。Pi Web 與 pi 使用相同的本機設定和工作階段檔案，因此你可以在瀏覽器中瀏覽並繼續對話、執行 Agent、設定模型與資源，以及查看專案檔案。

<a href="https://agegr.github.io/pi-web/"><img src="https://raw.githubusercontent.com/agegr/pi-web/main/docs/website.svg" height="56" alt="Pi Web website: agegr.github.io/pi-web"></a>

![Pi Web 顯示一個 pi 工作階段，包含結構化 Markdown、工具呼叫和專案導覽](https://raw.githubusercontent.com/agegr/pi-web/main/docs/screenshot2.png)

## 功能

- **工作階段工作區**：依專案分組，瀏覽、繼續、重新命名、匯出和刪除對話，並顯示執行狀態、上下文用量、費用和壓縮詳情。
- **兩種分支方式**：**新增工作階段**會從先前的訊息建立獨立的工作階段檔案；**從此處編輯**會在目前的工作階段中建立分支。
- **引用其他工作階段**：在輸入框中輸入 `#`，選擇一個對話，即可將其紀錄（有長度上限）作為歷史上下文加入你的訊息。
- **專案檔案工具**：瀏覽和上傳檔案、檢視 Git diff，並預覽原始碼、Markdown、圖片、音訊、PDF 和 DOCX 檔案，且會自動重新整理。
- **Git worktree**：從側邊欄切換 checkout，同一儲存庫的工作階段仍會歸在一起。
- **網頁設定**：不必離開 Pi Web，即可管理 Provider 登入與 API Key、模型、模型測試、外掛套件和技能。
- **英文、簡體中文、繁體中文、韓文、俄文、阿拉伯文和法文介面**：Pi Web 一開始會依照瀏覽器語言顯示，可在「設定 → 一般 → 語言」中變更。

## 快速開始

### 桌面版應用程式

| | 下載 | 系統需求 | 略過首次打開的攔截（選用） |
| --- | --- | --- | --- |
| **Mac** | [Apple 晶片](https://github.com/agegr/pi-web/releases/latest/download/Pi-Web-macos-arm64.zip) · [Intel](https://github.com/agegr/pi-web/releases/latest/download/Pi-Web-macos-x64.zip) | macOS 13.5 或更新版本 | `xattr -dr com.apple.quarantine "/Applications/Pi Web.app"` |
| **Windows** | [x64](https://github.com/agegr/pi-web/releases/latest/download/Pi-Web-windows-x64.zip) · [Arm64](https://github.com/agegr/pi-web/releases/latest/download/Pi-Web-windows-arm64.zip) | Windows 10 或 11 | — |

- **Mac**：打開 zip，將 **Pi Web** 拖到「應用程式」後打開。第一次打開時，請到「系統設定 → 隱私權與安全性」按一下**強制打開**；也可以在打開前，先在「終端機」執行表格中的指令。詳見 [Pi Web for Mac](./macos-app.md)。
- **Windows**：將 zip 解壓縮到要長期保留的資料夾（不要放在 Program Files），然後執行 **Pi Web.exe**。如果 SmartScreen 顯示「Windows 已保護您的電腦」，請按一下**其他資訊**，再按**仍要執行**，只需一次。詳見 [Pi Web for Windows](./windows-app.md)。

### 透過 npm

Pi Web 需要 Node.js 22.19.0 或更新版本。先用 `node --version` 檢查版本，再執行：

```bash
npx @agegr/pi-web@latest
```

如果沒有自動開啟瀏覽器，請前往 [http://127.0.0.1:30141](http://127.0.0.1:30141)。

若要全域安裝 `pi-web` 指令：

```bash
npm install -g @agegr/pi-web@latest
pi-web
```

指令：

```bash
pi-web version          # 顯示已安裝的版本
pi-web status           # 列出執行中的伺服器
pi-web stop [--port N]  # 停止執行中的伺服器
pi-web open [--port N]  # 在瀏覽器中開啟執行中的伺服器
pi-web update [--check] # 更新全域 npm 安裝
```

更新時，先執行 `pi-web stop`，再執行 `pi-web update`。解除安裝請執行 `npm uninstall -g @agegr/pi-web`。

## 外掛

這些是 Pi Web 自己的外掛，原始碼就在本儲存庫。在 **設定 › 外掛** 中填入表格裡的名稱即可安裝，也可以執行 `pi install <名稱>`，然後新增一個工作階段：

| 外掛 | 功能 |
| --- | --- |
| [`npm:@agegr/pi-remote-desktop`](../examples/pi-remote-desktop/README.md) | `/desktop`：在手機或另一台電腦上檢視和控制執行 Pi Web 的 Mac 或 Windows 電腦，也能聽到聲音 |
| [`npm:@agegr/pi-ask-user`](../examples/pi-ask-user/README.md) | Agent 在卡片中向你提出選擇題。可以先試試 `/ask-user-demo` |
| [`npm:@agegr/pi-buddy`](../examples/pi-buddy/README.md) | `/buddy`：右側分頁中的 3D 機器人，會隨 Agent 的狀態做出反應 |
| [`npm:@agegr/pi-tic-tac-toe`](../examples/pi-tic-tac-toe/README.md) | `/tic-tac-toe`：與 Agent 對弈的井字棋棋盤 |

為 pi CLI 撰寫的外掛也可直接使用。更多外掛、顯示位置，以及與終端機版本的差異，請參閱 [Using pi Plugins in Pi Web](./extensions.md)。若要自行撰寫帶有卡片的外掛，請參閱 [Integration Hooks](./integrations.md#web-cards-for-extension-tools-and-commands)。

## 設定

以下是 `pi-web` 指令的選項。命令列選項會覆寫對應的環境變數。

| 選項或環境變數 | 用途 | 預設值 |
| --- | --- | --- |
| `--help`、`-h` | 顯示啟動選項後結束 | — |
| `--port <port>`、`-p <port>` 或 `PORT` | 伺服器連接埠 | `30141` |
| `--hostname <host>`、`-H <host>` 或 `PI_WEB_HOSTNAME` | 綁定的主機名稱 | `127.0.0.1` |
| `--no-open` 或 `PI_WEB_NO_OPEN=1` | 不自動開啟瀏覽器 | 自動開啟瀏覽器 |
| `PI_WEB_APP_NAME` | 安裝後的 PWA 名稱 | `Pi Web` |
| `PI_WEB_SKIP_VERSION_CHECK=1` | 停用 Pi Web 更新檢查 | 未設定 |
| `PI_WEB_ALLOWED_HOSTS` | Pi Web 另外接受的主機名稱（例如反向代理伺服器的主機名稱），以逗號分隔 | 未設定 |
| `PI_WEB_FRAME_ANCESTORS` | 允許以 iframe 嵌入 Pi Web 的來源，以逗號分隔 | 僅限同源 |
| `PI_WEB_WORKTREE_BASE_SUFFIX` | 建立新 worktree 時所在資料夾的後綴 | `-worktrees` |
| `PI_WEB_PASSWORD` | 登入用密碼；API 用戶端使用 Basic Auth，使用者名稱為 `pi` | 無密碼 |
| `PI_WEB_IDLE_TIMEOUT_MS` | 工作階段閒置多少毫秒後關閉；`0` 表示保持開啟 | `600000`（10 分鐘） |
| `PI_WEB_SHUTDOWN_DEADLINE_MS` | 擴充功能處理 `session_shutdown` 可用的毫秒數 | `5000`（5 秒） |
| `PI_CODEMODE_MAX_WORKERS` | 所有工作階段合計可同時執行的 codemode 指令稿數量；每個最多可使用 256 MB | `8` |

例如：

```bash
pi-web -p 8080 --no-open
PI_WEB_APP_NAME='工作 Pi' pi-web
```

### 遠端存取

任何能連到 Pi Web 的人，都能透過 Agent 在你的電腦上執行指令。桌面版應用程式請在選單中選擇**允許其他裝置存取**並設定密碼。透過 npm 安裝時，只有在設定了夠長的隨機密碼、且處於你信任的網路中，才可綁定到非回送（non-loopback）位址：

```bash
PI_WEB_PASSWORD='夠長的隨機密碼' pi-web --hostname 0.0.0.0
```

密碼並不會加密連線。若要透過網際網路存取，請使用桌面版應用程式的**手機遠端存取**（測試版；[Mac](./macos-app.md#phone-access-from-anywhere)、[Windows](./windows-app.md#phone-access-from-anywhere)）、透過反向代理伺服器使用 HTTPS，或使用 VPN；並將代理伺服器的主機名稱加入 `PI_WEB_ALLOWED_HOSTS`。

在不支援 Shared Worker 的瀏覽器中（部分 Android 瀏覽器），使用純 HTTP 同時開啟許多聊天、終端機或預覽會讓請求排隊等待；請參閱 [Serving Pi Web over HTTP/2](./http2.md)。

### Docker

每個版本都會發布映像檔到 `ghcr.io/agegr/pi-web`。請參閱 [Running Pi Web in Docker](./docker.md)。

### HTTP 代理伺服器

模型請求會經由 `HTTP_PROXY`、`HTTPS_PROXY` 和 `NO_PROXY` 指定的代理伺服器。

在 macOS 或 Linux 上：

```bash
HTTP_PROXY=http://127.0.0.1:7890 \
HTTPS_PROXY=http://127.0.0.1:7890 \
NO_PROXY=localhost,127.0.0.1 \
npx @agegr/pi-web@latest
```

在 Windows PowerShell 上：

```powershell
$env:HTTP_PROXY = "http://127.0.0.1:7890"
$env:HTTPS_PROXY = "http://127.0.0.1:7890"
$env:NO_PROXY = "localhost,127.0.0.1"
npx @agegr/pi-web@latest
```

## 注意事項

- **與 pi 共用**：Pi Web 使用 pi 的 `~/.pi/agent`（或 `PI_CODING_AGENT_DIR`），因此兩者的工作階段、模型、設定和登入狀態都相同。若要共用工作階段，請在執行 pi 的同一環境中執行 Pi Web：同一台機器、容器或 WSL。
- **檔案存取**：檔案瀏覽器只顯示 Pi Web 已知的專案資料夾，而非整個磁碟。
- **Git worktree**：請參閱 [Worktrees in Pi Web](./worktrees.md)。
- **整合掛鉤**：嵌入 Pi Web 的應用程式可以取代工作階段列的右鍵選單，伺服器端的 pi 擴充功能可以讓工作階段不因閒置而關閉；請參閱 [Integration Hooks](./integrations.md)。

## 開發

```bash
npm install
npm run dev
```

開發伺服器執行於 [http://127.0.0.1:30141](http://127.0.0.1:30141)。以下是常用的檢查指令：

```bash
npm test
node_modules/.bin/tsc --noEmit
npm run lint
```

`npm run build` 會取代 `.next/` 裡的正式建置。如果這個目錄裡正執行著 `npm start` 的伺服器，請勿執行它。

開始開發功能前，請先閱讀[貢獻指南](../CONTRIBUTING.md)，了解哪些內容在範圍內以及 pull request 檢查清單。

貢獻者指南：[國際化](./i18n.md)和[發布流程](./release.md)。

## 儲存庫結構

```text
app/             Next.js 介面和 API 路由
components/      React 介面元件
hooks/           用戶端狀態和互動 hooks
lib/             工作階段、Agent、模型、檔案、Git 和安全邏輯
public/          靜態資源和 PWA 檔案
bin/             npm CLI 進入點和啟動選項解析
packaging/       macOS 和 Windows 桌面版應用程式
docs/            針對特定主題的使用者與貢獻者指南
demo/            發布到 GitHub Pages 的靜態瀏覽器示範（見 demo/README.md）
```

開發筆記請參閱 [AGENTS.md](../AGENTS.md)，各主題筆記位於 `docs/agents/`。

## 授權

[MIT](../LICENSE)
