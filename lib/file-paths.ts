export function normalizeFilePathSlashes(filePath: string): string {
  if (/^[a-zA-Z]:[\\/]/.test(filePath) || filePath.startsWith("\\\\")) {
    return filePath.replace(/\\/g, "/");
  }
  return filePath;
}

export function encodeFilePathForApi(filePath: string): string {
  const normalized = normalizeFilePathSlashes(filePath);
  const segments = normalized.split("/").filter(Boolean);
  // A literal "//" prefix is normalized away by URL routing before it reaches
  // the catch-all handler, so a UNC root must live inside the first segment:
  // "//host" encodes as "%2F%2Fhost" and decodes back as a single segment.
  if (normalized.startsWith("//") && segments.length > 0) {
    segments[0] = `//${segments[0]}`;
  }
  return segments.map(encodeURIComponent).join("/");
}

export function getFileName(filePath: string): string {
  const normalized = normalizeFilePathSlashes(filePath).replace(/\/+$/, "");
  return normalized.split("/").pop() ?? normalized;
}

export function getFileDirectory(filePath: string): string {
  const normalized = normalizeFilePathSlashes(filePath).replace(/\/+$/, "");
  const lastSlash = normalized.lastIndexOf("/");
  if (lastSlash < 0) return "";
  if (lastSlash === 0) return "/";
  if (lastSlash === 2 && /^[a-zA-Z]:\//.test(normalized)) return normalized.slice(0, 3);
  return normalized.slice(0, lastSlash);
}

function isWindowsNormalizedPath(normalizedPath: string): boolean {
  return /^[a-zA-Z]:\//.test(normalizedPath) || /^\/\/[^/]+\/[^/]+/.test(normalizedPath);
}

export function getRelativeFilePath(filePath: string, cwd?: string): string {
  if (!cwd) return filePath;

  const normalizedFile = normalizeFilePathSlashes(filePath);
  const rawNormalizedCwd = normalizeFilePathSlashes(cwd);
  const windowsCwd = isWindowsNormalizedPath(rawNormalizedCwd);
  if (cwd.startsWith("\\\\") && !windowsCwd) return filePath;
  const prefix = `${rawNormalizedCwd.replace(/\/+$/, "")}/`;
  const matchesPrefix = windowsCwd && isWindowsNormalizedPath(normalizedFile)
    ? normalizedFile.length > prefix.length && normalizedFile.slice(0, prefix.length).toLowerCase() === prefix.toLowerCase()
    : normalizedFile.startsWith(prefix);
  if (matchesPrefix) {
    return normalizedFile.slice(prefix.length);
  }
  return filePath;
}

export function joinFilePath(parent: string, child: string): string {
  return `${normalizeFilePathSlashes(parent).replace(/\/+$/, "")}/${child}`;
}
