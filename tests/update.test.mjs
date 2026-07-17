import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const update = path.resolve("scripts/update.sh");
const manifestTool = path.resolve("scripts/compatibility-manifest.mjs");
const stageTool = path.resolve("scripts/stage-release.mjs");

function sha256(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function executable(file, body) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
}

function write(file, body, mode = 0o644) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body, { mode });
}

function fingerprint(file) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return { type: "absent" };
  const mode = stat.mode & 0o777;
  if (stat.isSymbolicLink()) return { type: "symlink", mode, target: fs.readlinkSync(file) };
  if (stat.isDirectory()) {
    return {
      type: "directory",
      mode,
      entries: Object.fromEntries(fs.readdirSync(file).sort().map((entry) => [entry, fingerprint(path.join(file, entry))])),
    };
  }
  return { type: "file", mode, bytes: fs.readFileSync(file).toString("base64") };
}

function capture(files) {
  return Object.fromEntries(files.map((file) => [file, fingerprint(file)]));
}

function setup(t, options = {}) {
  const {
    healthExit = 0,
    adversarialInstaller = false,
    symlinkManifest = false,
    releaseSerial = 2,
    highestSerial = 1,
    highestManifestSha = "a".repeat(64),
    bootstrapFailures = 0,
    supervisorDisabled = false,
  } = options;
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fable-update-")));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const source = path.join(home, "kit");
  const codexHome = path.join(home, ".codex");
  const root = path.join(codexHome, "fable-native");
  const app = path.join(home, "ChatGPT.app");
  const bundled = path.join(app, "Contents/Resources/codex");
  const claude = path.join(home, "claude");
  const launchAgents = path.join(home, "Library/LaunchAgents");
  const launchctlState = path.join(home, "launchctl-state");
  const publicKey = path.join(home, "ephemeral-public.pem");
  const signingKeys = crypto.generateKeyPairSync("ed25519");
  write(publicKey, signingKeys.publicKey.export({ type: "spki", format: "pem" }), 0o600);
  write(path.join(app, "Contents/Info.plist"), `<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleShortVersionString</key><string>26.715.21425</string><key>CFBundleVersion</key><string>5488</string></dict></plist>\n`);
  executable(bundled, `if [ "$1" = "--version" ]; then echo 'codex-cli 0.145.0-alpha.18'; fi`);
  executable(claude, `if [ "$1" = "--version" ]; then echo '2.1.212 (Claude Code)'; fi`);

  const installerBody = adversarialInstaller ? `
attempt_file="$HOME/fake-installer-attempts"
attempt=0
if [ -f "$attempt_file" ]; then attempt=$(/bin/cat "$attempt_file"); fi
attempt=$((attempt + 1))
printf '%s\n' "$attempt" > "$attempt_file"
provider_root="$CODEX_HOME/fable-native-provider"
launch_agents="$HOME/Library/LaunchAgents"
runtime="$CODEX_HOME/bin/codex-fable-runtime-0.145.0-alpha.18"
guard="$CODEX_HOME/bin/codex-fable-runtime"
if [ "$attempt" -eq 1 ]; then printf '%s\n' 'mutated config' > "$CODEX_HOME/config.toml"; fi
/bin/rm -rf "$provider_root"
/bin/mkdir -p "$provider_root/provider" "$CODEX_HOME/bin" "$CODEX_HOME/agents" "$launch_agents" "$CODEX_HOME/fable-native/supervisor"
printf '%s\n' 'new runtime' > "$runtime"
printf '%s\n' 'new guard' > "$guard"
printf '%s\n' 'new fable config' > "$CODEX_HOME/agents/fable.toml"
printf '%s\n' 'new catalog' > "$CODEX_HOME/agents/fable-model-catalog.json"
printf '%s\n' 'new provider' > "$provider_root/provider/fable-responses-provider.mjs"
printf '%s\n' 'new token' > "$provider_root/token"
printf '%s\n' 'new provider plist' > "$launch_agents/com.local.codex.fable-native-provider.plist"
printf '%s\n' 'new runtime plist' > "$launch_agents/com.local.codex.fable-native-runtime-env.plist"
printf '%s\n' 'installer supervisor marker' > "$CODEX_HOME/fable-native/supervisor/installer-marker"
printf '%s\n' 'new supervisor status' > "$CODEX_HOME/fable-native/state/status.json"
printf '%s\n' 'new supervisor cache' > "$CODEX_HOME/fable-native/state/last-verified-manifest.json"
printf '%s\n' 'new supervisor key' > "$CODEX_HOME/fable-native/state/verification-cache-key"
printf '%s\n' 'new supervisor error' > "$CODEX_HOME/fable-native/state/last-error.log"
"$FABLE_FAKE_LAUNCHCTL" bootout "gui/$FABLE_FAKE_UID/com.local.codex.fable-native-provider" >/dev/null 2>&1 || true
"$FABLE_FAKE_LAUNCHCTL" bootstrap "gui/$FABLE_FAKE_UID" "$launch_agents/com.local.codex.fable-native-runtime-env.plist"
"$FABLE_FAKE_LAUNCHCTL" setenv CODEX_CLI_PATH "$guard"
"$FABLE_FAKE_LAUNCHCTL" setenv CODEX_FABLE_NATIVE_TOKEN new-token
"$FABLE_FAKE_LAUNCHCTL" setenv CODEX_FABLE_NATIVE_CONTROL_URL http://127.0.0.1:49999
exit 0
` : "exit 0";

  const files = new Map([
    ["dist/runtime", "#!/bin/sh\nexit 0\n"],
    ["patches/runtime.patch", "patch\n"],
    ["scripts/install.sh", `#!/bin/sh\n${installerBody}\n`],
  ]);
  for (const [relative, content] of files) {
    write(path.join(source, relative), content, relative.endsWith(".sh") || relative === "dist/runtime" ? 0o755 : 0o644);
  }
  const copiedAssets = [
    "scripts/compatibility-manifest.mjs", "scripts/check-vendor-signature.mjs",
    "scripts/write-supervisor-status.mjs", "scripts/supervisor.sh", "scripts/render-install.mjs",
    "scripts/release-fingerprint.mjs", "scripts/resolve-config-target.mjs",
    "launchd/com.local.codex.fable-native-supervisor.plist.in",
  ];
  for (const relative of copiedAssets) {
    const target = path.join(source, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.resolve(relative), target);
    fs.chmodSync(target, relative.endsWith(".sh") ? 0o755 : 0o644);
  }
  const assetPaths = [...files.keys(), ...copiedAssets];
  const assets = assetPaths.map((relative) => {
    const target = path.join(source, relative);
    return { path: relative, sha256: sha256(target), mode: (fs.statSync(target).mode & 0o111) === 0 ? "0444" : "0555" };
  });
  const manifest = {
    schema_version: 1, release_serial: releaseSerial, package_version: "0.2.0", status: "active",
    issued_at: "2026-01-01T00:00:00.000Z", expires_at: "2030-01-01T00:00:00.000Z",
    chatgpt: { version: "26.715.21425", build: "5488", identifier: "com.openai.codex", team_id: "2DC432GLL2" },
    bundled_codex: { version: "codex-cli 0.145.0-alpha.18", sha256: sha256(bundled), path: "Contents/Resources/codex" },
    claude: { version: "2.1.212 (Claude Code)", identifier: "com.anthropic.claude-code", team_id: "Q6L2SF6YDW" },
    upstream: { tag: "rust-v0.145.0-alpha.18", commit: "f84f9a6406cc55b210395f71b4c6aed236fc7ebb" },
    fable_protocol_version: "2",
    artifacts: {
      runtime: { path: "dist/runtime", sha256: sha256(path.join(source, "dist/runtime")) },
      patch: { path: "patches/runtime.patch", sha256: sha256(path.join(source, "patches/runtime.patch")) },
    },
    assets,
  };
  fs.mkdirSync(path.join(source, "release"), { recursive: true });
  const signedManifest = path.join(source, "release/compatibility-manifest.signed.json");
  const swappedManifest = path.join(source, "release/compatibility-manifest.swapped.json");
  const manifestPath = path.join(source, "release/compatibility-manifest.json");
  const signature = path.join(source, "release/compatibility-manifest.sig");
  const manifestBytes = Buffer.from(`${JSON.stringify(manifest)}\n`);
  fs.writeFileSync(signedManifest, manifestBytes);
  fs.writeFileSync(swappedManifest, Buffer.concat([manifestBytes, Buffer.from(" ")]));
  if (symlinkManifest) {
    fs.symlinkSync(path.basename(signedManifest), manifestPath);
  } else {
    fs.copyFileSync(signedManifest, manifestPath);
  }
  fs.writeFileSync(signature, crypto.sign(null, manifestBytes, signingKeys.privateKey));

  const previousRelease = `${highestSerial}-old`;
  fs.mkdirSync(path.join(root, "releases", previousRelease), { recursive: true });
  fs.mkdirSync(path.join(root, "state"), { recursive: true });
  fs.symlinkSync(`releases/${previousRelease}`, path.join(root, "current"));
  fs.writeFileSync(path.join(root, "state/highest-release-serial"), `${highestSerial}\n`);
  fs.writeFileSync(path.join(root, "state/highest-release-manifest-sha256"), `${highestManifestSha}\n`);
  const config = path.join(codexHome, "config.toml");
  const configBytes = Buffer.from('model = "gpt-5.6-sol"\n[features.multi_agent_v2]\nenabled = true\nhide_spawn_agent_metadata = true\n');
  write(config, configBytes, 0o600);

  const vendor = path.join(home, "vendor.mjs");
  fs.writeFileSync(vendor, "process.exit(0);\n");
  const launchctl = path.join(home, "launchctl");
  fs.mkdirSync(path.join(launchctlState, "jobs"), { recursive: true });
  fs.mkdirSync(path.join(launchctlState, "env"), { recursive: true });
  fs.mkdirSync(path.join(launchctlState, "disabled"), { recursive: true });
  if (supervisorDisabled) fs.writeFileSync(path.join(launchctlState, "disabled/com.local.codex.fable-native-supervisor"), "");
  fs.writeFileSync(path.join(launchctlState, "bootstrap-failures"), String(bootstrapFailures));
  executable(launchctl, `
state="$FABLE_FAKE_LAUNCHCTL_STATE"
case "$1" in
  getenv)
    [ -f "$state/env/$2" ] || exit 1
    /bin/cat "$state/env/$2"
    ;;
  setenv)
    printf '%s' "$3" > "$state/env/$2"
    ;;
  unsetenv)
    /bin/rm -f "$state/env/$2"
    ;;
  print)
    label=\${2##*/}
    [ -f "$state/jobs/$label" ]
    ;;
  print-disabled)
    printf '%s\n' 'disabled services = {'
    for disabled in "$state/disabled/"*; do
      [ -f "$disabled" ] || continue
      printf '\t"%s" => disabled\n' "$(basename "$disabled")"
    done
    printf '%s\n' '}'
    ;;
  enable)
    label=\${2##*/}
    /bin/rm -f "$state/disabled/$label"
    ;;
  disable)
    label=\${2##*/}
    : > "$state/disabled/$label"
    ;;
  bootout)
    label=\${2##*/}
    /bin/rm -f "$state/jobs/$label"
    ;;
  bootstrap)
    label=\$(basename "$3" .plist)
    [ ! -f "$state/disabled/$label" ] || exit 5
    failures=$(/bin/cat "$state/bootstrap-failures")
    if [ "$failures" -gt 0 ]; then
      printf '%s' "$((failures - 1))" > "$state/bootstrap-failures"
      exit 5
    fi
    : > "$state/jobs/$label"
    ;;
  *) exit 64 ;;
esac
`);
  const health = path.join(home, "health");
  executable(health, adversarialInstaller ? `[ -f "$HOME/health-pass" ]` : `exit ${healthExit}`);

  let selectedManifestTool = manifestTool;
  if (symlinkManifest) {
    selectedManifestTool = path.join(home, "swap-after-verify.mjs");
    write(selectedManifestTool, `
import { spawnSync } from "node:child_process";
import fs from "node:fs";
const result = spawnSync(process.env.FABLE_REAL_NODE, [process.env.FABLE_REAL_MANIFEST_TOOL, ...process.argv.slice(2)], { stdio: "inherit" });
if (result.status === 0) {
  fs.rmSync(process.env.FABLE_SWAP_MANIFEST_LINK, { force: true });
  fs.symlinkSync(process.env.FABLE_SWAP_MANIFEST_TARGET, process.env.FABLE_SWAP_MANIFEST_LINK);
}
process.exit(result.status ?? 1);
`);
  }

  const providerRoot = path.join(codexHome, "fable-native-provider");
  const runtime = path.join(codexHome, "bin/codex-fable-runtime-0.145.0-alpha.18");
  const guard = path.join(codexHome, "bin/codex-fable-runtime");
  const providerPlist = path.join(launchAgents, "com.local.codex.fable-native-provider.plist");
  const runtimePlist = path.join(launchAgents, "com.local.codex.fable-native-runtime-env.plist");
  const supervisorPlist = path.join(launchAgents, "com.local.codex.fable-native-supervisor.plist");
  if (adversarialInstaller) {
    write(runtime, "prior runtime\n", 0o755);
    write(guard, "prior guard\n", 0o755);
    write(path.join(codexHome, "agents/fable.toml"), "prior fable config\n");
    write(path.join(codexHome, "agents/fable-model-catalog.json"), "prior catalog\n");
    write(path.join(providerRoot, "provider/fable-responses-provider.mjs"), "prior provider\n");
    write(path.join(providerRoot, "logs/prior.log"), "prior log\n", 0o600);
    write(path.join(providerRoot, "token"), "prior-token", 0o600);
    write(providerPlist, "prior provider plist\n");
    write(runtimePlist, "prior runtime plist\n");
    write(supervisorPlist, "prior supervisor plist\n");
    write(path.join(root, "supervisor/supervisor.sh"), "prior supervisor\n", 0o755);
    write(path.join(root, "supervisor/prior-only"), "prior-only supervisor state\n", 0o600);
    fs.copyFileSync(publicKey, path.join(root, "supervisor/compatibility-release.pub.pem"));
    fs.writeFileSync(path.join(launchctlState, "jobs/com.local.codex.fable-native-provider"), "");
    fs.writeFileSync(path.join(launchctlState, "jobs/com.local.codex.fable-native-supervisor"), "");
    fs.writeFileSync(path.join(launchctlState, "env/CODEX_CLI_PATH"), guard);
    fs.writeFileSync(path.join(launchctlState, "env/CODEX_FABLE_NATIVE_TOKEN"), "prior-token");
    fs.writeFileSync(path.join(launchctlState, "env/CODEX_FABLE_NATIVE_CONTROL_URL"), "http://127.0.0.1:42117");
    write(path.join(root, "state/status.json"), "prior supervisor status\n", 0o600);
    write(path.join(root, "state/last-verified-manifest.json"), "prior supervisor cache\n", 0o600);
    write(path.join(root, "state/verification-cache-key"), "prior supervisor key\n", 0o600);
    write(path.join(root, "state/last-error.log"), "prior supervisor error\n", 0o600);
  }

  const livePaths = [
    path.join(root, "current"), config, runtime, guard,
    path.join(codexHome, "agents/fable.toml"), path.join(codexHome, "agents/fable-model-catalog.json"),
    providerRoot, providerPlist, runtimePlist, path.join(root, "supervisor"), supervisorPlist,
    path.join(root, "state/highest-release-serial"), path.join(root, "state/highest-release-manifest-sha256"),
    path.join(root, "state/status.json"), path.join(root, "state/last-verified-manifest.json"),
    path.join(root, "state/verification-cache-key"), path.join(root, "state/last-error.log"),
    launchctlState,
  ];
  return {
    home, source, codexHome, root, app, claude, manifestPath, signature, manifestBytes,
    swappedManifest, vendor, launchctl, launchctlState, health, config, configBytes, publicKey,
    manifestTool: selectedManifestTool, livePaths,
  };
}

function run(f) {
  return spawnSync("/bin/sh", [update, f.manifestPath, f.signature], {
    encoding: "utf8",
    env: {
      ...process.env, HOME: f.home, CODEX_HOME: f.codexHome, CHATGPT_APP: f.app, CLAUDE_BINARY: f.claude,
      FABLE_NODE_BINARY: process.execPath, FABLE_MANIFEST_TOOL: f.manifestTool, FABLE_STAGE_TOOL: stageTool,
      FABLE_VENDOR_TOOL: f.vendor, FABLE_TRUST_KEY: f.publicKey, FABLE_UPDATE_LAUNCHCTL: f.launchctl,
      FABLE_UPDATE_HEALTH_COMMAND: f.health, FABLE_FAKE_LAUNCHCTL: f.launchctl,
      FABLE_FAKE_LAUNCHCTL_STATE: f.launchctlState, FABLE_FAKE_UID: String(process.getuid()),
      FABLE_REAL_NODE: process.execPath, FABLE_REAL_MANIFEST_TOOL: manifestTool,
      FABLE_SWAP_MANIFEST_LINK: f.manifestPath, FABLE_SWAP_MANIFEST_TARGET: path.basename(f.swappedManifest),
    },
  });
}

test("post-activation failure restores the exact prior live state and the same signed release retries", (t) => {
  const f = setup(t, { adversarialInstaller: true });
  const before = capture(f.livePaths);

  const failed = run(f);
  assert.notEqual(failed.status, 0);
  assert.match(failed.stderr, /restor(?:ing|ed) the exact prior live state/i);
  assert.deepEqual(capture(f.livePaths), before);
  assert.equal(fs.readFileSync(path.join(f.home, "fake-installer-attempts"), "utf8"), "1\n");
  assert.equal(fs.readdirSync(path.join(f.root, "releases")).filter((name) => name.startsWith("2-")).length, 1);

  fs.writeFileSync(path.join(f.home, "health-pass"), "");
  const retried = run(f);
  assert.equal(retried.status, 0, retried.stderr);
  assert.equal(fs.readFileSync(path.join(f.home, "fake-installer-attempts"), "utf8"), "2\n");
  assert.match(fs.readlinkSync(path.join(f.root, "current")), /^releases\/2-/);
  assert.equal(fs.readFileSync(path.join(f.root, "state/highest-release-serial"), "utf8"), "2\n");
  assert.equal(fs.readFileSync(path.join(f.root, "state/highest-release-manifest-sha256"), "utf8"), `${crypto.createHash("sha256").update(f.manifestBytes).digest("hex")}\n`);
  assert.deepEqual(fs.readFileSync(f.config), f.configBytes);
});

test("successful update advances current and monotonic serial without rewriting stock config", (t) => {
  const f = setup(t);
  const result = run(f);
  assert.equal(result.status, 0, result.stderr);
  assert.match(fs.readlinkSync(path.join(f.root, "current")), /^releases\/2-/);
  assert.equal(fs.readFileSync(path.join(f.root, "state/highest-release-serial"), "utf8"), "2\n");
  assert.equal(fs.readFileSync(path.join(f.root, "state/highest-release-manifest-sha256"), "utf8"), `${crypto.createHash("sha256").update(f.manifestBytes).digest("hex")}\n`);
  assert.deepEqual(fs.readFileSync(f.config), f.configBytes);
});

test("update retries transient launchd bootstrap failures", (t) => {
  const f = setup(t, { bootstrapFailures: 2 });
  const result = run(f);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.readFileSync(path.join(f.launchctlState, "bootstrap-failures"), "utf8"), "0");
  assert.match(fs.readlinkSync(path.join(f.root, "current")), /^releases\/2-/);
});

test("update enables a persistently disabled supervisor before bootstrap", (t) => {
  const f = setup(t, { supervisorDisabled: true });
  const disabled = path.join(f.launchctlState, "disabled/com.local.codex.fable-native-supervisor");
  assert.equal(fs.existsSync(disabled), true);

  const result = run(f);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.existsSync(disabled), false);
  assert.equal(fs.existsSync(path.join(f.launchctlState, "jobs/com.local.codex.fable-native-supervisor")), true);
});

test("failed activation restores a persistently disabled supervisor", (t) => {
  const f = setup(t, { healthExit: 9, supervisorDisabled: true });
  const disabled = path.join(f.launchctlState, "disabled/com.local.codex.fable-native-supervisor");

  const result = run(f);
  assert.notEqual(result.status, 0);
  assert.equal(fs.existsSync(disabled), true);
  assert.equal(fs.existsSync(path.join(f.launchctlState, "jobs/com.local.codex.fable-native-supervisor")), false);
});

test("retry refuses a mutated immutable release left by a transient failure", (t) => {
  const f = setup(t, { healthExit: 9 });
  const failed = run(f);
  assert.notEqual(failed.status, 0);
  const release = fs.readdirSync(path.join(f.root, "releases")).find((name) => name.startsWith("2-"));
  assert.ok(release);
  const supervisor = path.join(f.root, "releases", release, "scripts/supervisor.sh");
  fs.chmodSync(supervisor, 0o755);
  fs.appendFileSync(supervisor, "tampered\n");
  executable(f.health, "exit 0");

  const retried = run(f);
  assert.equal(retried.status, 78);
  assert.match(retried.stderr, /asset (checksum|mode) mismatch/i);
  assert.equal(fs.readlinkSync(path.join(f.root, "current")), "releases/1-old");
  assert.equal(fs.readFileSync(path.join(f.root, "state/highest-release-serial"), "utf8"), "1\n");
  assert.deepEqual(fs.readFileSync(f.config), f.configBytes);
});

test("manifest path swaps after verification cannot change the activated signed raw bytes", (t) => {
  const f = setup(t, { symlinkManifest: true });
  const result = run(f);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.readlinkSync(f.manifestPath), path.basename(f.swappedManifest));
  const manifestSha = crypto.createHash("sha256").update(f.manifestBytes).digest("hex");
  const release = fs.readlinkSync(path.join(f.root, "current"));
  assert.equal(release, `releases/2-${manifestSha.slice(0, 12)}`);
  assert.deepEqual(fs.readFileSync(path.join(f.root, release, "release/compatibility-manifest.json")), f.manifestBytes);
});

test("a distinct manifest cannot reuse the already activated release serial", (t) => {
  const f = setup(t, { highestSerial: 2, highestManifestSha: "f".repeat(64) });
  const result = run(f);
  assert.equal(result.status, 78);
  assert.match(result.stderr, /release serial 2 is already bound to a different manifest/i);
  assert.equal(fs.readlinkSync(path.join(f.root, "current")), "releases/2-old");
  assert.equal(fs.readdirSync(path.join(f.root, "releases")).length, 1);
  assert.deepEqual(fs.readFileSync(f.config), f.configBytes);
});

test("the exact manifest bound to an activated serial remains reactivatable", (t) => {
  const f = setup(t, { highestSerial: 2 });
  const manifestSha = crypto.createHash("sha256").update(f.manifestBytes).digest("hex");
  fs.writeFileSync(path.join(f.root, "state/highest-release-manifest-sha256"), `${manifestSha}\n`);
  const result = run(f);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.readlinkSync(path.join(f.root, "current")), `releases/2-${manifestSha.slice(0, 12)}`);
  assert.equal(fs.readFileSync(path.join(f.root, "state/highest-release-serial"), "utf8"), "2\n");
  assert.deepEqual(fs.readFileSync(f.config), f.configBytes);
});

test("concurrent update lock fails before pointer or config mutation", (t) => {
  const f = setup(t);
  fs.mkdirSync(path.join(f.root, "state/update.lock"));
  const result = run(f);
  assert.equal(result.status, 75);
  assert.equal(fs.readlinkSync(path.join(f.root, "current")), "releases/1-old");
  assert.deepEqual(fs.readFileSync(f.config), f.configBytes);
});

test("installed trust root rejects key rotation before installer or pointer mutation", (t) => {
  const f = setup(t);
  const supervisor = path.join(f.root, "supervisor");
  fs.mkdirSync(supervisor, { recursive: true });
  fs.writeFileSync(path.join(supervisor, "compatibility-release.pub.pem"), "different trusted key\n");
  const result = run(f);
  assert.equal(result.status, 78);
  assert.match(result.stderr, /trust-key rotation/);
  assert.equal(fs.readlinkSync(path.join(f.root, "current")), "releases/1-old");
  assert.deepEqual(fs.readFileSync(f.config), f.configBytes);
  assert.equal(fs.readdirSync(path.join(f.root, "releases")).length, 1);
});
