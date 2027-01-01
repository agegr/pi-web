import { randomUUID } from "crypto";
import { once } from "events";
import { mkdtempSync, rmSync, statSync } from "fs";
import { readFile } from "fs/promises";
import { tmpdir } from "os";
import { basename, join } from "path";
import { pathToFileURL } from "url";
import { Worker } from "worker_threads";
import { NextResponse } from "next/server";
import { getPackageDir } from "@earendil-works/pi-coding-agent";
import { resolveSessionPath } from "@/lib/session-reader";
import { contentDisposition } from "@/lib/content-disposition";

export const runtime = "nodejs";

type ExportHtmlModule = {
  exportFromFile: (inputPath: string, outputPath: string) => Promise<string>;
};

/** Loading the exporter into a worker takes longer than exporting a session smaller than this. */
const WORKER_MIN_BYTES = 1024 * 1024;
const EXPORT_WORKER = `
const { exporterUrl, filePath, outputPath } = require("node:worker_threads").workerData;
import(exporterUrl).then(({ exportFromFile }) => exportFromFile(filePath, outputPath));
`;

// What `pi --export` runs. Starting the CLI for it loads all of pi first, which
// takes seconds on some machines. The export itself never pauses, for seconds on
// a long session, so such a one gets a thread of its own: on the server's, every
// other request and running reply would wait for it.
async function exportSession(filePath: string, outputPath: string): Promise<void> {
  const exporterUrl = pathToFileURL(join(getPackageDir(), "dist", "core", "export-html", "index.js")).href;
  if (statSync(filePath).size < WORKER_MIN_BYTES) {
    // A runtime file URL: keep the import native for Node instead of bundling.
    const { exportFromFile } = (await import(/* webpackIgnore: true */ /* turbopackIgnore: true */ exporterUrl)) as ExportHtmlModule;
    await exportFromFile(filePath, outputPath);
    return;
  }
  const worker = new Worker(EXPORT_WORKER, { eval: true, workerData: { exporterUrl, filePath, outputPath } });
  // Rejects with what the exporter throws.
  await once(worker, "exit");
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

      const html = await readFile(outputPath);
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
