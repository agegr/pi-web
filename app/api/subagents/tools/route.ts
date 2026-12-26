import { NextResponse } from "next/server";
import { existsSync } from "fs";
import { getAgentDir, SettingsManager } from "@earendil-works/pi-coding-agent";
import { getAllowedFileRoots, isExistingFilePathAllowed } from "@/lib/file-access";
import { getExtensionToolsForCwd } from "@/lib/model-runtime";
import { getProjectTrustStatus } from "@/lib/project-trust";
import { errorMessage } from "@/lib/errors";

export const dynamic = "force-dynamic";

async function validateCwd(cwd: unknown): Promise<string> {
  if (typeof cwd !== "string" || !cwd || !existsSync(cwd)) throw new Error("Valid cwd required");
  if (!isExistingFilePathAllowed(cwd, await getAllowedFileRoots())) throw new Error("Access denied");
  return cwd;
}

// GET /api/subagents/tools?cwd=<path>
// Extension tools the Agents panel offers in a profile's tool picker.
export async function GET(req: Request) {
  try {
    const cwd = await validateCwd(new URL(req.url).searchParams.get("cwd"));
    const agentDir = getAgentDir();
    const settingsManager = SettingsManager.create(cwd, agentDir, {
      projectTrusted: getProjectTrustStatus(cwd, agentDir).trusted,
    });
    return NextResponse.json({ tools: await getExtensionToolsForCwd(cwd, settingsManager, agentDir) });
  } catch (error) {
    const message = errorMessage(error);
    return NextResponse.json({ error: message }, { status: message === "Access denied" ? 403 : 400 });
  }
}
