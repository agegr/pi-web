# Running Pi Web in Docker

[简体中文](./docker.zh-CN.md)

This project ships a production image and a Compose example. The image runs as the unprivileged `node` user, listens on port `30141` inside the container, and includes `bash`, `git` and `openssh-client` for Pi Web's terminal, shell, and Git features. The application itself does not require a Docker-specific environment variable to start; the image supplies its container bind address and port. The Compose example requires a password so the high-privilege UI is not accidentally exposed without authentication.

## Start with Compose

```sh
cp .env.example .env
# Edit .env and set PI_WEB_PASSWORD to a long, unique secret.
mkdir -p workspace
docker compose up --build -d
```

Open <http://localhost:30141>. The published port is bound to host loopback only. To use another local port, set `PI_WEB_PORT` in `.env`; the application still listens on `30141` inside the container.

The equivalent Podman command is `podman compose up --build -d` when the Compose provider is installed. To build without Compose, run `podman build -t pi-web .`.

## From a phone or another computer

Browsers offer notifications only over HTTPS, so serve Pi Web over HTTPS rather than opening its port to your network. On a Tailscale network, [`tailscale serve`](https://tailscale.com/kb/1312/serve) does that with a real certificate, for devices on that network only. With Tailscale running on the Docker host (a NAS, for example):

1. Set the host's Tailscale name in `.env`, then run `docker compose up -d` again:

   ```dotenv
   PI_WEB_ALLOWED_HOSTS=nas.your-tailnet.ts.net
   ```

2. Serve the published port:

   ```sh
   tailscale serve --bg 30141
   ```

   If your tailnet has no HTTPS certificates yet, enable them first ([how](https://tailscale.com/kb/1153/enabling-https)). Machine names with a certificate are listed in a public log.

3. Open `https://nas.your-tailnet.ts.net` on the other device and sign in with `PI_WEB_PASSWORD`. In Chrome or Edge, install it as an app from the browser's menu: it gets its own window and icon.

On another kind of private network, a reverse proxy with a certificate the devices trust does the same; see [Serving Pi Web over HTTP/2](http2.md#remote-access).

For a phone, **Settings › Phone access** (beta) needs neither a certificate nor a private network of your own. EasyTier is downloaded into the agent volume and runs without extra privileges. Most containers only reach a phone through a relay, which is slower; `network_mode: host` gives it a direct way more often.

## Persistent and injected volumes

`compose.yaml` deliberately shows two different kinds of mount:

| Container path | Compose example | Why it is used |
| --- | --- | --- |
| `/home/node/.pi/agent` | Named volume `pi-agent-data` | **The primary persistent data mount.** This is Pi's default agent directory because the image sets `HOME=/home/node`. It holds sessions/transcripts, model and provider configuration/credentials, extensions and packages, MCP settings/auth, and Pi Web's own agent-scoped state. It must be writable. |
| `/home/node/pi-cwd` | Named volume `pi-cwd-data` | Persists the default new-session directories (`~/pi-cwd/YYYYMMDD`) and files created there. |
| `/workspace` | Bind mount from `WORKSPACE_DIR` | Project files the agent should browse, edit, and run commands in. It must be writable for normal coding use. |

The named agent volume is initialized automatically and persists across container recreation. To use an existing host Pi agent directory instead, replace the `pi-agent-data` entry with a bind mount, for example:

```yaml
      - ${HOME}/.pi/agent:/home/node/.pi/agent
```

That bind mount is read/write because Pi Web updates settings, credentials, session data, and other files there. Ensure the container's `node` user can write to the host directory. Do not mount the host agent directory read-only. It contains sensitive provider credentials and grants Pi Web access to them.

Other useful optional mounts, depending on your setup:

- `~/.agents/skills` to `/home/node/.agents/skills` (read-only if skills are only consumed; read/write if you install/manage global skills in the container).
- `~/.ssh` to `/home/node/.ssh` when the agent should clone private repositories over SSH.
- A host project folder to the same absolute path inside the container.
- Additional project directories to their corresponding container paths if sessions/worktrees use them.

Project-local configuration such as `.pi/` and `.agents/` is already included when its project directory is bind-mounted. If you use the default new-session folder (`/home/node/pi-cwd/YYYYMMDD`), mount a separate persistent volume there too, or select a mounted workspace as the session cwd.

### Reopening existing sessions

Session records contain the absolute working-directory path used when they were created. Mounting a host project at `/workspace` does **not** make an old session recorded as `/home/alice/src/project` resolve to `/workspace`. To resume old sessions with their working directories intact, mount each needed host directory at that same absolute path inside the container and retain the same path between runs. Set both `WORKSPACE_DIR` and `WORKSPACE_CONTAINER_DIR` in `.env` to identical absolute paths for a single workspace, for example:

```dotenv
WORKSPACE_DIR=/home/alice/src/project
WORKSPACE_CONTAINER_DIR=/home/alice/src/project
```

The paths that existed on the host when the sessions were created must be mounted into the container. Paths are not rewritten when sessions are imported.

For Podman on SELinux hosts, bind mounts may need a `:Z` label suffix. Rootless Podman/Docker bind mounts also need permissions that let UID 1000 (the image's `node` user) access the files; adjust host ownership or use your engine's user-namespace mapping as appropriate.

### Cloning over SSH

The image ships `ssh`, `ssh-keygen`, `ssh-keyscan` and `ssh-add`, so `git clone git@…` works once the container has a key and the server's host key. To use a key you already have, mount its directory — read-only is enough, but then add the host keys on the host first, because ssh cannot write `known_hosts` there:

```yaml
      - ${HOME}/.ssh:/home/node/.ssh:ro
```

To create one in the container instead, use the terminal; a writable `~/.ssh` is needed, so mount it read/write or generate the key in a mounted folder and point `GIT_SSH_COMMAND` at it:

```sh
mkdir -p ~/.ssh && chmod 700 ~/.ssh
ssh-keygen -t ed25519 -f ~/.ssh/id_ed25519 -N '' -C 'pi-web'
```

Add the public key to the Git host, and record its host key so the first clone does not stop at an interactive confirmation the agent cannot answer:

```sh
ssh-keyscan github.com >> ~/.ssh/known_hosts
```

SSH refuses a key that other users can read, so a bind-mounted `~/.ssh` must be owned by UID 1000 (the image's `node` user) with mode `700` on the directory and `600` on the private key. Never bake a private key into the image.

## Environment variables

The Compose file explicitly sets the following:

| Variable | Container value / requirement | Purpose |
| --- | --- | --- |
| `PORT` | `30141` | Internal HTTP port. Keep the Compose container port in sync if you change it. |
| `PI_WEB_HOSTNAME` | `0.0.0.0` | Required for access through the container network; Pi Web's normal non-container default is loopback-only. |
| `PI_WEB_NO_OPEN` | `1` | Prevents attempts to open a browser in the container. |
| `PI_CODING_AGENT_DIR` | `/home/node/.pi/agent` | Explicitly points Pi and Pi Web at the persistent agent mount; normally this defaults to `$HOME/.pi/agent`. |
| `PI_WEB_PASSWORD` | Required by the Compose interpolation | Password for the browser login; Settings cannot change it then. Use a strong secret. |
| `PI_WEB_ALLOWED_HOSTS` | Optional, empty by default | Comma-separated, exact proxy/custom hostnames. Set this when a reverse proxy forwards a hostname not otherwise accepted by Pi Web. |
| `PI_WEB_FRAME_ANCESTORS` | Optional, empty by default | Comma-separated CSP sources of other origins allowed to embed Pi Web in an iframe, for example `https://portal.example`. Unset, only Pi Web's own origin may frame it. |
| `PI_WEB_SKIP_VERSION_CHECK` | `1` | Disables the Pi Web update check in this deployment. |

There are no model API keys required to start the web server. Configure provider credentials in the Models panel or persist an existing Pi agent directory. Provider API requests still require network access unless using a local provider.

Pass other supported variables through the service's `environment:` section. Compose uses `.env` for interpolation; adding a variable there alone does not pass it into the container. See [Docker's environment variable documentation](https://docs.docker.com/compose/how-tos/environment-variables/set-environment-variables/). For example, add this entry alongside the existing environment entries in `compose.yaml`:

```yaml
      PI_WEB_APP_NAME: ${PI_WEB_APP_NAME:-Pi Web}
```

Then set `PI_WEB_APP_NAME=Work Pi` in `.env` and run `docker compose up -d` to recreate the service with the updated environment. `docker compose restart` retains the container's existing environment. Apply the same explicit mapping for the optional variables below:

- `PI_WEB_APP_NAME`: PWA manifest name.
- `PI_WEB_IDLE_TIMEOUT_MS`, `PI_WEB_SHUTDOWN_DEADLINE_MS`, `PI_WEB_MCP_IDLE_MS`: session/MCP lifecycle timings.
- `PI_CODEMODE_MAX_WORKERS`: Pi code-mode worker limit.
- `HTTP_PROXY`, `HTTPS_PROXY`, `NO_PROXY`: outbound proxy configuration.
- `PI_OFFLINE`: disable online model-catalog, plugin and Pi Web update checks.
- `PI_WEB_DISABLE_MCP`: disable MCP integration.
- `PI_WEB_PUSH_SUBJECT`: optional Web Push VAPID subject.
- `GITHUB_TOKEN` or `GH_TOKEN`: optional GitHub API token used by skill update checks; `SKILLS_API_URL` overrides the skills service base URL.
- `PI_WEB_PERF`, `PI_WEB_SSE_BACKLOG_LIMIT_BYTES`: performance diagnostics / SSE backpressure tuning.
- `PI_WEB_WORKTREE_BASE_SUFFIX`: suffix of the folder Pi Web creates worktrees in; see [worktrees.md](worktrees.md).

Refer to the Configuration section of the main README for option defaults and validation details. Never bake passwords or provider tokens into the image.

## Security notes

Pi Web can invoke tools, run shell commands, edit project files, and access the agent credentials in its mounted agent directory. Treat the service as a trusted local application, not a public website. Compose binds the published port to `127.0.0.1`; for remote access, use a trusted HTTPS reverse proxy or VPN, keep password authentication enabled, and configure `PI_WEB_ALLOWED_HOSTS` for the forwarded hostname. Do not expose plain HTTP to the public internet.

The mounted workspace is writable by the agent. Only mount directories you intend Pi Web to access. Keep the writable agent directory and provider credentials private.

## Released images

Pushing a `v*` release tag makes the Release workflow (`.github/workflows/publish.yml`) publish `linux/amd64` and `linux/arm64` images to GHCR, next to the npm package: `ghcr.io/agegr/pi-web:<version>`, `:<major>.<minor>` and `:latest`. It uses the built-in `GITHUB_TOKEN`, so no registry secret is needed.

To run a released image instead of building one, replace the `build:` section in `compose.yaml` with:

```yaml
    image: ghcr.io/agegr/pi-web:latest
```
