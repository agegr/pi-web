# Pi Web

[English](../README.md) | [简体中文](./README.zh-CN.md) | [繁體中文](./README.zh-TW.md) | [Русский](./README.ru.md)

[pi コーディングエージェント](https://github.com/earendil-works/pi) のローカルブラウザー UI です。Pi Web は pi と同じローカル設定とセッションファイルを使用し、ブラウザーから会話の検索と再開、エージェントの実行、モデルやリソースの設定、プロジェクトファイルの確認を行えます。

<a href="https://agegr.github.io/pi-web/"><img src="https://raw.githubusercontent.com/agegr/pi-web/main/docs/website.svg" height="56" alt="Pi Web website: agegr.github.io/pi-web"></a>

![構造化された Markdown、ツール呼び出し、プロジェクトナビゲーションとともに pi セッションを表示する Pi Web](https://raw.githubusercontent.com/agegr/pi-web/main/docs/screenshot2.png)

## 機能

- **セッションワークスペース**：プロジェクトごとに会話を閲覧、再開、名前変更、エクスポート、削除し、実行状態、コンテキスト使用量、コスト、コンパクション情報を確認できます。
- **2 種類の分岐**：**New session** は以前のメッセージから独立したセッションファイルを作成し、**Edit from here** は現在のセッション内にブランチを作成します。
- **ほかのセッションの参照**：入力欄で `#` を入力して会話を選ぶと、その記録（長さに上限あり）を過去のコンテキストとしてメッセージに含められます。
- **プロジェクトファイルツール**：ファイルの閲覧とアップロード、Git Diff の確認、ソース、Markdown、画像、音声、PDF、DOCX のプレビューに対応し、変更時は自動更新されます。
- **Git worktree**：同じリポジトリのセッションをまとめたまま、サイドバーからチェックアウトを切り替えられます。
- **Web での設定**：Pi Web を離れずに、Provider のログインと API Key、モデル、モデルテスト、プラグインパッケージ、スキルを管理できます。
- **英語、簡体字中国語、繁体字中国語、韓国語、ロシア語、アラビア語、フランス語の UI**：初回はブラウザーの言語に従い、設定 → 一般 → 言語から切り替えられます。

## クイックスタート

### デスクトップアプリ

| | ダウンロード | 動作環境 | 注意事項 |
| --- | --- | --- | --- |
| **Mac** | [Apple シリコン](https://github.com/agegr/pi-web/releases/latest/download/Pi-Web-macos-arm64.zip) · [Intel](https://github.com/agegr/pi-web/releases/latest/download/Pi-Web-macos-x64.zip) | macOS 13.5 以降 | 「アプリケーション」にドラッグして開きます。初回にブロックされたら、「システム設定」→「プライバシーとセキュリティ」で**このまま開く**をクリックするか、ターミナルで `xattr -dr com.apple.quarantine "/Applications/Pi Web.app"` を実行します。[詳細](./macos-app.md) |
| **Windows** | [x64](https://github.com/agegr/pi-web/releases/latest/download/Pi-Web-windows-x64.zip) · [Arm64](https://github.com/agegr/pi-web/releases/latest/download/Pi-Web-windows-arm64.zip) | Windows 10 または 11 | 残しておくフォルダー（Program Files 以外）に展開します。SmartScreen の警告が出たら、**詳細情報** → **実行**をクリックします。[詳細](./windows-app.md) |

### npm から

Pi Web には Node.js 22.19.0 以降が必要です。`node --version` でバージョンを確認してから、次を実行します：

```bash
npx @agegr/pi-web@latest
```

ブラウザーが開かない場合は [http://127.0.0.1:30141](http://127.0.0.1:30141) にアクセスしてください。

`pi-web` コマンドをグローバルにインストールする場合：

```bash
npm install -g @agegr/pi-web@latest
pi-web
```

コマンド：

```bash
pi-web version          # インストール済みのバージョンを表示
pi-web status           # 実行中のサーバーを一覧表示
pi-web stop [--port N]  # 実行中のサーバーを停止
pi-web open [--port N]  # 実行中のサーバーをブラウザーで開く
pi-web update [--check] # グローバル npm インストールを更新
pi-web set-password     # ログイン用パスワードを設定
```

更新時は `pi-web stop` を実行してから `pi-web update` を実行します。アンインストールするには `npm uninstall -g @agegr/pi-web` を実行します。

## 設定

`pi-web` コマンドのオプションです。コマンドラインオプションは対応する環境変数より優先されます。

| オプションまたは環境変数 | 用途 | デフォルト |
| --- | --- | --- |
| `--help`、`-h` | 起動オプションを表示して終了 | — |
| `--port <port>`、`-p <port>`、または `PORT` | サーバーポート | `30141` |
| `--hostname <host>`、`-H <host>`、または `PI_WEB_HOSTNAME` | バインドするホスト名 | `127.0.0.1` |
| `--no-open` または `PI_WEB_NO_OPEN=1` | ブラウザーを自動的に開かない | 自動的に開く |
| `PI_WEB_APP_NAME` | インストールした PWA の名前 | `Pi Web` |
| `PI_WEB_SKIP_VERSION_CHECK=1` | Pi Web の更新チェックを無効化 | 未設定 |
| `PI_WEB_ALLOWED_HOSTS` | Pi Web が受け付けるほかのホスト名（リバースプロキシのものなど）、カンマ区切り | 未設定 |
| `PI_WEB_FRAME_ANCESTORS` | Pi Web を iframe に埋め込めるオリジン、カンマ区切り | 同一オリジンのみ |
| `PI_WEB_WORKTREE_BASE_SUFFIX` | 新しい worktree を作成するフォルダ名の末尾 | `-worktrees` |
| `PI_WEB_PASSWORD` | ログイン用のパスワード。設定画面や `pi-web set-password` で設定したものより優先されます。API クライアントはユーザー名 `pi` の Basic Auth を使用 | パスワードなし |
| `PI_WEB_EASYTIER` | スマートフォンからのアクセスに使う `easytier-core` のパス。指定するとダウンロードは不要 | 設定画面でダウンロード |
| `PI_WEB_IDLE_TIMEOUT_MS` | アイドル状態のセッションを閉じるまでのミリ秒。`0` で閉じない | `600000`（10 分） |
| `PI_WEB_SHUTDOWN_DEADLINE_MS` | 拡張機能が `session_shutdown` を処理できるミリ秒 | `5000`（5 秒） |
| `PI_CODEMODE_MAX_WORKERS` | すべてのセッションで同時に実行できる codemode スクリプト数。各スクリプトは最大 256 MB | `8` |

例：

```bash
pi-web -p 8080 --no-open
PI_WEB_APP_NAME='Work Pi' pi-web
```

### リモートアクセス

Pi Web にアクセスできる人は、エージェントを通じてこのコンピューターでコマンドを実行できます。デスクトップアプリでは、メニューの **Allow Access from Other Devices** を選んでパスワードを設定します。npm から実行する場合は、十分に長いランダムなパスワードを設定し、信頼できるネットワークでのみループバック以外のアドレスにバインドしてください：

```bash
pi-web set-password
pi-web --hostname 0.0.0.0
```

新しいパスワードは実行中の Pi Web にもすぐ反映されます。pi の agent フォルダーの `pi-web-password` に、本人だけが読める形で保存されます。

パスワードは接続を暗号化しません。インターネット経由で使う場合は、**設定 › スマートフォンからのアクセス**（英語表示では Phone access、ベータ版）か、リバースプロキシによる HTTPS か VPN を使い、プロキシのホスト名を `PI_WEB_ALLOWED_HOSTS` に追加してください。

Shared Worker に対応していないブラウザー（一部の Android ブラウザー）では、平文 HTTP でチャット、ターミナル、プレビューを多数開くとリクエストが待たされます。[Serving Pi Web over HTTP/2](./http2.md) を参照してください。

### Docker

リリースごとに `ghcr.io/agegr/pi-web` へイメージを公開しています。[Running Pi Web in Docker](./docker.md) を参照してください。

### HTTP プロキシ

モデルへのリクエストは `HTTP_PROXY`、`HTTPS_PROXY`、`NO_PROXY` のプロキシを経由します。

macOS または Linux：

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

## 注意事項

- **pi と共有**：Pi Web は pi の `~/.pi/agent`（または `PI_CODING_AGENT_DIR`）を使うので、セッション、モデル、設定、ログイン状態は両方で同じです。セッションを共有するには、pi と同じ場所（同じマシン、コンテナー、WSL）で Pi Web を実行してください。
- **ファイルアクセス**：ファイルブラウザーに表示されるのは Pi Web が知っているプロジェクトフォルダーだけで、ディスク全体ではありません。
- **Git worktree**：[Worktrees in Pi Web](./worktrees.md) を参照してください。
- **連携フック**：Pi Web を組み込むアプリはセッション行のコンテキストメニューを置き換えられ、サーバー側の pi 拡張機能はセッションのアイドル終了を防げます。[Integration Hooks](./integrations.md) を参照してください。

## プラグイン

Pi Web では [pi のプラグイン](./extensions.md)がそのまま使えます。さらに、ターミナルではできない表示もできます。チャット内やサイドのタブに、操作できる[Web カード](./integrations.md#web-cards-for-extension-tools-and-commands)を描けます。Pi Web 独自の次のプラグインが、その例です：

| Pi Web で加わる機能 | プラグインの例 | 内容 |
| --- | --- | --- |
| ツール呼び出しがチャット内の操作できるカードに | [`npm:@agegr/pi-ask-user`](../examples/pi-ask-user/README.md) | エージェントが選択式の質問をします。まず `/ask-user-demo` をお試しください |
| チャットの横で、あなたとエージェントが同じカードを操作 | [`npm:@agegr/pi-tic-tac-toe`](../examples/pi-tic-tac-toe/README.md) | `/tic-tac-toe`：エージェントと三目並べで対戦 |
| サイドのタブの 3D 表示が、エージェントの状態にリアルタイムで追従 | [`npm:@agegr/pi-buddy`](../examples/pi-buddy/README.md) | `/buddy`：エージェントに反応する 3D ロボット |
| カード内のライブ映像、音声、タッチ操作 | [`npm:@agegr/pi-remote-desktop`](../examples/pi-remote-desktop/README.md) | `/desktop`：Pi Web を実行している Mac や PC をスマートフォンから見て操作 |

インストールするには、**Settings › Plugins** で表の名前を入力するか、`pi install <名前>` を実行し、新しいセッションを開いてください。

## 開発

```bash
npm install
npm run dev
```

開発サーバーは [http://127.0.0.1:30141](http://127.0.0.1:30141) で動作します。一般的なチェックは次のコマンドで実行します：

```bash
npm test
node_modules/.bin/tsc --noEmit
npm run lint
```

`npm run build` は `.next/` の本番ビルドを置き換えます。`npm start` のサーバーが動作中のチェックアウトでは実行しないでください。

新機能に取りかかる前に、[Contributing](../CONTRIBUTING.md) で対象範囲とプルリクエスト前のチェック項目を確認してください。

コントリビューター向けガイド：[Internationalization](./i18n.md) と [Release process](./release.md)。

## リポジトリ構成

```text
app/             Next.js UI と API ルート
components/      React UI コンポーネント
hooks/           クライアントの状態と操作に関する hooks
lib/             セッション、エージェント、モデル、ファイル、Git、セキュリティのロジック
public/          静的アセットと PWA ファイル
bin/             npm CLI エントリポイントと起動オプションの解析
packaging/       macOS と Windows のデスクトップアプリ
docs/            ユーザーおよびコントリビューター向けの個別ガイド
demo/            GitHub Pages で公開する静的デモ（demo/README.md を参照）
```

開発メモと `docs/agents/` のトピックノートについては [AGENTS.md](../AGENTS.md) を参照してください。

## ライセンス

[MIT](../LICENSE)
