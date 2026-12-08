import { NextResponse } from "next/server";
import { existsSync, readFileSync, writeFileSync } from "fs";
import type { SkillInfo, SkillToggleResult } from "@/lib/api-types";
import { loadSkillsWithInstallInfo } from "@/lib/skills-service";
import { setDisableModelInvocation } from "@/lib/skill-frontmatter";
import { cwdAccessRefusal } from "@/lib/file-access";
import { errorCode, errorMessage } from "@/lib/errors";

export const dynamic = "force-dynamic";

// GET /api/skills?cwd=<path>
// Uses DefaultResourceLoader (same logic as AgentSession startup) so settings.json
// skill paths, package skills, and .agents/skills directories are all included.
export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const cwd = searchParams.get("cwd") ?? "";

  try {
    const refused = await cwdAccessRefusal(cwd);
    if (refused) return refused;
    return NextResponse.json(await loadSkillsWithInstallInfo(cwd));
  } catch (e) {
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}

type ToggleRefusal = Omit<SkillToggleResult, "filePath"> & { status: number; error: string };

const READ_ONLY_CODES = new Set(["EACCES", "EPERM", "EROFS"]);

/** Edits one loaded skill's file, or returns the status and message that refused it. */
function toggleSkillFile(
  filePath: string,
  disableModelInvocation: boolean,
  skills: SkillInfo[],
): ToggleRefusal | null {
  // The resource loader is the allow-list, as for /api/skills/content: only a
  // file it loads as a skill for this cwd, whatever folder a link puts it in,
  // a link to the skill's folder or to its file alike: the write lands on the
  // file pi read the skill from. Such a file always opens with a frontmatter
  // block carrying a description, and the edit rewrites one key of that block.
  if (!skills.some((item) => item.filePath === filePath) || !existsSync(filePath)) {
    return { status: 404, error: "Skill not found" };
  }
  const content = readFileSync(filePath, "utf8");
  const updated = setDisableModelInvocation(content, disableModelInvocation);
  // A skill already in the requested state keeps its file and mtime.
  if (updated === content) return null;
  try {
    writeFileSync(filePath, updated, "utf8");
  } catch (e) {
    const code = errorCode(e);
    if (code && READ_ONLY_CODES.has(code)) return { status: 409, error: "Skill file is read-only", code: "read_only" };
    throw e;
  }
  return null;
}

// PATCH /api/skills — toggle disable-model-invocation on SKILL.md files.
// Body: { cwd, filePath, disableModelInvocation } for one skill, or
// { cwd, filePaths, disableModelInvocation } for the panel's "Enable all" /
// "Disable all". `cwd` is the folder the panel lists skills for. A batch edits
// each file on its own and reports every one, so a skill the route refuses
// does not stop the rest.
export async function PATCH(req: Request) {
  try {
    const body = await req.json() as {
      cwd?: unknown;
      filePath?: unknown;
      filePaths?: unknown;
      disableModelInvocation?: unknown;
    };
    const { cwd, filePath, filePaths, disableModelInvocation } = body;
    if (cwd !== undefined && typeof cwd !== "string") {
      return NextResponse.json({ error: "cwd must be a path" }, { status: 400 });
    }
    if (typeof disableModelInvocation !== "boolean") {
      return NextResponse.json({ error: "disableModelInvocation must be a boolean" }, { status: 400 });
    }

    if (filePaths !== undefined) {
      if (!Array.isArray(filePaths) || !filePaths.every((item) => typeof item === "string" && item)) {
        return NextResponse.json({ error: "filePaths must be a list of paths" }, { status: 400 });
      }
      const refusedCwd = await cwdAccessRefusal(cwd);
      if (refusedCwd) return refusedCwd;
      const { skills } = await loadSkillsWithInstallInfo(cwd!);
      const results: SkillToggleResult[] = [];
      for (const target of new Set(filePaths as string[])) {
        try {
          const refused = toggleSkillFile(target, disableModelInvocation, skills);
          if (!refused) results.push({ filePath: target });
          else if (refused.code) results.push({ filePath: target, error: refused.error, code: refused.code });
          else results.push({ filePath: target, error: refused.error });
        } catch (e) {
          results.push({ filePath: target, error: errorMessage(e) });
        }
      }
      return NextResponse.json({ results });
    }

    if (typeof filePath !== "string" || !filePath) return NextResponse.json({ error: "filePath required" }, { status: 400 });
    const refusedCwd = await cwdAccessRefusal(cwd);
    if (refusedCwd) return refusedCwd;
    const { skills } = await loadSkillsWithInstallInfo(cwd!);
    const refused = toggleSkillFile(filePath, disableModelInvocation, skills);
    if (refused) {
      const { status, ...answer } = refused;
      return NextResponse.json(answer, { status });
    }
    return NextResponse.json({ success: true });
  } catch (e) {
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}
