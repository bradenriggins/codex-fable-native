import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const installer = path.resolve("scripts/install.sh");

function shellQuote(value) {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

test("rollback attempts every step, reports failures, and preserves the install error", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fable-install-rollback-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const source = fs.readFileSync(installer, "utf8");
  const start = source.indexOf("restore_item() {");
  const end = source.indexOf("trap rollback EXIT");
  assert.notEqual(start, -1, "installer must define restore_item");
  assert.notEqual(end, -1, "installer must define rollback before installing its trap");

  const launchctlLog = path.join(root, "launchctl.log");
  const fakeLaunchctl = path.join(root, "launchctl");
  fs.writeFileSync(
    fakeLaunchctl,
    `#!/bin/sh\nprintf '%s\\n' "$*" >> "$ROLLBACK_LOG"\ncase "$1 $2" in\n  "bootout gui/501/provider") exit 9 ;;\n  "setenv CODEX_FABLE_NATIVE_TOKEN") exit 8 ;;\nesac\nexit 0\n`,
    { mode: 0o755 },
  );

  const codexHome = path.join(root, "codex-home");
  const providerRoot = path.join(codexHome, "fable-native-provider");
  const launchAgents = path.join(root, "LaunchAgents");
  const stage = path.join(root, "stage");
  const backup = path.join(stage, "backup");
  const customRuntime = path.join(codexHome, "bin", "custom-runtime");
  const guard = path.join(codexHome, "bin", "guard");
  const providerPlist = path.join(launchAgents, "provider.plist");
  const runtimePlist = path.join(launchAgents, "runtime.plist");

  fs.mkdirSync(path.join(codexHome, "config.toml"), { recursive: true });
  fs.mkdirSync(path.dirname(customRuntime), { recursive: true });
  fs.mkdirSync(path.join(codexHome, "agents"), { recursive: true });
  fs.mkdirSync(path.join(providerRoot, "provider"), { recursive: true });
  fs.mkdirSync(path.join(providerRoot, "bin"), { recursive: true });
  fs.mkdirSync(launchAgents, { recursive: true });
  fs.mkdirSync(backup, { recursive: true });
  fs.writeFileSync(path.join(backup, "custom-runtime"), "prior runtime\n");
  fs.writeFileSync(path.join(backup, "custom-runtime.present"), "");
  fs.writeFileSync(path.join(backup, "provider.plist"), "prior provider plist\n");
  fs.writeFileSync(path.join(backup, "provider.plist.present"), "");
  fs.writeFileSync(path.join(backup, "runtime.plist"), "prior runtime plist\n");
  fs.writeFileSync(path.join(backup, "runtime.plist.present"), "");

  const rollbackSource = source
    .slice(start, end)
    .replaceAll("/bin/launchctl", shellQuote(fakeLaunchctl));
  const harness = path.join(root, "rollback-harness.sh");
  fs.writeFileSync(
    harness,
    `#!/bin/sh\nset -eu\nexport ROLLBACK_LOG=${shellQuote(launchctlLog)}\nstage=${shellQuote(stage)}\nbackup=${shellQuote(backup)}\ncodex_home=${shellQuote(codexHome)}\nconfig_target=${shellQuote(path.join(codexHome, "config.toml"))}\ncustom_runtime=${shellQuote(customRuntime)}\nguard=${shellQuote(guard)}\nprovider_root=${shellQuote(providerRoot)}\nprovider_plist=${shellQuote(providerPlist)}\nruntime_plist=${shellQuote(runtimePlist)}\nprovider_files=\nprovider_label=provider\nruntime_label=runtime\nprovider_was_loaded=1\nruntime_was_loaded=1\nuid=501\nprevious_cli=/prior/guard\nprevious_token=prior-token\nprevious_control_url=\n${rollbackSource}\ntrap rollback EXIT\nexit 37\n`,
    { mode: 0o755 },
  );

  const result = spawnSync("/bin/sh", [harness], { encoding: "utf8" });
  assert.equal(result.status, 37, result.stderr);
  assert.match(result.stderr, /Rollback encountered 3 failure\(s\)/);
  assert.match(result.stderr, /restore config\.toml.*exit 1/);
  assert.match(result.stderr, /stop provider LaunchAgent.*exit 9/);
  assert.match(result.stderr, /restore CODEX_FABLE_NATIVE_TOKEN.*exit 8/);
  assert.equal(fs.readFileSync(customRuntime, "utf8"), "prior runtime\n");
  assert.equal(fs.readFileSync(providerPlist, "utf8"), "prior provider plist\n");
  assert.equal(fs.readFileSync(runtimePlist, "utf8"), "prior runtime plist\n");

  const launchctlCalls = fs.readFileSync(launchctlLog, "utf8");
  assert.match(launchctlCalls, /bootout gui\/501\/provider/);
  assert.match(launchctlCalls, /bootout gui\/501\/runtime/);
  assert.match(launchctlCalls, /bootstrap gui\/501 .*provider\.plist/);
  assert.match(launchctlCalls, /bootstrap gui\/501 .*runtime\.plist/);
  assert.match(launchctlCalls, /setenv CODEX_CLI_PATH \/prior\/guard/);
  assert.match(launchctlCalls, /setenv CODEX_FABLE_NATIVE_TOKEN prior-token/);
  assert.match(launchctlCalls, /unsetenv CODEX_FABLE_NATIVE_CONTROL_URL/);
});

test("rollback restores the exact pre-migration base config bytes", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fable-config-rollback-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const source = fs.readFileSync(installer, "utf8");
  const start = source.indexOf("restore_item() {");
  const end = source.indexOf("trap rollback EXIT");
  const fakeLaunchctl = path.join(root, "launchctl");
  fs.writeFileSync(fakeLaunchctl, "#!/bin/sh\nexit 0\n", { mode: 0o755 });

  const codexHome = path.join(root, "codex-home");
  const providerRoot = path.join(codexHome, "fable-native-provider");
  const stage = path.join(root, "stage");
  const backup = path.join(stage, "backup");
  const configTarget = path.join(codexHome, "managed-config.toml");
  const original = Buffer.from(
    'model = "gpt-5.6-sol"\n\n[features.multi_agent_v2]\nenabled = false\nhide_spawn_agent_metadata = false\n',
  );
  fs.mkdirSync(path.join(providerRoot, "provider"), { recursive: true });
  fs.mkdirSync(path.join(providerRoot, "bin"), { recursive: true });
  fs.mkdirSync(path.join(codexHome, "agents"), { recursive: true });
  fs.mkdirSync(backup, { recursive: true });
  fs.writeFileSync(configTarget, "migrated live config\n");
  fs.writeFileSync(path.join(backup, "config.toml"), original);
  fs.writeFileSync(path.join(backup, "config.toml.present"), "");

  const rollbackSource = source
    .slice(start, end)
    .replaceAll("/bin/launchctl", shellQuote(fakeLaunchctl));
  const harness = path.join(root, "config-rollback-harness.sh");
  fs.writeFileSync(
    harness,
    `#!/bin/sh
set -eu
stage=${shellQuote(stage)}
backup=${shellQuote(backup)}
codex_home=${shellQuote(codexHome)}
config_target=${shellQuote(configTarget)}
custom_runtime=${shellQuote(path.join(codexHome, "bin", "custom"))}
guard=${shellQuote(path.join(codexHome, "bin", "guard"))}
provider_root=${shellQuote(providerRoot)}
provider_plist=${shellQuote(path.join(root, "provider.plist"))}
runtime_plist=${shellQuote(path.join(root, "runtime.plist"))}
provider_files=
provider_label=provider
runtime_label=runtime
provider_was_loaded=0
runtime_was_loaded=0
uid=501
previous_cli=
previous_token=
previous_control_url=
${rollbackSource}
trap rollback EXIT
exit 23
`,
    { mode: 0o755 },
  );

  const result = spawnSync("/bin/sh", [harness], { encoding: "utf8" });
  assert.equal(result.status, 23, result.stderr);
  assert.deepEqual(fs.readFileSync(configTarget), original);
  assert.match(result.stderr, /prior Codex files, LaunchAgents, and environment were restored/);
});
