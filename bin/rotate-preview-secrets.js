"use strict";

// Next skips proxy for on-demand revalidation. A published previewModeId
// would therefore defeat Pi Web's password and request-origin checks.
// Since Next 16.4, NextServer.getPreviewProps() loads the server copy.
// Replace both copies with the same secrets before spawning Next on every
// launch, including installs that skipped npm lifecycle scripts.

// eslint-disable-next-line @typescript-eslint/no-require-imports
const crypto = require("crypto");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const fs = require("fs");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const path = require("path");

const PRERENDER_MANIFEST = "prerender-manifest.json";
const PREVIEW_PROPS = path.join("server", "preview-props.json");

function freshPreviewSecrets() {
  return {
    // Lengths mirror what Next generates at build time.
    previewModeId: crypto.randomBytes(16).toString("hex"),
    previewModeSigningKey: crypto.randomBytes(32).toString("hex"),
    previewModeEncryptionKey: crypto.randomBytes(32).toString("hex"),
  };
}

function hasPreviewSecrets(value) {
  return ["previewModeId", "previewModeSigningKey", "previewModeEncryptionKey"]
    .every((key) => typeof value?.[key] === "string" && value[key].length > 0);
}

// Next must never see a partially written file. Keep the new secrets private
// even when the original build files were world-readable.
function replaceJson(file, value) {
  const temp = `${file}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temp, JSON.stringify(value), { flag: "wx", mode: 0o600 });
    fs.renameSync(temp, file);
  } catch (error) {
    if (error.code !== "EEXIST") {
      try {
        fs.rmSync(temp, { force: true });
      } catch {
        // Best effort after a failed write.
      }
    }
    throw error;
  }
}

function rotatePreviewSecrets(nextDir) {
  let file;
  let manifest;
  let props;
  try {
    file = PRERENDER_MANIFEST;
    manifest = JSON.parse(fs.readFileSync(path.join(nextDir, file), "utf8"));
    if (!hasPreviewSecrets(manifest?.preview)) return { ok: false, reason: "unexpected-shape", file };
    file = PREVIEW_PROPS;
    props = JSON.parse(fs.readFileSync(path.join(nextDir, file), "utf8"));
    if (!hasPreviewSecrets(props)) return { ok: false, reason: "unexpected-shape", file };
  } catch (error) {
    return { ok: false, reason: error.code === "ENOENT" ? "missing" : "unreadable", file };
  }

  const secrets = freshPreviewSecrets();
  try {
    // Replace the runtime copy first. A failure on either file stops this
    // launch. The next attempt replaces both copies again.
    file = PREVIEW_PROPS;
    replaceJson(path.join(nextDir, file), { ...props, ...secrets });
    file = PRERENDER_MANIFEST;
    manifest.preview = { ...manifest.preview, ...secrets };
    replaceJson(path.join(nextDir, file), manifest);
  } catch {
    return { ok: false, reason: "unwritable", file };
  }
  return { ok: true };
}

function preparePreviewSecrets(nextDir) {
  const { ok, reason, file } = rotatePreviewSecrets(nextDir);
  if (ok) return true;

  const detail = {
    missing: "is missing",
    unreadable: "could not be read",
    "unexpected-shape": "has an unexpected format",
    unwritable: "could not be replaced",
  }[reason];
  console.error(
    `Cannot start pi-web safely. ${path.join(".next", file)} ${detail}. ` +
    "Run from a complete installation in a writable directory.",
  );
  process.exitCode = 1;
  return false;
}

// npm start and start:lan run this directly before invoking Next. An npm
// prestart hook would be skipped with --ignore-scripts.
if (require.main === module) preparePreviewSecrets(path.join(__dirname, "..", ".next"));

module.exports = {
  PRERENDER_MANIFEST,
  rotatePreviewSecrets,
  preparePreviewSecrets,
};
