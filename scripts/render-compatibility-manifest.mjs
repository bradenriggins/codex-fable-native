import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const productionAssetPaths = [
  "release.env",
  "config/fable-model-catalog.json",
  "config/fable.toml",
  "launchd/com.local.codex.fable-native-provider.plist.in",
  "launchd/com.local.codex.fable-native-runtime-env.plist.in",
  "launchd/com.local.codex.fable-native-supervisor.plist.in",
  "provider/artifact-state.mjs",
  "provider/auth-policy.mjs",
  "provider/collaboration-state.mjs",
  "provider/fable-responses-provider.mjs",
  "provider/http-boundary.mjs",
  "provider/interactive-pty.exp",
  "provider/prompt-protocol.mjs",
  "provider/provider-errors.mjs",
  "provider/request-capacity.mjs",
  "provider/response-replay.mjs",
  "provider/responses-wire.mjs",
  "provider/thread-lane-state.mjs",
  "provider/transcript-reader.mjs",
  "scripts/activate-runtime-env.sh",
  "scripts/check-auth.mjs",
  "scripts/check-config.mjs",
  "scripts/check-health.mjs",
  "scripts/check-process.mjs",
  "scripts/check-supervisor-status.mjs",
  "scripts/check-vendor-signature.mjs",
  "scripts/compatibility-manifest.mjs",
  "scripts/configure.mjs",
  "scripts/doctor.sh",
  "scripts/install.sh",
  "scripts/render-install.mjs",
  "scripts/release-fingerprint.mjs",
  "scripts/resolve-config-target.mjs",
  "scripts/runtime-guard.sh",
  "scripts/stage-release.mjs",
  "scripts/supervisor.sh",
  "scripts/toml-structure.mjs",
  "scripts/update.sh",
  "scripts/verify.sh",
  "scripts/verify-live-install.mjs",
  "scripts/write-supervisor-status.mjs",
];

function sha256(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function parseReleaseEnv(file) {
  const values = {};
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    if (!line || line.startsWith("#")) continue;
    const match = line.match(/^([A-Z0-9_]+)='([^']*)'$/);
    if (!match) throw new Error(`unsupported release.env line: ${line}`);
    values[match[1]] = match[2];
  }
  return values;
}

export function renderManifest({ root, output, artifact, patch, serial, issuedAt, expiresAt, chatgptVersion, chatgptBuild, bundledSha256 }) {
  const release = parseReleaseEnv(path.join(root, "release.env"));
  if (chatgptVersion !== release.CHATGPT_VERSION || String(chatgptBuild) !== release.CHATGPT_BUILD || bundledSha256 !== release.BUNDLED_CODEX_SHA256) {
    throw new Error("rendered manifest tuple does not match release.env");
  }
  const relativeArtifact = path.relative(root, artifact).split(path.sep).join("/");
  const relativePatch = path.relative(root, patch).split(path.sep).join("/");
  const allPaths = [...new Set([...productionAssetPaths, relativeArtifact, relativePatch])].sort();
  const assets = allPaths.map((relative) => {
    const absolute = path.join(root, ...relative.split("/"));
    const stat = fs.statSync(absolute);
    return { path: relative, sha256: sha256(absolute), mode: (stat.mode & 0o111) === 0 ? "0444" : "0555" };
  });
  const manifest = {
    schema_version: 1,
    release_serial: Number(serial),
    package_version: release.PACKAGE_VERSION,
    status: "active",
    issued_at: issuedAt,
    expires_at: expiresAt,
    chatgpt: { version: chatgptVersion, build: String(chatgptBuild), identifier: "com.openai.codex", team_id: "2DC432GLL2" },
    bundled_codex: { version: `codex-cli ${release.CODEX_VERSION}`, sha256: bundledSha256, path: "Contents/Resources/codex" },
    claude: { version: release.CLAUDE_VERSION, identifier: "com.anthropic.claude-code", team_id: "Q6L2SF6YDW" },
    upstream: { tag: release.CODEX_TAG, commit: release.CODEX_COMMIT },
    fable_protocol_version: release.FABLE_PROTOCOL_VERSION,
    artifacts: {
      runtime: { path: relativeArtifact, sha256: sha256(artifact) },
      patch: { path: relativePatch, sha256: sha256(patch) },
    },
    assets,
  };
  fs.mkdirSync(path.dirname(output), { recursive: true });
  const temporary = `${output}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o644 });
  fs.renameSync(temporary, output);
  return manifest;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [output, artifact, patch, serial, issuedAt, expiresAt, chatgptVersion, chatgptBuild, bundledSha256] = process.argv.slice(2);
  if (![output, artifact, patch, serial, issuedAt, expiresAt, chatgptVersion, chatgptBuild, bundledSha256].every(Boolean)) {
    throw new Error("usage: render-compatibility-manifest.mjs OUTPUT ARTIFACT PATCH SERIAL ISSUED_AT EXPIRES_AT CHATGPT_VERSION CHATGPT_BUILD BUNDLED_SHA256");
  }
  renderManifest({
    root: path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."),
    output: path.resolve(output),
    artifact: path.resolve(artifact),
    patch: path.resolve(patch),
    serial,
    issuedAt,
    expiresAt,
    chatgptVersion,
    chatgptBuild,
    bundledSha256,
  });
}
