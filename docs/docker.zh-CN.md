# 在 Docker 里运行 Pi Web

[English](./docker.md)

仓库自带生产镜像和 Compose 示例。镜像以非特权用户 `node` 运行，在容器内监听 `30141` 端口，并带有 `bash`、`git` 和 `openssh-client`，供 Pi Web 的终端、Shell 和 Git 功能使用。启动 Pi Web 不需要 Docker 专用的环境变量，容器内的监听地址和端口由镜像设好。Compose 示例要求设置密码，以免这个权限很高的界面在没有登录保护时被意外暴露。

## 用 Compose 启动

```sh
cp .env.example .env
# 编辑 .env，把 PI_WEB_PASSWORD 设成一个足够长、不与别处重复的密码。
mkdir -p workspace
docker compose up --build -d
```

打开 <http://localhost:30141>。发布的端口只绑定在宿主机的回环地址上。要换一个本机端口，在 `.env` 里设置 `PI_WEB_PORT`；容器内仍然监听 `30141`。

用 Podman 时，装好 Compose provider 后运行 `podman compose up --build -d`。不用 Compose、只构建镜像，运行 `podman build -t pi-web .`。

## 从手机或另一台电脑访问

浏览器只在 HTTPS 下提供通知，所以应通过 HTTPS 访问 Pi Web，而不是直接把端口开放给网络。在 Tailscale 网络里，[`tailscale serve`](https://tailscale.com/kb/1312/serve) 可以用真实证书做到这一点，并且只对这个网络里的设备开放。Docker 宿主机（例如 NAS）上已经运行 Tailscale 时：

1. 在 `.env` 里填宿主机的 Tailscale 名称，再运行一次 `docker compose up -d`：

   ```dotenv
   PI_WEB_ALLOWED_HOSTS=nas.your-tailnet.ts.net
   ```

2. 代理发布的端口：

   ```sh
   tailscale serve --bg 30141
   ```

   如果你的 tailnet 还没有 HTTPS 证书，先启用它（[方法](https://tailscale.com/kb/1153/enabling-https)）。有证书的机器名会出现在公开日志里。

3. 在另一台设备上打开 `https://nas.your-tailnet.ts.net`，用 `PI_WEB_PASSWORD` 登录。在 Chrome 或 Edge 里，可以从浏览器菜单把它安装成应用，它会有自己的窗口和图标。

在其他私有网络里，用反向代理加上设备信任的证书，效果相同，见 [Serving Pi Web over HTTP/2](http2.md#remote-access)。

手机也可以用**设置 › 手机访问**（测试版），不需要证书，也不需要自己的私有网络。EasyTier 会下载到 agent 卷里，运行时不需要额外权限。多数容器只能通过中继连到手机，速度较慢；用 `network_mode: host` 更容易直连。

## 持久化的卷和挂载的目录

`compose.yaml` 里有两种不同的挂载：

| 容器内路径 | Compose 示例 | 用途 |
| --- | --- | --- |
| `/home/node/.pi/agent` | 命名卷 `pi-agent-data` | **最主要的持久化数据。** 镜像设置了 `HOME=/home/node`，所以这里就是 pi 默认的 agent 目录。会话记录、模型和 Provider 的配置与凭据、扩展和包、MCP 设置与登录信息，以及 Pi Web 自己保存在 agent 目录里的状态都在这里。必须可写。 |
| `/home/node/pi-cwd` | 命名卷 `pi-cwd-data` | 保存新会话的默认目录（`~/pi-cwd/YYYYMMDD`）和其中创建的文件。 |
| `/workspace` | 从 `WORKSPACE_DIR` 绑定挂载 | 智能体要浏览、编辑并在其中执行命令的项目文件。正常写代码时必须可写。 |

命名的 agent 卷会自动初始化，重建容器后数据仍在。要改用宿主机上已有的 pi agent 目录，把 `pi-agent-data` 那一行换成绑定挂载，例如：

```yaml
      - ${HOME}/.pi/agent:/home/node/.pi/agent
```

这个挂载是可读写的，因为 Pi Web 会更新其中的设置、凭据、会话数据和其他文件。请确保容器里的 `node` 用户能写入宿主机的这个目录，不要以只读方式挂载。目录里有敏感的 Provider 凭据，挂载后 Pi Web 就能访问它们。

按需要还可以挂载：

- `~/.agents/skills` 到 `/home/node/.agents/skills`（只使用技能时只读即可；要在容器里安装或管理全局技能则需要可读写）。
- `~/.ssh` 到 `/home/node/.ssh`，让智能体能通过 SSH 克隆私有仓库。
- 宿主机的项目目录到容器内相同的绝对路径。
- 会话或 worktree 用到的其他项目目录，到容器内对应的路径。

`.pi/`、`.agents/` 这类项目内的配置，会随项目目录一起挂载进来。如果使用默认的新会话目录（`/home/node/pi-cwd/YYYYMMDD`），也要给它挂载单独的持久卷，或者选择已挂载的工作区作为会话的工作目录。

### 重新打开已有的会话

会话会记录创建时工作目录的绝对路径。把宿主机的项目挂载到 `/workspace`，**不会**让记录为 `/home/alice/src/project` 的旧会话指向 `/workspace`。要让旧会话带着原来的工作目录继续，需要把用到的每个宿主机目录挂载到容器内相同的绝对路径，并且每次运行都保持同样的路径。只有一个工作区时，在 `.env` 里把 `WORKSPACE_DIR` 和 `WORKSPACE_CONTAINER_DIR` 设成同一个绝对路径，例如：

```dotenv
WORKSPACE_DIR=/home/alice/src/project
WORKSPACE_CONTAINER_DIR=/home/alice/src/project
```

创建会话时宿主机上的路径必须挂载到容器里。导入会话时不会改写路径。

在启用 SELinux 的宿主机上用 Podman 时，绑定挂载可能需要加 `:Z` 后缀。rootless 的 Podman 或 Docker 还要求 UID 1000（镜像里的 `node` 用户）有权访问挂载的文件，请相应调整宿主机上的属主，或使用容器引擎的用户命名空间映射。

### 通过 SSH 克隆

镜像带有 `ssh`、`ssh-keygen`、`ssh-keyscan` 和 `ssh-add`，容器里有密钥和服务器的主机公钥后，`git clone git@…` 就能用。要使用已有的密钥，挂载它所在的目录。只读就够，但要先在宿主机上添加主机公钥，因为 ssh 无法写入只读目录里的 `known_hosts`：

```yaml
      - ${HOME}/.ssh:/home/node/.ssh:ro
```

也可以在终端里为容器新建一个密钥。这需要可写的 `~/.ssh`，所以要以可读写方式挂载，或者把密钥生成在某个已挂载的目录里，再用 `GIT_SSH_COMMAND` 指向它：

```sh
mkdir -p ~/.ssh && chmod 700 ~/.ssh
ssh-keygen -t ed25519 -f ~/.ssh/id_ed25519 -N '' -C 'pi-web'
```

把公钥添加到 Git 托管平台，并记录它的主机公钥，否则第一次克隆会停在智能体无法回答的交互确认上：

```sh
ssh-keyscan github.com >> ~/.ssh/known_hosts
```

SSH 拒绝使用其他用户也能读取的密钥，所以绑定挂载的 `~/.ssh` 必须属于 UID 1000（镜像里的 `node` 用户），目录权限为 `700`，私钥权限为 `600`。不要把私钥打包进镜像。

## 环境变量

Compose 文件明确设置了这些变量：

| 变量 | 容器内的值或要求 | 用途 |
| --- | --- | --- |
| `PORT` | `30141` | 容器内的 HTTP 端口。修改时，Compose 里的容器端口也要一起改。 |
| `PI_WEB_HOSTNAME` | `0.0.0.0` | 通过容器网络访问时必需；在容器外，Pi Web 默认只监听回环地址。 |
| `PI_WEB_NO_OPEN` | `1` | 不在容器里尝试打开浏览器。 |
| `PI_CODING_AGENT_DIR` | `/home/node/.pi/agent` | 让 pi 和 Pi Web 使用持久化的 agent 挂载；默认是 `$HOME/.pi/agent`。 |
| `PI_WEB_PASSWORD` | Compose 要求必须设置 | 浏览器登录密码，设置后不能在设置里更改。请用强密码。 |
| `PI_WEB_ALLOWED_HOSTS` | 可选，默认为空 | 代理或自定义主机名，需完全一致，用逗号分隔。反向代理转发的主机名不被 Pi Web 接受时设置它。 |
| `PI_WEB_FRAME_ANCESTORS` | 可选，默认为空 | 允许用 iframe 嵌入 Pi Web 的其他来源，写成 CSP 来源，用逗号分隔，例如 `https://portal.example`。不设置时只有 Pi Web 自己的来源可以嵌入。 |
| `PI_WEB_SKIP_VERSION_CHECK` | `1` | 在这种部署里关闭 Pi Web 的更新检查。 |

启动 Web 服务不需要任何模型的 API Key。可以在模型面板里配置 Provider 凭据，或者持久化已有的 pi agent 目录。除非使用本地 Provider，请求 Provider 的 API 仍然需要网络。

其他支持的变量通过服务的 `environment:` 传入。Compose 只用 `.env` 做变量替换，仅在那里添加变量不会把它传进容器，见 [Docker 的环境变量文档](https://docs.docker.com/compose/how-tos/environment-variables/set-environment-variables/)。例如，在 `compose.yaml` 已有的环境变量旁边加上：

```yaml
      PI_WEB_APP_NAME: ${PI_WEB_APP_NAME:-Pi Web}
```

然后在 `.env` 里设置 `PI_WEB_APP_NAME=Work Pi`，运行 `docker compose up -d`，用新的环境变量重建服务。`docker compose restart` 会沿用容器原来的环境变量。下面这些可选变量也要这样明确传入：

- `PI_WEB_APP_NAME`：PWA 名称。
- `PI_WEB_IDLE_TIMEOUT_MS`、`PI_WEB_SHUTDOWN_DEADLINE_MS`、`PI_WEB_MCP_IDLE_MS`：会话和 MCP 的生命周期时间。
- `PI_CODEMODE_MAX_WORKERS`：pi codemode 的 worker 数量上限。
- `HTTP_PROXY`、`HTTPS_PROXY`、`NO_PROXY`：出站代理。
- `PI_OFFLINE`：关闭在线模型目录，以及插件和 Pi Web 的更新检查。
- `PI_WEB_DISABLE_MCP`：关闭 MCP 集成。
- `PI_WEB_PUSH_SUBJECT`：可选的 Web Push VAPID subject。
- `GITHUB_TOKEN` 或 `GH_TOKEN`：检查技能更新时使用的 GitHub API Token，可选；`SKILLS_API_URL` 用来替换技能服务的地址。
- `PI_WEB_PERF`、`PI_WEB_SSE_BACKLOG_LIMIT_BYTES`：性能诊断和 SSE 背压调节。
- `PI_WEB_WORKTREE_BASE_SUFFIX`：Pi Web 新建 worktree 所在文件夹名的后缀，见 [worktrees.zh-CN.md](worktrees.zh-CN.md)。

各选项的默认值和取值要求见 [README 的“配置”一节](./README.zh-CN.md#配置)。不要把密码或 Provider 的 Token 打包进镜像。

## 安全说明

Pi Web 可以调用工具、执行 Shell 命令、修改项目文件，并能访问所挂载的 agent 目录里的凭据。请把它当作受信任的本地应用，而不是公开网站。Compose 把发布的端口绑定在 `127.0.0.1`；要远程访问，请使用可信的 HTTPS 反向代理或 VPN，保持密码登录开启，并把转发的主机名加入 `PI_WEB_ALLOWED_HOSTS`。不要把明文 HTTP 暴露到公网。

智能体可以写入挂载的工作区。只挂载你愿意让 Pi Web 访问的目录，并保护好可写的 agent 目录和 Provider 凭据。

## 已发布的镜像

推送 `v*` 版本标签后，Release 工作流（`.github/workflows/publish.yml`）会在发布 npm 包的同时，向 GHCR 发布 `linux/amd64` 和 `linux/arm64` 镜像：`ghcr.io/agegr/pi-web:<version>`、`:<major>.<minor>` 和 `:latest`。它使用内置的 `GITHUB_TOKEN`，不需要额外的镜像仓库密钥。

要运行已发布的镜像而不是自己构建，把 `compose.yaml` 里的 `build:` 一段换成：

```yaml
    image: ghcr.io/agegr/pi-web:latest
```
