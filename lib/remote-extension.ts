import {
  createEditToolDefinition,
  createLsToolDefinition,
  createReadToolDefinition,
  createWriteToolDefinition,
  defineTool,
  type BashOperations,
  type EditOperations,
  type ExtensionAPI,
  type ExtensionContext,
  type InlineExtension,
  type LsOperations,
  type ReadOperations,
  type WriteOperations,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { getImageMime } from "./file-types";
import {
  connectRemote,
  disconnectRemote,
  getRemoteRuntime,
  getRemoteState,
  setRemoteCwd,
  shellQuote,
  RemoteError,
  type RemoteRuntime,
} from "./remote-connection";

function sessionIdOf(ctx: ExtensionContext): string | null {
  try {
    return ctx.sessionManager.getSessionId() ?? null;
  } catch {
    return null;
  }
}

export async function remoteForExtension(ctx: ExtensionContext): Promise<RemoteRuntime | null> {
  const sessionId = sessionIdOf(ctx);
  if (!sessionId) return null;
  const state = await getRemoteState(sessionId);
  if (!state) return null;
  if (!state.connected) throw new RemoteError("Remote is disconnected", 409);
  const runtime = await getRemoteRuntime(sessionId);
  if (!runtime) throw new RemoteError("Remote is disconnected", 409);
  return runtime;
}

function remoteReadOps(runtime: RemoteRuntime): ReadOperations {
  return {
    readFile: (filePath) => runtime.client.readFile(filePath),
    access: async (filePath) => { await runtime.client.stat(filePath); },
    detectImageMimeType: async (filePath) => {
      const mime = getImageMime(filePath);
      return mime && ["image/jpeg", "image/png", "image/gif", "image/webp"].includes(mime) ? mime : null;
    },
  };
}

function remoteWriteOps(runtime: RemoteRuntime): WriteOperations {
  return {
    writeFile: (filePath, content) => runtime.client.writeFile(filePath, content),
    mkdir: async (dir) => {
      const result = await runtime.client.exec(`mkdir -p -- ${shellQuote(dir)}`);
      if (result.exitCode !== 0) throw new Error(result.output || `mkdir failed: ${dir}`);
    },
  };
}

function remoteEditOps(runtime: RemoteRuntime): EditOperations {
  const read = remoteReadOps(runtime);
  const write = remoteWriteOps(runtime);
  return {
    readFile: read.readFile,
    access: read.access,
    writeFile: write.writeFile,
  };
}

function remoteLsOps(runtime: RemoteRuntime): LsOperations {
  return {
    exists: async (filePath) => {
      try {
        await runtime.client.stat(filePath);
        return true;
      } catch {
        return false;
      }
    },
    stat: async (filePath) => {
      const info = await runtime.client.stat(filePath);
      return { isDirectory: () => info.isDirectory };
    },
    readdir: async (dirPath) => (await runtime.client.readdir(dirPath)).map((entry) => entry.name),
  };
}

export function remoteBashOps(runtime: RemoteRuntime): BashOperations {
  return {
    exec: async (command, cwd, { onData, signal, timeout }) => {
      if (signal?.aborted) throw new Error("aborted");
      const timeoutMs = timeout ? Math.max(1, Math.round(timeout * 1000)) : undefined;
      const result = await runtime.client.exec(command, { cwd, signal, timeoutMs, onData, captureOutput: false });
      if (signal?.aborted) throw new Error("aborted");
      return { exitCode: result.exitCode };
    },
  };
}

export function createRemoteExtension(): InlineExtension {
  return {
    name: "pi-web-remote",
    factory: (pi: ExtensionAPI) => {
      pi.registerTool({
        ...createReadToolDefinition(process.cwd()),
        execute: async (id, params, signal, update, ctx) => {
          const runtime = await remoteForExtension(ctx);
          const tool = runtime
            ? createReadToolDefinition(runtime.state.cwd ?? "/", { operations: remoteReadOps(runtime) })
            : createReadToolDefinition(ctx.cwd ?? process.cwd());
          return tool.execute(id, params, signal, update, ctx);
        },
      });
      pi.registerTool({
        ...createWriteToolDefinition(process.cwd()),
        execute: async (id, params, signal, update, ctx) => {
          const runtime = await remoteForExtension(ctx);
          const tool = runtime
            ? createWriteToolDefinition(runtime.state.cwd ?? "/", { operations: remoteWriteOps(runtime) })
            : createWriteToolDefinition(ctx.cwd ?? process.cwd());
          return tool.execute(id, params, signal, update, ctx);
        },
      });
      pi.registerTool({
        ...createEditToolDefinition(process.cwd()),
        execute: async (id, params, signal, update, ctx) => {
          const runtime = await remoteForExtension(ctx);
          const tool = runtime
            ? createEditToolDefinition(runtime.state.cwd ?? "/", { operations: remoteEditOps(runtime) })
            : createEditToolDefinition(ctx.cwd ?? process.cwd());
          return tool.execute(id, params, signal, update, ctx);
        },
      });
      pi.registerTool({
        ...createLsToolDefinition(process.cwd()),
        execute: async (id, params, signal, update, ctx) => {
          const runtime = await remoteForExtension(ctx);
          const tool = runtime
            ? createLsToolDefinition(runtime.state.cwd ?? "/", { operations: remoteLsOps(runtime) })
            : createLsToolDefinition(ctx.cwd ?? process.cwd());
          return tool.execute(id, params, signal, update, ctx);
        },
      });
      pi.registerTool(defineTool({
        name: "remote",
        label: "Remote",
        description: "Inspect or control this session's built-in remote SSH connection. Actions: status; connect (command or username+host, optional cwd); reconnect (reuse the saved endpoint and cached credentials); disconnect; chdir (select the remote working directory). File and bash tools operate on the remote host while connected.",
        promptSnippet: "Control the remote SSH connection and working directory",
        promptGuidelines: [
          "Use the remote tool when the user asks to connect, reconnect, disconnect, inspect the remote connection, or choose the remote working directory.",
          "If a remote connection drops, use remote action reconnect instead of trying to reach the remote host with local paths.",
          "Use remote action chdir to select a remote directory before working in it; use absolute remote paths for read/write/edit so chat file links open the remote file.",
        ],
        parameters: Type.Object({
          action: Type.Union([
            Type.Literal("status"),
            Type.Literal("connect"),
            Type.Literal("reconnect"),
            Type.Literal("disconnect"),
            Type.Literal("chdir"),
          ], { description: "Connection action to perform." }),
          command: Type.Optional(Type.String({ description: "SSH command for connect, such as 'ssh user@host' or 'ssh -p 2222 user@host'." })),
          username: Type.Optional(Type.String({ description: "SSH username for connect." })),
          host: Type.Optional(Type.String({ description: "SSH host or IP for connect." })),
          cwd: Type.Optional(Type.String({ description: "Remote working directory for connect or chdir." })),
        }),
        execute: async (_id, params, _signal, _update, ctx) => {
          const sessionId = sessionIdOf(ctx);
          if (!sessionId) throw new Error("No active session");
          const text = (message: string, details: Record<string, unknown> = {}) => ({
            content: [{ type: "text" as const, text: message }],
            details,
          });
          const action = params.action;
          if (action === "status") {
            const state = await getRemoteState(sessionId);
            if (!state) return text("Remote: not configured");
            if (state.connected) {
              try {
                const runtime = await getRemoteRuntime(sessionId);
                if (runtime) return text(`Remote connected: ${runtime.state.label ?? runtime.state.command} cwd=${runtime.state.cwd}`, { ...runtime.state, connected: true });
              } catch (error) {
                return text(`Remote disconnected: ${error instanceof Error ? error.message : String(error)}`, { ...state, connected: false });
              }
            }
            return text(`Remote disconnected: ${state.command ?? "saved endpoint"}`, { ...state, connected: false });
          }
          if (action === "disconnect") {
            const state = await disconnectRemote(sessionId);
            return text("Remote disconnected", { connected: false, command: state?.command });
          }
          if (action === "chdir") {
            const cwd = params.cwd?.trim();
            if (!cwd) throw new Error("cwd is required for chdir");
            let state;
            try {
              state = await setRemoteCwd(sessionId, cwd);
            } catch (error) {
              if (!(error instanceof RemoteError && error.status === 409)) throw error;
              const saved = await getRemoteState(sessionId);
              if (!saved?.command) throw error;
              state = await connectRemote(sessionId, { command: saved.command, cwd });
            }
            return text(`Remote working directory: ${state.cwd}`, { ...state, connected: true, cwd: state.cwd });
          }
          // connect / reconnect
          const existing = await getRemoteState(sessionId);
          const username = params.username?.trim() ?? "";
          const host = params.host?.trim() ?? "";
          if ((username || host) && (!username || !host)) throw new Error("Both username and host are required");
          if (/\s/.test(username) || /\s/.test(host)) throw new Error("Invalid username or host");
          let command = params.command?.trim() ?? "";
          if (!command && username && host) {
            command = existing?.username === username && existing?.host === host && existing.command
              ? existing.command
              : `ssh ${username}@${host}`;
          }
          if (!command && action === "reconnect") command = existing?.command ?? "";
          if (!command && existing?.command) command = existing.command;
          if (!command) throw new Error("No remote endpoint configured. Provide command or username and host, or connect once from the Remote control.");
          const state = await connectRemote(sessionId, {
            command,
            cwd: params.cwd?.trim() || (action === "reconnect" ? existing?.cwd : undefined),
          });
          return text(`Remote connected: ${state.label ?? state.command} cwd=${state.cwd}`, { ...state, connected: true });
        },
      }));

      pi.registerCommand("remote", {
        description: "Manage this session's remote SSH connection: status | connect [ssh command] | reconnect | disconnect | chdir <path>",
        handler: async (args, ctx) => {
          const sessionId = sessionIdOf(ctx);
          const notify = (message: string) => {
            try { ctx.ui?.notify?.(message, "info"); } catch { /* no UI */ }
          };
          if (!sessionId) return notify("No active session");
          const [action, ...rest] = args.trim().split(/\s+/).filter(Boolean);
          try {
            if (!action || action === "status") {
              const state = await getRemoteState(sessionId);
              if (!state) return notify("Remote: not configured");
              if (!state.connected) return notify(`Remote: disconnected (${state.command ?? "no command"})`);
              const runtime = await getRemoteRuntime(sessionId);
              return notify(`Remote: connected ${state.label ?? `${state.username}@${state.host}:${state.port}`} cwd=${runtime?.state.cwd ?? state.cwd ?? "?"}`);
            }
            if (action === "connect" || action === "reconnect") {
              const command = rest.join(" ").trim();
              const current = await getRemoteState(sessionId);
              const state = await connectRemote(sessionId, {
                command: command || (action === "reconnect" ? current?.command : undefined),
                cwd: action === "reconnect" ? current?.cwd : "~",
              });
              return notify(`Remote connected: ${state.label ?? state.command} cwd=${state.cwd}`);
            }
            if (action === "disconnect") {
              await disconnectRemote(sessionId);
              return notify("Remote disconnected");
            }
            if (action === "chdir") {
              const dir = rest.join(" ").trim();
              if (!dir) return notify("Usage: /remote chdir <path>");
              let state;
              try {
                state = await setRemoteCwd(sessionId, dir);
              } catch (error) {
                if (!(error instanceof RemoteError && error.status === 409)) throw error;
                const current = await getRemoteState(sessionId);
                if (!current?.command) { notify("Remote not configured"); return; }
                state = await connectRemote(sessionId, { command: current.command, cwd: dir });
              }
              return notify(`Remote cwd: ${state.cwd}`);
            }
            notify(`Unknown /remote action: ${action}`);
          } catch (error) {
            notify(`Remote error: ${error instanceof Error ? error.message : String(error)}`);
          }
        },
      });

      pi.on("before_agent_start", async (event, ctx) => {
        const sessionId = sessionIdOf(ctx);
        if (!sessionId) return;
        const state = await getRemoteState(sessionId);
        if (!state) return;
        let remoteCwd: string | null = state.cwd ?? null;
        let prompt: string;
        if (!state.connected) {
          prompt = `A remote SSH workspace is configured for this session (${state.command ?? state.label ?? "saved endpoint"}) but is currently disconnected. Use the remote tool with action "reconnect" to restore it; then use action "chdir" to select a remote working directory. Do not use local paths while the remote is configured.`;
        } else {
          const runtime = await getRemoteRuntime(sessionId).catch(() => null);
          if (!runtime) {
            prompt = `A remote SSH workspace is configured for this session (${state.command ?? state.label ?? "saved endpoint"}) but is currently disconnected. Use the remote tool with action "reconnect" to restore it; then use action "chdir" to select a remote working directory. Do not use local paths while the remote is configured.`;
          } else {
            remoteCwd = runtime.state.cwd ?? null;
            prompt = `Remote SSH workspace active: connected to ${runtime.state.label ?? runtime.state.command}; working directory is ${remoteCwd}. File tools (read/write/edit/ls/bash) run on that remote host. Use the remote tool to inspect status, reconnect, disconnect, or select another remote working directory with action "chdir". Always pass absolute paths beginning with ${remoteCwd} to read/write/edit (and quote remote absolute paths in bash) so file links in the web UI point to the remote host. Never use local desktop paths.`;
          }
        }
        const options = event.systemPromptOptions;
        if (options?.sections) {
          options.sections.remote_workspace = prompt;
          if (remoteCwd) options.cwd = remoteCwd;
          return;
        }
        const rendered = event.systemPrompt;
        return {
          systemPrompt: rendered
            ? `${rendered}\n\n<remote_workspace>\n${prompt}\n</remote_workspace>`
            : prompt,
        };
      });
    },
  };
}
