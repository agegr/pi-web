import { existsSync } from "fs";
import { stat } from "fs/promises";
import { resolve } from "path";
import { getAgentDir, type SettingsManager } from "@earendil-works/pi-coding-agent";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import {
  loadModelsWithCache,
  withModelRuntimeError,
  withSafeModelLoadFailure,
  type ModelsData,
} from "@/lib/models-cache";
import { orderSelectorModels, resolveVisibleModels, selectInitialModelScope } from "@/lib/model-scope";
import { getAllowedFileRoots, isExistingFilePathAllowed } from "@/lib/file-access";
import { createSettingsManagerForCwd, getModelRuntimeForCwd } from "@/lib/model-runtime";
import { providerDisplayNames, withDeferredProviderModels } from "@/lib/deferred-provider-models";
import { inferRemovedWorktree } from "@/lib/worktree";
import { cwdMissingBody } from "@/lib/missing-cwd";
import { startServerPerf } from "@/lib/perf";

export const dynamic = "force-dynamic";

async function loadModels(cwd: string, scopeAll = false, onPhase?: (name: string) => void): Promise<ModelsData> {
  const nameMap = new Map<string, string>();
  let modelList: { id: string; name: string; provider: string; providerName: string }[] = [];
  let defaultModel: { provider: string; modelId: string } | null = null;
  const thinkingLevels: Record<string, string[]> = {};
  const thinkingLevelMaps: Record<string, Record<string, string | null>> = {};

  const agentDir = getAgentDir();
  // Gate untrusted project extensions and settings before picking or building
  // a ModelRuntime (`createSettingsManagerForCwd`, `getModelRuntimeForCwd`).
  const settings: SettingsManager = createSettingsManagerForCwd(cwd, agentDir);
  onPhase?.("settings");
  const modelRuntime = await getModelRuntimeForCwd(cwd, settings, agentDir);
  onPhase?.("runtime");
  const modelError = modelRuntime.getError();
  const providerNames = providerDisplayNames(modelRuntime);
  // `enabledModels` supports globs and fuzzy patterns, so resolve it the same
  // way the CLI does instead of comparing pattern strings literally (#307).
  const scope = await resolveVisibleModels(
    withDeferredProviderModels(modelRuntime),
    scopeAll ? undefined : settings.getEnabledModels(),
  );
  onPhase?.("scope");
  const { visible, thinkingLevelPins, warnings } = scope;
  modelList = orderSelectorModels(scope).map((m) => ({
    id: m.id,
    name: m.name,
    provider: m.provider,
    // The selector groups by provider id, but labels the group with its display
    // name; models.json providers get theirs from `name` too.
    providerName: providerNames.get(m.provider) ?? m.provider,
    input: m.input,
  }));
  for (const m of visible) {
    const key = `${m.provider}:${m.id}`;
    nameMap.set(key, m.name);
    thinkingLevels[key] = getSupportedThinkingLevels(m);
    if (m.thinkingLevelMap) thinkingLevelMaps[key] = m.thinkingLevelMap;
  }

  const defaultProvider = settings.getDefaultProvider();
  const defaultModelId = settings.getDefaultModel();
  const initial = selectInitialModelScope(scope, {
    ...(defaultProvider && defaultModelId
      ? { defaultModel: { provider: defaultProvider, modelId: defaultModelId } }
      : {}),
  });
  if (initial.model) {
    defaultModel = { provider: initial.model.provider, modelId: initial.model.id };
  }
  const defaultThinkingLevel = initial.thinkingLevel
    ?? (initial.model
      ? settings.getModelThinkingLevel(initial.model.provider, initial.model.id)
      : undefined)
    ?? settings.getDefaultThinkingLevel()
    ?? null;

  return withModelRuntimeError(
    {
      models: Object.fromEntries(nameMap),
      modelList,
      defaultModel,
      defaultThinkingLevel,
      savedDefaultThinkingLevel: settings.getDefaultThinkingLevel() ?? null,
      thinkingLevels,
      thinkingLevelMaps,
      thinkingLevelPins,
      ...(warnings.length > 0 ? { modelScopeWarnings: warnings } : {}),
      isScoped: scopeAll ? false : scope.scopedModels.length > 0,
    },
    modelError,
  );
}

const EMPTY_MODELS: ModelsData = {
  models: {},
  modelList: [],
  defaultModel: null,
  defaultThinkingLevel: null,
  savedDefaultThinkingLevel: null,
  thinkingLevels: {},
  thinkingLevelMaps: {},
  thinkingLevelPins: {},
  isScoped: false,
};

export async function GET(req: Request) {
  const perf = startServerPerf("GET /api/models");
  const onPhase = perf ? (name: string) => perf.span(name) : undefined;
  const url = new URL(req.url);
  const requestedCwd = resolve(url.searchParams.get("cwd") || process.cwd());
  const scopeAll = url.searchParams.get("scope") === "all";
  // A subagent run isolated in a worktree has that worktree removed when the run
  // finishes, yet its session file still records the worktree as its cwd. Fall back
  // to the main repo it branched from, so opening a finished subagent resolves the
  // same models a non-isolated one would. The roots check below runs on the folder
  // actually answered from, so the fallback reaches no project that was not allowed
  // by name already. The list still says the asked folder is gone (`missingCwd`):
  // a prompt there is refused all the same, so the composer warns before it (#1891).
  const cwd = existsSync(requestedCwd)
    ? requestedCwd
    : inferRemovedWorktree(requestedCwd)?.projectRoot ?? requestedCwd;
  const missingCwd = cwd === requestedCwd ? undefined : requestedCwd;

  let cwdStat;
  try {
    cwdStat = await stat(cwd);
  } catch {
    // Typed: a moved project's session is not a model problem (#1422).
    return Response.json(cwdMissingBody(cwd), { status: 400 });
  }
  if (!cwdStat.isDirectory()) {
    return Response.json({ error: `Not a directory: ${cwd}` }, { status: 400 });
  }
  const allowedRoots = await getAllowedFileRoots();
  if (!isExistingFilePathAllowed(cwd, allowedRoots)) {
    return Response.json({ error: "Access denied" }, { status: 403 });
  }

  try {
    const cacheKey = scopeAll ? `${cwd}#all` : cwd;
    const data = await loadModelsWithCache(cacheKey, () => loadModels(cwd, scopeAll, onPhase));
    onPhase?.("rest");
    const response = Response.json(missingCwd ? { ...data, missingCwd } : data);
    return perf?.attach(response) ?? response;
  } catch {
    const data = withSafeModelLoadFailure(EMPTY_MODELS);
    return Response.json(missingCwd ? { ...data, missingCwd } : data);
  }
}
