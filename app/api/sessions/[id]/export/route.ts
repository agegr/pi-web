import { randomUUID } from "crypto";
import { execFile } from "child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "fs";
import { tmpdir } from "os";
import { basename, dirname, join } from "path";
import { promisify } from "util";
import { fileURLToPath, pathToFileURL } from "url";
import { NextResponse } from "next/server";
import { resolveSessionPath } from "@/lib/session-reader";
import { contentDisposition } from "@/lib/content-disposition";

const execFileAsync = promisify(execFile);

export const runtime = "nodejs";

type PiCodingAgentModule = {
  getPackageDir: () => string;
};

type ExportHtmlModule = {
  exportFromFile: (inputPath: string, outputPath: string) => Promise<string>;
};

// The exporter is synchronous: about 20 ms per MB, which no other request may wait out for a long session.
const IN_PROCESS_MAX_BYTES = 4 * 1024 * 1024;
const EXPORT_SCRIPT = "const [url, input, output] = process.argv.slice(1); await (await import(url)).exportFromFile(input, output);";

async function getPiPackageDir(): Promise<string | null> {
  try {
    const { getPackageDir } = (await import("@earendil-works/pi-coding-agent")) as PiCodingAgentModule;
    return getPackageDir();
  } catch {
    return null;
  }
}

async function getPiCliPath(): Promise<string | null> {
  const candidates = new Set<string>();
  const packageDir = await getPiPackageDir();

  if (packageDir) {
    candidates.add(join(packageDir, "dist", "cli.js"));
  }

  try {
    const resolver = (import.meta as ImportMeta & {
      resolve?: (specifier: string) => string | Promise<string>;
    }).resolve;
    if (typeof resolver === "function") {
      const indexUrl = await resolver("@earendil-works/pi-coding-agent");
      candidates.add(join(dirname(fileURLToPath(indexUrl)), "cli.js"));
    }
  } catch {
    // Next.js production bundles can strip import.meta.resolve.
  }

  candidates.add(
    join(
      process.cwd(),
      "node_modules",
      "@earendil-works",
      "pi-coding-agent",
      "dist",
      "cli.js"
    )
  );

  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

async function runNode(args: string[]): Promise<void> {
  await execFileAsync(process.execPath, args, {
    cwd: process.cwd(),
    timeout: 30_000,
    env: {
      ...process.env,
      PI_OFFLINE: "1",
      PI_SKIP_VERSION_CHECK: "1",
    },
    maxBuffer: 1024 * 1024,
  });
}

/** What `pi --export` runs, without starting the CLI, whose modules take seconds to load. */
async function exportSession(filePath: string, outputPath: string): Promise<void> {
  const packageDir = await getPiPackageDir();
  const exporterPath = packageDir && join(packageDir, "dist", "core", "export-html", "index.js");
  if (!exporterPath || !existsSync(exporterPath)) {
    const cliPath = await getPiCliPath();
    if (!cliPath) throw new Error("pi CLI not found");
    await runNode([cliPath, "--export", filePath, outputPath]);
    return;
  }

  const exporterUrl = pathToFileURL(exporterPath).href;
  if (statSync(filePath).size > IN_PROCESS_MAX_BYTES) {
    await runNode(["--input-type=module", "-e", EXPORT_SCRIPT, exporterUrl, filePath, outputPath]);
    return;
  }
  // The specifier is a runtime file URL, so webpack cannot analyze it and warns
  // "Critical dependency: the request of a dependency is an expression" (a
  // static context module that could never match). The target always exists on
  // disk at run time, so keep this import native for Node instead of bundling.
  const { exportFromFile } = (await import(/* webpackIgnore: true */ exporterUrl)) as ExportHtmlModule;
  await exportFromFile(filePath, outputPath);
}

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const inline = new URL(req.url).searchParams.get("inline") === "1";

  try {
    const filePath = await resolveSessionPath(id);
    if (!filePath) {
      return NextResponse.json({ error: "Session not found" }, { status: 404 });
    }

    // Per-request private directory. A fixed /tmp/pi-web-export is created by
    // whichever OS user runs the first WebUI process; other users on the same
    // host then cannot write into it and history export fails.
    const tempDir = mkdtempSync(join(tmpdir(), "pi-web-export-"));
    const sessionBase = basename(filePath, ".jsonl");
    const fileName = `pi-session-${sessionBase}.html`;
    const outputPath = join(tempDir, `${randomUUID()}.html`);

    try {
      await exportSession(filePath, outputPath);

      const html = readFileSync(outputPath, "utf8");
      return new Response(html, {
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Content-Disposition": contentDisposition(inline ? "inline" : "attachment", fileName, "session.html"),
          "Cache-Control": "no-cache",
          "Content-Security-Policy": "frame-ancestors 'none'",
          "X-Content-Type-Options": "nosniff",
          "X-Frame-Options": "DENY",
        },
      });
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}
