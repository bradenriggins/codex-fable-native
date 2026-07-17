import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const sourceGuard = path.resolve("scripts/runtime-guard.sh");
const renderInstall = path.resolve("scripts/render-install.mjs");
process.env.FABLE_RUNTIME_GUARD_LAUNCHCTL = "/usr/bin/true";

function sha256(file) {
  return spawnSync("/usr/bin/shasum", ["-a", "256", file], { encoding: "utf8" }).stdout.split(/\s+/)[0];
}

function writeRuntime(file, label, version = "codex-cli 0.144.5") {
  fs.writeFileSync(
    file,
    `#!/bin/sh\nif [ "\${1}" = "--version" ]; then printf '%s\\n' '${version}'; exit 0; fi\nif [ "\${1}" = "print-fable-env" ]; then printf '%s|%s|%s\\n' "\${CODEX_CLI_PATH-unset}" "\${CODEX_FABLE_NATIVE_TOKEN-unset}" "\${CODEX_FABLE_NATIVE_CONTROL_URL-unset}"; exit 0; fi\nprintf '%s:%s\\n' '${label}' "$*"\n`,
    { mode: 0o755 },
  );
}

function setup(t, prefix = "fable-runtime-guard-") {
  const codexHome = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(codexHome, { recursive: true, force: true }));
  const bin = path.join(codexHome, "bin");
  const provider = path.join(codexHome, "fable-native-provider");
  const agents = path.join(codexHome, "agents");
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(path.join(provider, "provider"), { recursive: true });
  fs.mkdirSync(agents, { recursive: true });
  const guard = path.join(bin, "codex-fable-runtime");
  const custom = path.join(bin, "custom runtime");
  const bundled = path.join(bin, "bundled runtime");
  const manifest = path.join(provider, "runtime-manifest.plist");
  const role = path.join(agents, "fable.toml");
  const providerAsset = path.join(provider, "provider", "fable-responses-provider.mjs");
  const assetManifest = path.join(provider, "assets.sha256");
  fs.copyFileSync(sourceGuard, guard);
  fs.chmodSync(guard, 0o755);
  writeRuntime(custom, "custom");
  writeRuntime(bundled, "bundled");
  fs.writeFileSync(role, "model = \"fable-native\"\n");
  fs.writeFileSync(providerAsset, "export const provider = true;\n");
  fs.chmodSync(role, 0o644);
  fs.chmodSync(providerAsset, 0o644);
  fs.writeFileSync(
    assetManifest,
    `${sha256(role)} 0644 agents/fable.toml\n${sha256(providerAsset)} 0644 fable-native-provider/provider/fable-responses-provider.mjs\n`,
    { mode: 0o600 },
  );
  const render = spawnSync(process.execPath, [
    renderInstall,
    "manifest",
    manifest,
    custom,
    bundled,
    "codex-cli 0.144.5",
    sha256(custom),
    sha256(bundled),
    assetManifest,
    sha256(assetManifest),
    "2",
    role,
  ], { encoding: "utf8" });
  assert.equal(render.status, 0, render.stderr);
  return { guard, custom, bundled, role, providerAsset, assetManifest };
}

test("runs the patched runtime only when both pinned runtime identities match", (t) => {
  const { guard } = setup(t);
  const result = spawnSync(guard, ["app-server", "--flag"], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  const invocation = result.stdout.trim();
  assert.match(invocation, /^custom:app-server --flag -c model_providers\.fable_subscription=\{/);
  assert.match(invocation, / -c agents\.fable=\{/);
  assert.match(invocation, /config_file = ".*\/agents\/fable\.toml"/);
  assert.equal((invocation.match(/model_providers\.fable_subscription=/g) || []).length, 1);
  assert.equal((invocation.match(/agents\.fable=/g) || []).length, 1);
});

test("puts whole-table Fable overlays after caller args so the attested runtime owns them", (t) => {
  const { guard } = setup(t);
  const result = spawnSync(guard, [
    "app-server",
    "-c",
    "model=\"gpt-5.6-sol\"",
    "-c",
    "features.multi_agent_v2.enabled=false",
  ], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  const invocation = result.stdout.trim();
  assert.match(
    invocation,
    /^custom:app-server -c model="gpt-5\.6-sol" -c features\.multi_agent_v2\.enabled=false -c model_providers\.fable_subscription=\{/,
  );
  assert.match(invocation, / -c agents\.fable=\{.*$/);
});

test("renders and exactly validates a role path containing quotes and spaces", (t) => {
  const { guard } = setup(t, 'fable "runtime" path-');
  const result = spawnSync(guard, ["app-server"], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^custom:app-server /);
  assert.match(result.stdout, /config_file = ".*\\"runtime\\" path-.*\/agents\/fable\.toml"/);
});

test("falls back to the bundled runtime after patched runtime tampering", (t) => {
  const { guard, custom } = setup(t);
  fs.appendFileSync(custom, "# changed\n");
  const result = spawnSync(guard, ["app-server"], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), "bundled:app-server");
  assert.doesNotMatch(result.stdout, /fable_subscription|agents\.fable/);
  assert.match(result.stderr, /patched runtime checksum does not match/);
});

test("an app update disables the patch and executes the new bundled runtime", (t) => {
  const { guard, bundled } = setup(t);
  writeRuntime(bundled, "bundled-new", "codex-cli 0.145.0");
  const result = spawnSync(guard, ["app-server"], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), "bundled-new:app-server");
  assert.doesNotMatch(result.stdout, /fable_subscription|agents\.fable/);
  assert.match(result.stderr, /bundled Codex runtime checksum changed/);
});

test("stock fallback scrubs every Fable control value from the bundled process", (t) => {
  const { guard, custom } = setup(t);
  fs.appendFileSync(custom, "# changed\n");
  const launchctl = path.join(path.dirname(guard), "fake-launchctl");
  const launchctlLog = path.join(path.dirname(guard), "launchctl.log");
  fs.writeFileSync(launchctl, "#!/bin/sh\nprintf '%s\\n' \"$*\" >> \"$FABLE_LAUNCHCTL_LOG\"\n", { mode: 0o755 });
  const result = spawnSync(guard, ["print-fable-env"], {
    encoding: "utf8",
    env: {
      ...process.env,
      CODEX_CLI_PATH: guard,
      CODEX_FABLE_NATIVE_TOKEN: "must-not-reach-stock",
      CODEX_FABLE_NATIVE_CONTROL_URL: "http://127.0.0.1:42117",
      FABLE_RUNTIME_GUARD_LAUNCHCTL: launchctl,
      FABLE_LAUNCHCTL_LOG: launchctlLog,
    },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), "unset|unset|unset");
  const commands = fs.readFileSync(launchctlLog, "utf8");
  assert.match(commands, /^unsetenv CODEX_CLI_PATH$/m);
  assert.match(commands, /^unsetenv CODEX_FABLE_NATIVE_TOKEN$/m);
  assert.match(commands, /^unsetenv CODEX_FABLE_NATIVE_CONTROL_URL$/m);
  assert.match(commands, /bootout gui\/\d+\/com\.local\.codex\.fable-native-provider/);
  assert.match(commands, /bootout gui\/\d+\/com\.local\.codex\.fable-native-runtime-env/);
});

test("falls back to stock Codex when the installed Fable role drifts", (t) => {
  const { guard, role } = setup(t);
  fs.appendFileSync(role, "approval_policy = \"on-request\"\n");
  const result = spawnSync(guard, ["app-server"], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), "bundled:app-server");
  assert.match(result.stderr, /agents\/fable\.toml.*checksum does not match/);
});

test("falls back to stock Codex when an installed provider module drifts", (t) => {
  const { guard, providerAsset } = setup(t);
  fs.appendFileSync(providerAsset, "export const changed = true;\n");
  const result = spawnSync(guard, ["app-server"], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), "bundled:app-server");
  assert.match(result.stderr, /fable-responses-provider\.mjs.*checksum does not match/);
});

test("falls back to stock Codex when an executable asset loses its recorded mode", (t) => {
  const { guard, role } = setup(t);
  fs.chmodSync(role, 0o600);
  const result = spawnSync(guard, ["app-server"], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), "bundled:app-server");
  assert.match(result.stderr, /agents\/fable\.toml.*mode is 600, expected 0644/);
});

test("falls back to stock Codex when the installed asset manifest drifts", (t) => {
  const { guard, assetManifest } = setup(t);
  fs.appendFileSync(assetManifest, `${"0".repeat(64)} 0644 agents/fable-model-catalog.json\n`);
  const result = spawnSync(guard, ["app-server"], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), "bundled:app-server");
  assert.match(result.stderr, /asset manifest checksum does not match/);
});

test("fails closed when no bundled fallback exists", (t) => {
  const { guard, bundled } = setup(t);
  fs.rmSync(bundled);
  const result = spawnSync(guard, ["app-server"], { encoding: "utf8" });
  assert.equal(result.status, 78);
  assert.match(result.stderr, /bundled Codex runtime is unavailable/);
});
