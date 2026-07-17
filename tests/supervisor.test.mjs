import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { buildLiveInstallExpectations, liveProviderFiles } from "../scripts/verify-live-install.mjs";

const supervisor = path.resolve("scripts/supervisor.sh");
const manifestTool = path.resolve("scripts/compatibility-manifest.mjs");
const statusTool = path.resolve("scripts/write-supervisor-status.mjs");
const fingerprintTool = path.resolve("scripts/release-fingerprint.mjs");

function sha256(file) {
  return spawnSync("/usr/bin/shasum", ["-a", "256", file], { encoding: "utf8" }).stdout.split(/\s+/)[0];
}

function writeExecutable(file, body) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
}

function writeReleaseFile(root, relative, contents, mode) {
  const destination = path.join(root, ...relative.split("/"));
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.writeFileSync(destination, contents, { mode: Number.parseInt(mode, 8) });
  fs.chmodSync(destination, Number.parseInt(mode, 8));
  return destination;
}

function setup(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "fable-supervisor-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const signingKeys = crypto.generateKeyPairSync("ed25519");
  const publicKey = path.join(home, "ephemeral-public.pem");
  fs.writeFileSync(publicKey, signingKeys.publicKey.export({ type: "spki", format: "pem" }));
  const codexHome = path.join(home, ".codex");
  const root = path.join(codexHome, "fable-native");
  const release = path.join(root, "releases", "4-test");
  const state = path.join(root, "state");
  const app = path.join(home, "ChatGPT.app");
  const bundled = path.join(app, "Contents/Resources/codex");
  const claude = path.join(home, "claude");
  fs.mkdirSync(path.join(app, "Contents"), { recursive: true });
  fs.writeFileSync(path.join(app, "Contents/Info.plist"), `<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleShortVersionString</key><string>26.715.21425</string><key>CFBundleVersion</key><string>5488</string></dict></plist>\n`);
  writeExecutable(bundled, `if [ "$1" = "--version" ]; then if [ -n "\${FABLE_TEST_BUNDLED_VERSION_LOG:-}" ]; then echo 1 >> "$FABLE_TEST_BUNDLED_VERSION_LOG"; fi; echo 'codex-cli 0.145.0-alpha.18'; fi`);
  writeExecutable(path.join(app, "Contents/MacOS/ChatGPT"), "exit 0");
  writeExecutable(claude, `if [ "$1" = "--version" ]; then echo '2.1.212 (Claude Code)'; fi`);
  const activatorLog = path.join(home, "activator.log");
  const sourceFiles = [
    ["dist/runtime", fs.readFileSync(bundled), "0555"],
    ["patches/runtime.patch", "patch\n", "0444"],
    ["config/fable.toml", "model = \"fable-native\"\n", "0444"],
    ["config/fable-model-catalog.json", "{}\n", "0444"],
    ["scripts/runtime-guard.sh", "#!/bin/sh\nexit 0\n", "0555"],
    [
      "scripts/activate-runtime-env.sh",
      '#!/bin/sh\nif [ -n "${FABLE_TEST_ACTIVATOR_LOG:-}" ]; then printf \'1\\n\' >> "$FABLE_TEST_ACTIVATOR_LOG"; fi\nexit 0\n',
      "0555",
    ],
    ["scripts/verify-live-install.mjs", fs.readFileSync("scripts/verify-live-install.mjs"), "0444"],
    ["scripts/compatibility-manifest.mjs", fs.readFileSync("scripts/compatibility-manifest.mjs"), "0444"],
    ["scripts/render-install.mjs", fs.readFileSync("scripts/render-install.mjs"), "0444"],
    [
      "launchd/com.local.codex.fable-native-provider.plist.in",
      fs.readFileSync("launchd/com.local.codex.fable-native-provider.plist.in"),
      "0444",
    ],
    [
      "launchd/com.local.codex.fable-native-runtime-env.plist.in",
      fs.readFileSync("launchd/com.local.codex.fable-native-runtime-env.plist.in"),
      "0444",
    ],
    ...liveProviderFiles.map(({ name, sourceMode }) => [
      `provider/${name}`,
      name === "interactive-pty.exp" ? "#!/usr/bin/expect -f\nexit 0\n" : `export const name = ${JSON.stringify(name)};\n`,
      sourceMode,
    ]),
  ];
  const assets = sourceFiles.map(([relative, contents, mode]) => {
    const file = writeReleaseFile(release, relative, contents, mode);
    return { path: relative, sha256: sha256(file), mode };
  });
  const manifest = {
    schema_version: 1, release_serial: 4, package_version: "0.2.0", status: "active",
    issued_at: "2026-01-01T00:00:00.000Z", expires_at: "2030-01-01T00:00:00.000Z",
    chatgpt: { version: "26.715.21425", build: "5488", identifier: "com.openai.codex", team_id: "2DC432GLL2" },
    bundled_codex: { version: "codex-cli 0.145.0-alpha.18", sha256: sha256(bundled), path: "Contents/Resources/codex" },
    claude: { version: "2.1.212 (Claude Code)", identifier: "com.anthropic.claude-code", team_id: "Q6L2SF6YDW" },
    upstream: { tag: "rust-v0.145.0-alpha.18", commit: "f84f9a6406cc55b210395f71b4c6aed236fc7ebb" },
    fable_protocol_version: "2",
    artifacts: {
      runtime: { path: "dist/runtime", sha256: sha256(path.join(release, "dist/runtime")) },
      patch: { path: "patches/runtime.patch", sha256: sha256(path.join(release, "patches/runtime.patch")) },
    },
    assets,
  };
  fs.mkdirSync(path.join(release, "release"), { recursive: true });
  const manifestPath = path.join(release, "release/compatibility-manifest.json");
  const signature = path.join(release, "release/compatibility-manifest.sig");
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest)}\n`);
  fs.writeFileSync(signature, crypto.sign(null, fs.readFileSync(manifestPath), signingKeys.privateKey));
  fs.mkdirSync(state, { recursive: true });
  fs.symlinkSync("releases/4-test", path.join(root, "current"));
  const verifiedManifestPath = path.join(home, "fixture-verified.json");
  fs.writeFileSync(verifiedManifestPath, `${JSON.stringify(manifest)}\n`);
  for (const expected of buildLiveInstallExpectations({
    verifiedManifestPath,
    releaseRoot: release,
    home,
    codexHome,
    app,
    nodeBinary: path.join(app, "Contents/Resources/cua_node/bin/node"),
    claudeBinary: claude,
  })) {
    fs.mkdirSync(path.dirname(expected.path), { recursive: true });
    fs.writeFileSync(expected.path, expected.contents, { mode: expected.mode });
    fs.chmodSync(expected.path, expected.mode);
  }
  const launchctlLog = path.join(home, "launchctl.log");
  const launchctl = path.join(home, "launchctl");
  writeExecutable(launchctl, `echo "$*" >> "$FABLE_TEST_LAUNCHCTL_LOG"\nexit 0`);
  const vendor = path.join(home, "vendor.mjs");
  fs.writeFileSync(vendor, "process.exit(0);\n");
  return {
    home,
    codexHome,
    root,
    release,
    app,
    bundled,
    claude,
    launchctl,
    launchctlLog,
    activatorLog,
    vendor,
    publicKey,
    manifest,
    manifestPath,
    verifiedManifestPath,
  };
}

function run(f) {
  return spawnSync("/bin/sh", [supervisor], {
    encoding: "utf8",
    env: {
      ...process.env,
      HOME: f.home,
      CODEX_HOME: f.codexHome,
      CHATGPT_APP: f.app,
      CLAUDE_BINARY: f.claude,
      FABLE_SUPERVISOR_ROOT: f.root,
      FABLE_NODE_BINARY: process.execPath,
      FABLE_MANIFEST_TOOL: manifestTool,
      FABLE_VENDOR_TOOL: f.vendor,
      FABLE_STATUS_TOOL: statusTool,
      FABLE_FINGERPRINT_TOOL: fingerprintTool,
      FABLE_TRUST_KEY: f.publicKey,
      FABLE_SUPERVISOR_LAUNCHCTL: f.launchctl,
      FABLE_TEST_LAUNCHCTL_LOG: f.launchctlLog,
      FABLE_TEST_ACTIVATOR_LOG: f.activatorLog,
    },
  });
}

test("supervisor disables mismatched activation, stays resident, then reactivates an exact installed kit", (t) => {
  const f = setup(t);
  const original = fs.readFileSync(f.bundled);
  fs.appendFileSync(f.bundled, "# app update\n");
  assert.equal(run(f).status, 0);
  let status = JSON.parse(fs.readFileSync(path.join(f.root, "state/status.json")));
  assert.equal(status.code, "compatibility_mismatch");
  let calls = fs.readFileSync(f.launchctlLog, "utf8");
  assert.match(calls, /bootout .*fable-native-provider/);
  assert.match(calls, /bootout .*fable-native-runtime-env/);
  assert.doesNotMatch(calls, /bootout .*fable-native-supervisor/);

  fs.writeFileSync(f.bundled, original, { mode: 0o755 });
  assert.equal(run(f).status, 0);
  status = JSON.parse(fs.readFileSync(path.join(f.root, "state/status.json")));
  assert.equal(status.code, "compatible_active");
});

test("supervisor lock makes concurrent passes a no-op with a durable reason code", (t) => {
  const f = setup(t);
  fs.mkdirSync(path.join(f.root, "state/supervisor.lock"));
  assert.equal(run(f).status, 0);
  const status = JSON.parse(fs.readFileSync(path.join(f.root, "state/status.json")));
  assert.equal(status.code, "lock_busy");
});

const liveTamperCases = [
  ["activator", (f) => path.join(f.codexHome, "fable-native-provider/bin/activate-runtime-env.sh")],
  ["patched runtime", (f) => path.join(f.codexHome, "bin/codex-fable-runtime-0.145.0-alpha.18")],
  ["provider module", (f) => path.join(f.codexHome, "fable-native-provider/provider/fable-responses-provider.mjs")],
  ["runtime guard", (f) => path.join(f.codexHome, "bin/codex-fable-runtime")],
  ["provider plist", (f) => path.join(f.home, "Library/LaunchAgents/com.local.codex.fable-native-provider.plist")],
  ["runtime plist", (f) => path.join(f.home, "Library/LaunchAgents/com.local.codex.fable-native-runtime-env.plist")],
  ["asset manifest", (f) => path.join(f.codexHome, "fable-native-provider/assets.sha256")],
  ["runtime manifest", (f) => path.join(f.codexHome, "fable-native-provider/runtime-manifest.plist")],
];

for (const [label, livePath] of liveTamperCases) {
  test(`supervisor deactivates before bootstrap or activation when the live ${label} drifts`, (t) => {
    const f = setup(t);
    assert.equal(run(f).status, 0);
    const activations = fs.readFileSync(f.activatorLog, "utf8");
    fs.writeFileSync(f.launchctlLog, "");
    fs.appendFileSync(livePath(f), "# tampered\n");

    assert.equal(run(f).status, 0);
    const status = JSON.parse(fs.readFileSync(path.join(f.root, "state/status.json")));
    assert.equal(status.code, "live_install_mismatch");
    const calls = fs.readFileSync(f.launchctlLog, "utf8");
    assert.match(calls, /bootout .*fable-native-provider/);
    assert.match(calls, /bootout .*fable-native-runtime-env/);
    assert.doesNotMatch(calls, /bootstrap/);
    assert.equal(fs.readFileSync(f.activatorLog, "utf8"), activations);
  });
}

test("supervisor rejects an old-current/new-live split before bootstrapping stale jobs", (t) => {
  const f = setup(t);
  assert.equal(run(f).status, 0);
  const newRelease = path.join(f.root, "releases/4-new-live");
  fs.cpSync(f.release, newRelease, { recursive: true, preserveTimestamps: true });
  const newBinding = buildLiveInstallExpectations({
    verifiedManifestPath: f.verifiedManifestPath,
    releaseRoot: newRelease,
    home: f.home,
    codexHome: f.codexHome,
    app: f.app,
    nodeBinary: path.join(f.app, "Contents/Resources/cua_node/bin/node"),
    claudeBinary: f.claude,
  }).find((asset) => asset.path.endsWith("/install-binding.json"));
  fs.writeFileSync(newBinding.path, newBinding.contents, { mode: newBinding.mode });
  fs.writeFileSync(f.launchctlLog, "");
  const activations = fs.readFileSync(f.activatorLog, "utf8");

  assert.equal(run(f).status, 0);
  const status = JSON.parse(fs.readFileSync(path.join(f.root, "state/status.json")));
  assert.equal(status.code, "live_install_mismatch");
  const calls = fs.readFileSync(f.launchctlLog, "utf8");
  assert.match(calls, /bootout .*fable-native-provider/);
  assert.match(calls, /bootout .*fable-native-runtime-env/);
  assert.doesNotMatch(calls, /bootstrap/);
  assert.equal(fs.readFileSync(f.activatorLog, "utf8"), activations);
});

test("supervisor fails closed when activated serial state has no exact manifest hash", (t) => {
  const f = setup(t);
  fs.writeFileSync(path.join(f.root, "state/highest-release-serial"), "4\n");
  assert.equal(run(f).status, 0);
  const status = JSON.parse(fs.readFileSync(path.join(f.root, "state/status.json")));
  assert.equal(status.code, "state_invalid");
  const calls = fs.readFileSync(f.launchctlLog, "utf8");
  assert.match(calls, /bootout .*fable-native-provider/);
  assert.doesNotMatch(calls, /bootstrap/);
});

test("supervisor revalidates an activated serial only against its exact manifest snapshot", (t) => {
  const f = setup(t);
  fs.writeFileSync(path.join(f.root, "state/highest-release-serial"), "4\n");
  fs.writeFileSync(path.join(f.root, "state/highest-release-manifest-sha256"), `${sha256(f.manifestPath)}\n`);
  assert.equal(run(f).status, 0);
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.root, "state/status.json"))).code, "compatible_active");
  assert.equal(run(f).status, 0);
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.root, "state/status.json"))).code, "compatible_active");

  fs.writeFileSync(path.join(f.root, "state/highest-release-manifest-sha256"), `${"f".repeat(64)}\n`);
  assert.equal(run(f).status, 0);
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.root, "state/status.json"))).code, "compatibility_mismatch");
});

test("unchanged healthy passes use metadata cache while pointer, tuple, and asset changes force full verification", (t) => {
  const f = setup(t);
  const count = path.join(f.home, "full-verification-count");
  const bundledLaunches = path.join(f.home, "bundled-version-launches");
  const wrapper = path.join(f.home, "manifest-wrapper.mjs");
  fs.writeFileSync(wrapper, `
import fs from "node:fs";
import { spawnSync } from "node:child_process";
if (process.argv[2] === "verify") fs.appendFileSync(process.env.FABLE_TEST_VERIFY_COUNT, "1\\n");
const result = spawnSync(process.execPath, [${JSON.stringify(manifestTool)}, ...process.argv.slice(2)], { stdio: "inherit" });
process.exit(result.status ?? 1);
`);
  f.manifestTool = wrapper;
  const originalRun = (fixture) => spawnSync("/bin/sh", [supervisor], {
    encoding: "utf8",
    env: {
      ...process.env, HOME: fixture.home, CODEX_HOME: fixture.codexHome, CHATGPT_APP: fixture.app,
      CLAUDE_BINARY: fixture.claude, FABLE_SUPERVISOR_ROOT: fixture.root, FABLE_NODE_BINARY: process.execPath,
      FABLE_MANIFEST_TOOL: wrapper, FABLE_VENDOR_TOOL: fixture.vendor, FABLE_STATUS_TOOL: statusTool,
      FABLE_FINGERPRINT_TOOL: fingerprintTool, FABLE_TRUST_KEY: fixture.publicKey,
      FABLE_SUPERVISOR_LAUNCHCTL: fixture.launchctl, FABLE_TEST_LAUNCHCTL_LOG: fixture.launchctlLog,
      FABLE_TEST_VERIFY_COUNT: count,
      FABLE_TEST_BUNDLED_VERSION_LOG: bundledLaunches,
    },
  });
  assert.equal(originalRun(f).status, 0);
  assert.equal(fs.readFileSync(count, "utf8").trim().split("\n").length, 1);
  assert.equal(fs.readFileSync(bundledLaunches, "utf8").trim().split("\n").length, 1);
  assert.equal(originalRun(f).status, 0);
  assert.equal(fs.readFileSync(count, "utf8").trim().split("\n").length, 1, "unchanged pass rehashed assets");
  assert.equal(fs.readFileSync(bundledLaunches, "utf8").trim().split("\n").length, 1, "unchanged pass relaunched bundled Codex");

  const liveProvider = path.join(f.codexHome, "fable-native-provider/provider/fable-responses-provider.mjs");
  const originalProvider = fs.readFileSync(liveProvider);
  fs.appendFileSync(liveProvider, "// cache-invalidating drift\n");
  assert.equal(originalRun(f).status, 0);
  assert.equal(fs.readFileSync(count, "utf8").trim().split("\n").length, 2);
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.root, "state/status.json"))).code, "live_install_mismatch");
  fs.writeFileSync(liveProvider, originalProvider, { mode: 0o644 });
  assert.equal(originalRun(f).status, 0);
  assert.equal(fs.readFileSync(count, "utf8").trim().split("\n").length, 3);

  const copiedRelease = path.join(f.root, "releases/4-copy");
  fs.cpSync(path.join(f.root, "releases/4-test"), copiedRelease, { recursive: true, preserveTimestamps: true });
  fs.rmSync(path.join(f.root, "current"));
  fs.symlinkSync("releases/4-copy", path.join(f.root, "current"));
  const copiedBinding = buildLiveInstallExpectations({
    verifiedManifestPath: f.verifiedManifestPath,
    releaseRoot: copiedRelease,
    home: f.home,
    codexHome: f.codexHome,
    app: f.app,
    nodeBinary: path.join(f.app, "Contents/Resources/cua_node/bin/node"),
    claudeBinary: f.claude,
  }).find((asset) => asset.path.endsWith("/install-binding.json"));
  fs.writeFileSync(copiedBinding.path, copiedBinding.contents, { mode: copiedBinding.mode });
  assert.equal(originalRun(f).status, 0);
  assert.equal(fs.readFileSync(count, "utf8").trim().split("\n").length, 4);
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.root, "state/status.json"))).code, "compatible_active");

  const patch = path.join(copiedRelease, "patches/runtime.patch");
  const originalPatch = fs.readFileSync(patch);
  const originalPatchStat = fs.statSync(patch);
  fs.chmodSync(patch, 0o644);
  fs.writeFileSync(patch, Buffer.from(originalPatch).map((byte, index) => index === 0 ? byte ^ 1 : byte));
  fs.chmodSync(patch, 0o444);
  fs.utimesSync(patch, originalPatchStat.atime, originalPatchStat.mtime);
  assert.equal(originalRun(f).status, 0);
  assert.equal(fs.readFileSync(count, "utf8").trim().split("\n").length, 5);
  let status = JSON.parse(fs.readFileSync(path.join(f.root, "state/status.json")));
  assert.equal(status.code, "compatibility_mismatch");

  fs.chmodSync(patch, 0o644);
  fs.writeFileSync(patch, originalPatch);
  fs.chmodSync(patch, 0o444);
  assert.equal(originalRun(f).status, 0);
  assert.equal(fs.readFileSync(count, "utf8").trim().split("\n").length, 6);
  const info = path.join(f.app, "Contents/Info.plist");
  fs.writeFileSync(info, fs.readFileSync(info, "utf8").replace("<string>5488</string>", "<string>5489</string>"));
  assert.equal(originalRun(f).status, 0);
  assert.equal(fs.readFileSync(count, "utf8").trim().split("\n").length, 7);
  status = JSON.parse(fs.readFileSync(path.join(f.root, "state/status.json")));
  assert.equal(status.code, "compatibility_mismatch");
});
