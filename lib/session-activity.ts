import type { AgentSessionWrapper } from "./agent-session-wrapper";

export type ActivityKind =
  | "openai" | "claude" | "gemini" | "deepseek" | "grok" | "kimi" | "qwen" | "mistral" | "zai" | "doubao"
  | "ai" | "thinking" | "terminal" | "shell" | "bash" | "python" | "git" | "node" | "npm" | "yarn" | "pnpm" | "bun"
  | "read" | "edit" | "search" | "web" | "agent" | "tool";

export type SessionActivity = { kind: ActivityKind; count?: number };

export function classifyTool(toolName: string, args: unknown): ActivityKind {
  switch (toolName) {
    case "powershell": case "bash": case "shell": case "exec": case "exec_command": {
      const fallback = toolName === "bash" ? "bash" : toolName === "powershell" ? "terminal" : "shell";
      if (!args || typeof args !== "object") return fallback;
      const command = ("command" in args ? args.command : undefined) ?? ("cmd" in args ? args.cmd : undefined);
      return typeof command === "string" ? commandKind(command.slice(0, 8192)) ?? fallback : fallback;
    }
    case "python": return "python";
    case "read": return "read";
    case "edit": case "write": case "apply_patch": return "edit";
    case "ffgrep": case "fffind": case "grep": case "find": case "ls": return "search";
    case "fetch_content": case "get_search_content": case "source_check": case "web_search": return "web";
    case "Agent": case "subagent": case "get_subagent_result": return "agent";
    default: return "tool";
  }
}

// Match executable positions only. Python takes precedence over Git, then the first JS command.
function commandKind(command: string): ActivityKind | undefined {
  const executable = /(?:^|[;|&(`\n]|\b(?:sudo|uv run|poetry run)\s+)\s*["']?(?:[^\s;|&"']*[\\/])?(pythonw?(?:\d+(?:\.\d+)*)?|py|pytest|pip\d*|node|npm|npx|pnpm|yarn|bun|git)(?:\.exe|\.cmd)?["']?(?=\s|$|[;|&)])/ig;
  let kind: ActivityKind | undefined;
  for (const match of command.matchAll(executable)) {
    const program = match[1].toLowerCase();
    switch (program) {
      case "node": case "npm": case "pnpm": case "yarn": case "bun": kind ??= program; break;
      case "npx": kind ??= "npm"; break;
      case "git": kind = "git"; break;
      default: return "python";
    }
  }
  return kind;
}

export function modelKind(model?: { provider?: string; id?: string }): ActivityKind {
  for (const name of [model?.id, model?.provider]) {
    if (!name) continue;
    if (/claude|anthropic/i.test(name)) return "claude";
    if (/gemini/i.test(name)) return "gemini";
    if (/deepseek/i.test(name)) return "deepseek";
    if (/grok|^xai$/i.test(name)) return "grok";
    if (/qwen|qwq/i.test(name)) return "qwen";
    if (/kimi|moonshot/i.test(name)) return "kimi";
    if (/mistral|mixtral|codestral/i.test(name)) return "mistral";
    if (/glm|zhipu|^zai$/i.test(name)) return "zai";
    if (/doubao/i.test(name)) return "doubao";
    if (/gpt|codex|openai|(?:^|[/.:_-])o[134](?:$|[-.:])/i.test(name)) return "openai";
  }
  return "ai";
}

type RunningSession = Pick<AgentSessionWrapper, "getActiveTools" | "streamingMessage" | "isStreaming" | "startupModel">;

/** Only the latest tool's category and parallel count can leave the server. */
export function sessionActivity(session: RunningSession): SessionActivity | undefined {
  const tools = session.getActiveTools();
  const latest = tools.at(-1);
  if (latest) {
    const kind = classifyTool(latest.toolName, latest.args);
    return tools.length > 1 ? { kind, count: tools.length } : { kind };
  }
  const message = session.streamingMessage;
  if (message?.role === "assistant") {
    if (message.content.at(-1)?.type === "thinking") return { kind: "thinking" };
    return { kind: modelKind({ id: message.model, provider: message.provider }) };
  }
  if (session.isStreaming) return { kind: modelKind(session.startupModel().model) };
}
