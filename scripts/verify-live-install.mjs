import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { validateManifest } from "./compatibility-manifest.mjs";
import { renderRuntimeManifestText, renderTemplateText } from "./render-install.mjs";

const SHA256 = /^[a-f0-9]{64}$/;

export const liveProviderFiles = [
  "artifact-state.mjs",
  "auth-policy.mjs",
  "collaboration-state.mjs",
  "fable-responses-provider.mjs",
  "http-boundary.mjs",
  "interactive-pty.exp",
  "prompt-protocol.mjs",
  "provider-errors.mjs",
  "request-capacity.mjs",
  "response-replay.mjs",
  "responses-wire.mjs",
  "thread-lane-state.mjs",
  "transcript-reader.mjs",
].map((name) => ({
  name,
  sourceMode: name === "interactive-pty.exp" ? "0555" : "0444",
  liveMode: name === "interactive-pty.exp" ? 0o755 : 0o644,
}));

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function parseManifest(file) {
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    throw new Error(`manifest is not valid JSON: ${file}`);
  }
  return validateManifest(manifest);
}

function manifestAsset(manifest, relative, sourceMode) {
  const asset = manifest.assets.find((candidate) => candidate.path === relative);
  if (!asset) throw new Error(`signed release does not cover required live source: ${relative}`);
  if (sourceMode && asset.mode !== sourceMode) {
    throw new Error(`signed release mode for ${relative} is ${asset.mode}, expected ${sourceMode}`);
  }
  return asset;
}

function sourceContents(releaseRoot, manifest, relative, sourceMode) {
  const asset = manifestAsset(manifest, relative, sourceMode);
  const file = path.join(releaseRoot, ...relative.split("/"));
  const contents = fs.readFileSync(file);
  if (sha256(contents) !== asset.sha256) throw new Error(`signed release source checksum mismatch: ${relative}`);
  return contents;
}

function runtimeVersion(manifest) {
  const prefix = "codex-cli ";
  if (!manifest.bundled_codex.version.startsWith(prefix)) throw new Error("bundled Codex version is invalid");
  return manifest.bundled_codex.version.slice(prefix.length);
}

function livePaths({ manifest, home, codexHome }) {
  const providerRoot = path.join(codexHome, "fable-native-provider");
  return [
    { path: path.join(codexHome, `bin/codex-fable-runtime-${runtimeVersion(manifest)}`), mode: 0o755 },
    { path: path.join(codexHome, "bin/codex-fable-runtime"), mode: 0o755 },
    { path: path.join(codexHome, "agents/fable.toml"), mode: 0o644 },
    { path: path.join(codexHome, "agents/fable-model-catalog.json"), mode: 0o644 },
    ...liveProviderFiles.map(({ name, liveMode }) => ({
      path: path.join(providerRoot, "provider", name),
      mode: liveMode,
    })),
    { path: path.join(providerRoot, "bin/activate-runtime-env.sh"), mode: 0o755 },
    { path: path.join(providerRoot, "assets.sha256"), mode: 0o600 },
    { path: path.join(providerRoot, "install-binding.json"), mode: 0o600 },
    { path: path.join(providerRoot, "runtime-manifest.plist"), mode: 0o600 },
    {
      path: path.join(home, "Library/LaunchAgents/com.local.codex.fable-native-provider.plist"),
      mode: 0o644,
    },
    {
      path: path.join(home, "Library/LaunchAgents/com.local.codex.fable-native-runtime-env.plist"),
      mode: 0o644,
    },
  ];
}

function renderAssetManifest(manifest) {
  const mappings = [
    ["config/fable.toml", "0444", "0644", "agents/fable.toml"],
    ["config/fable-model-catalog.json", "0444", "0644", "agents/fable-model-catalog.json"],
    ...liveProviderFiles.map(({ name, sourceMode, liveMode }) => [
      `provider/${name}`,
      sourceMode,
      `0${liveMode.toString(8)}`,
      `fable-native-provider/provider/${name}`,
    ]),
    ["scripts/activate-runtime-env.sh", "0555", "0755", "fable-native-provider/bin/activate-runtime-env.sh"],
  ];
  return mappings
    .map(([source, sourceMode, liveMode, live]) => `${manifestAsset(manifest, source, sourceMode).sha256} ${liveMode} ${live}\n`)
    .join("");
}

function renderBinding(manifest, releaseRoot, manifestSha256) {
  if (!SHA256.test(manifestSha256)) throw new Error("release manifest checksum is invalid");
  return `${JSON.stringify({
    schema_version: 1,
    release_serial: manifest.release_serial,
    release_manifest_sha256: manifestSha256,
    release_root: fs.realpathSync(releaseRoot),
  }, null, 2)}\n`;
}

function loadContext(options, { readRelease = true } = {}) {
  for (const name of ["verifiedManifestPath", "releaseRoot", "home", "codexHome", "app", "nodeBinary", "claudeBinary"]) {
    if (!options[name] || !path.isAbsolute(options[name])) throw new Error(`${name} must be an absolute path`);
  }
  const verified = parseManifest(options.verifiedManifestPath);
  const releaseRoot = fs.realpathSync(options.releaseRoot);
  if (!readRelease) return { ...options, releaseRoot, manifest: verified };
  const rawManifestPath = path.join(releaseRoot, "release/compatibility-manifest.json");
  const rawBytes = fs.readFileSync(rawManifestPath);
  const raw = parseManifest(rawManifestPath);
  if (JSON.stringify(verified) !== JSON.stringify(raw)) {
    throw new Error("verified manifest does not match the current release manifest");
  }
  return { ...options, releaseRoot, manifest: raw, manifestSha256: sha256(rawBytes) };
}

export function buildLiveInstallExpectations(options) {
  const context = loadContext(options);
  const { manifest, releaseRoot, home, codexHome, app, nodeBinary, claudeBinary, manifestSha256 } = context;
  const providerRoot = path.join(codexHome, "fable-native-provider");
  const customRuntime = path.join(codexHome, `bin/codex-fable-runtime-${runtimeVersion(manifest)}`);
  const bundledRuntime = path.join(app, manifest.bundled_codex.path);
  const rolePath = path.join(codexHome, "agents/fable.toml");
  const assetManifestPath = path.join(providerRoot, "assets.sha256");
  const assetManifest = renderAssetManifest(manifest);
  const records = [
    {
      path: customRuntime,
      mode: 0o755,
      contents: sourceContents(releaseRoot, manifest, manifest.artifacts.runtime.path, "0555"),
    },
    {
      path: path.join(codexHome, "bin/codex-fable-runtime"),
      mode: 0o755,
      contents: sourceContents(releaseRoot, manifest, "scripts/runtime-guard.sh", "0555"),
    },
    {
      path: rolePath,
      mode: 0o644,
      contents: sourceContents(releaseRoot, manifest, "config/fable.toml", "0444"),
    },
    {
      path: path.join(codexHome, "agents/fable-model-catalog.json"),
      mode: 0o644,
      contents: sourceContents(releaseRoot, manifest, "config/fable-model-catalog.json", "0444"),
    },
    ...liveProviderFiles.map(({ name, sourceMode, liveMode }) => ({
      path: path.join(providerRoot, "provider", name),
      mode: liveMode,
      contents: sourceContents(releaseRoot, manifest, `provider/${name}`, sourceMode),
    })),
    {
      path: path.join(providerRoot, "bin/activate-runtime-env.sh"),
      mode: 0o755,
      contents: sourceContents(releaseRoot, manifest, "scripts/activate-runtime-env.sh", "0555"),
    },
    { path: assetManifestPath, mode: 0o600, contents: assetManifest },
    {
      path: path.join(providerRoot, "install-binding.json"),
      mode: 0o600,
      contents: renderBinding(manifest, releaseRoot, manifestSha256),
    },
    {
      path: path.join(providerRoot, "runtime-manifest.plist"),
      mode: 0o600,
      contents: renderRuntimeManifestText({
        customRuntime,
        bundledRuntime,
        expectedVersion: manifest.bundled_codex.version,
        customSha256: manifest.artifacts.runtime.sha256,
        bundledSha256: manifest.bundled_codex.sha256,
        assetManifest: assetManifestPath,
        assetManifestSha256: sha256(assetManifest),
        assetCount: String(2 + liveProviderFiles.length + 1),
        fableRolePath: rolePath,
      }),
    },
    {
      path: path.join(home, "Library/LaunchAgents/com.local.codex.fable-native-provider.plist"),
      mode: 0o644,
      contents: renderTemplateText(
        sourceContents(
          releaseRoot,
          manifest,
          "launchd/com.local.codex.fable-native-provider.plist.in",
          "0444",
        ).toString("utf8"),
        [
          "@HOME@", home,
          "@CODEX_HOME@", codexHome,
          "@NODE_BINARY@", nodeBinary,
          "@CLAUDE_BINARY@", claudeBinary,
          "@CLAUDE_VERSION@", manifest.claude.version,
        ],
      ),
    },
    {
      path: path.join(home, "Library/LaunchAgents/com.local.codex.fable-native-runtime-env.plist"),
      mode: 0o644,
      contents: renderTemplateText(
        sourceContents(
          releaseRoot,
          manifest,
          "launchd/com.local.codex.fable-native-runtime-env.plist.in",
          "0444",
        ).toString("utf8"),
        ["@HOME@", home, "@CODEX_HOME@", codexHome],
      ),
    },
  ];
  const expectedPaths = livePaths(context).map((record) => record.path);
  if (JSON.stringify(records.map((record) => record.path)) !== JSON.stringify(expectedPaths)) {
    throw new Error("live install inventory is internally inconsistent");
  }
  return records;
}

function liveStat(record) {
  const stat = fs.lstatSync(record.path, { bigint: true, throwIfNoEntry: false });
  if (!stat?.isFile() || stat.isSymbolicLink()) throw new Error(`live asset is missing or not a regular file: ${record.path}`);
  const mode = Number(stat.mode & 0o777n);
  if (mode !== record.mode) {
    throw new Error(`live asset mode mismatch: ${record.path} is 0${mode.toString(8)}, expected 0${record.mode.toString(8)}`);
  }
  return stat;
}

export function verifyLiveInstall(options) {
  for (const expected of buildLiveInstallExpectations(options)) {
    liveStat(expected);
    const actual = fs.readFileSync(expected.path);
    const wanted = Buffer.isBuffer(expected.contents) ? expected.contents : Buffer.from(expected.contents);
    if (!actual.equals(wanted)) {
      if (expected.path.endsWith(`${path.sep}install-binding.json`)) {
        throw new Error("live install release binding does not match current release");
      }
      throw new Error(`live asset checksum mismatch: ${expected.path}`);
    }
  }
}

export function fingerprintLiveInstall(options) {
  const context = loadContext(options, { readRelease: false });
  const records = livePaths(context).map((record) => {
    const stat = liveStat(record);
    return [
      record.path,
      stat.dev,
      stat.ino,
      stat.size,
      stat.mtimeNs,
      stat.ctimeNs,
      stat.birthtimeNs ?? 0n,
      stat.mode & 0o777n,
    ].join(":");
  });
  return sha256(`${records.join("\n")}\n`);
}

function parseArgs(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index];
    if (!key?.startsWith("--") || argv[index + 1] == null) throw new Error(`invalid argument: ${key ?? "<missing>"}`);
    args[key.slice(2)] = argv[index + 1];
  }
  return args;
}

function cliOptions(args) {
  return {
    verifiedManifestPath: path.resolve(args.verified),
    releaseRoot: path.resolve(args["release-root"]),
    home: path.resolve(args.home),
    codexHome: path.resolve(args["codex-home"]),
    app: path.resolve(args.app),
    nodeBinary: path.resolve(args["node-binary"]),
    claudeBinary: path.resolve(args["claude-binary"]),
  };
}

function writeBinding(args) {
  const manifestPath = path.resolve(args.manifest);
  const releaseRoot = fs.realpathSync(args["release-root"]);
  const releaseManifestPath = path.join(releaseRoot, "release/compatibility-manifest.json");
  if (fs.realpathSync(manifestPath) !== fs.realpathSync(releaseManifestPath)) {
    throw new Error("install binding manifest is not the current release manifest");
  }
  const manifest = parseManifest(manifestPath);
  const destination = path.resolve(args.destination);
  const temporary = `${destination}.${process.pid}.tmp`;
  fs.mkdirSync(path.dirname(destination), { recursive: true, mode: 0o700 });
  fs.writeFileSync(temporary, renderBinding(manifest, releaseRoot, sha256(fs.readFileSync(manifestPath))), { mode: 0o600 });
  fs.renameSync(temporary, destination);
}

function main(argv) {
  const [command, ...rest] = argv;
  const args = parseArgs(rest);
  if (command === "verify") {
    verifyLiveInstall(cliOptions(args));
  } else if (command === "fingerprint") {
    process.stdout.write(`${fingerprintLiveInstall(cliOptions(args))}\n`);
  } else if (command === "write-binding") {
    writeBinding(args);
  } else {
    throw new Error("usage: verify-live-install.mjs verify|fingerprint|write-binding [arguments]");
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`live_install_invalid: ${error.message}\n`);
    process.exitCode = 78;
  }
}
