import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const checkConfig = path.resolve("scripts/check-config.mjs");

function setup(t, configText = "") {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fable-check-config-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const config = path.join(root, "config.toml");
  fs.mkdirSync(path.join(root, "agents"));
  fs.copyFileSync(path.resolve("config/fable.toml"), path.join(root, "agents/fable.toml"));
  fs.copyFileSync(
    path.resolve("config/fable-model-catalog.json"),
    path.join(root, "agents/fable-model-catalog.json"),
  );
  fs.writeFileSync(config, configText, { mode: 0o600 });
  return config;
}

function run(config) {
  return spawnSync(process.execPath, [checkConfig, config], { encoding: "utf8" });
}

test("accepts disabled stock agents and explicit gpt-5.6-sol without changing them", (t) => {
  const original = `model = "gpt-5.6-sol"
model_reasoning_effort = "xhigh"

[features]
multi_agent = false
enable_fanout = false

[features.multi_agent_v2]
enabled = false
hide_spawn_agent_metadata = false
`;
  const config = setup(t, original);
  const before = fs.readFileSync(config);
  const checked = run(config);
  assert.equal(checked.status, 0, checked.stderr);
  assert.deepEqual(fs.readFileSync(config), before);
});

test("rejects every persistent Fable provider or role collision", (t) => {
  for (const text of [
    `[model_providers.fable_subscription]\nname = "mine"\n`,
    `[agents.fable]\nconfig_file = "mine.toml"\n`,
    `[agents.fable.extra]\nvalue = true\n`,
    `model_providers.fable_subscription = { name = "mine" }\n`,
    `[agents]\nfable = { config_file = "mine.toml" }\n`,
    `agents = { default = { model = "gpt-5.6-sol" }, fable = { config_file = "mine.toml" } }\n`,
    `model_providers = { "fable_subscription" = { name = "mine" } }\n`,
  ]) {
    const config = setup(t, text);
    const checked = run(config);
    assert.notEqual(checked.status, 0, text);
    assert.match(checked.stderr, /base config must not persist/);
  }
});

test("rejects role drift that would expose the control token", (t) => {
  const config = setup(t);
  const role = path.join(path.dirname(config), "agents/fable.toml");
  fs.writeFileSync(
    role,
    fs.readFileSync(role, "utf8").replace("ignore_default_excludes = false", "ignore_default_excludes = true"),
  );
  const checked = run(config);
  assert.notEqual(checked.status, 0);
  assert.match(checked.stderr, /ignore_default_excludes = false/);
});

test("cannot be satisfied or rejected by fake tables embedded in multiline strings", (t) => {
  const config = setup(t, `payload = """
[model_providers.fable_subscription]
[agents.fable]
"""
`);
  const checked = run(config);
  assert.equal(checked.status, 0, checked.stderr);
});

test("resolves role assets relative to CODEX_HOME when config.toml is a symlink", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fable-check-config-link-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const codexHome = path.join(root, "codex-home");
  const external = path.join(root, "dotfiles");
  fs.mkdirSync(path.join(codexHome, "agents"), { recursive: true });
  fs.mkdirSync(external, { recursive: true });
  fs.copyFileSync(path.resolve("config/fable.toml"), path.join(codexHome, "agents/fable.toml"));
  fs.copyFileSync(
    path.resolve("config/fable-model-catalog.json"),
    path.join(codexHome, "agents/fable-model-catalog.json"),
  );
  const target = path.join(external, "config.toml");
  fs.writeFileSync(target, `model = "gpt-5.6-sol"\n`);
  const link = path.join(codexHome, "config.toml");
  fs.symlinkSync(target, link);

  const checked = run(link);
  assert.equal(checked.status, 0, checked.stderr);
  assert.equal(fs.lstatSync(link).isSymbolicLink(), true);
});

test("accepts an absent base config while still attesting installed Fable assets", (t) => {
  const config = setup(t);
  fs.rmSync(config);
  const checked = run(config);
  assert.equal(checked.status, 0, checked.stderr);
  assert.equal(fs.existsSync(config), false);
});
