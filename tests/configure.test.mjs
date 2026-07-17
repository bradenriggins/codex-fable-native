import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const configure = path.resolve("scripts/configure.mjs");

const legacyProviderV1 = `[model_providers.fable_subscription]
name = "Fable subscription bridge"
base_url = "http://127.0.0.1:42117/v1"
wire_api = "responses"
requires_openai_auth = false
`;

const legacyProviderInFlightV2 = `[model_providers.fable_subscription]
name = "Fable subscription bridge"
base_url = "http://127.0.0.1:42117/v1"
wire_api = "responses"
requires_openai_auth = false
env_http_headers = { "X-Codex-Fable-Native-Token" = "CODEX_FABLE_NATIVE_TOKEN" }
`;

const legacyRole = `[agents.fable]
description = "Fable 5 at max effort through the signed-in Claude Max binary; read-only and Codex-tool mediated."
config_file = "./agents/fable.toml"
nickname_candidates = [ "Fable" ]
`;

function fixture(t, content) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fable-configure-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, "config.toml");
  fs.writeFileSync(file, content, { mode: 0o600 });
  return file;
}

function run(file) {
  return spawnSync(process.execPath, [configure, file], { encoding: "utf8" });
}

test("byte-preserves stock v1-disabled, v2-disabled, model, and version settings", (t) => {
  const original = `# user-owned stock config
model = "gpt-5.6-sol"
model_reasoning_effort = "xhigh"
check_for_update_on_startup = false

[features]
multi_agent = false
enable_fanout = false

[features.multi_agent_v2]
enabled = false
max_concurrent_threads_per_session = 3
hide_spawn_agent_metadata = false

[agents.default]
model = "gpt-5.6-sol"
`;
  const file = fixture(t, original);
  const before = fs.readFileSync(file);
  const result = run(file);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(fs.readFileSync(file), before);
  assert.match(result.stdout, /no changes made/);
});

test("migrates only the exact legacy v0.1 Fable sections and is idempotent", (t) => {
  const stock = `model = "gpt-5.6-sol"

[features]
multi_agent = false
enable_fanout = false

[features.multi_agent_v2]
enabled = false
max_concurrent_threads_per_session = 2
hide_spawn_agent_metadata = false

`;
  const file = fixture(t, `${stock}${legacyProviderV1}\n${legacyRole}`);
  const first = run(file);
  assert.equal(first.status, 0, first.stderr);
  const migrated = fs.readFileSync(file, "utf8");
  assert.equal(migrated, `${stock}\n`);
  assert.doesNotMatch(migrated, /fable_subscription|agents\.fable/);
  const second = run(file);
  assert.equal(second.status, 0, second.stderr);
  assert.equal(fs.readFileSync(file, "utf8"), migrated);
});

test("also migrates the exact aborted v0.2 provider variant", (t) => {
  const file = fixture(t, `${legacyProviderInFlightV2}\n${legacyRole}`);
  const result = run(file);
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(fs.readFileSync(file, "utf8"), /fable_subscription|agents\.fable/);
});

test("preserves comments outside exact legacy assignments during migration", (t) => {
  const file = fixture(
    t,
    `model = "gpt-5.6-sol"\n\n${legacyProviderV1}# legacy provider comment\n\n${legacyRole}# legacy role comment\n`,
  );
  const result = run(file);
  assert.equal(result.status, 0, result.stderr);
  const migrated = fs.readFileSync(file, "utf8");
  assert.match(migrated, /^model = "gpt-5\.6-sol"/);
  assert.match(migrated, /# legacy provider comment/);
  assert.match(migrated, /# legacy role comment/);
  assert.doesNotMatch(migrated, /^\s*\[(?:model_providers\.fable_subscription|agents\.fable)\]/m);
});

test("rejects an unrecognized provider collision without modifying the file", (t) => {
  const original = `${legacyProviderV1}extra_header = "unsafe"\n\n${legacyRole}`;
  const file = fixture(t, original);
  const result = run(file);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /unrecognized Fable configuration collision/);
  assert.equal(fs.readFileSync(file, "utf8"), original);
});

test("rejects partial, nested, and inline-table collisions without modifying the file", (t) => {
  for (const original of [
    legacyProviderV1,
    `${legacyProviderV1}\n[agents.fable.extra]\nvalue = true\n${legacyRole}`,
    `model_providers.fable_subscription = { name = "mine" }\n`,
    `[agents]\nfable = { config_file = "mine.toml" }\n`,
    `agents = { default = { model = "gpt-5.6-sol" }, fable = { config_file = "mine.toml" } }\n`,
    `model_providers = { "fable_subscription" = { name = "mine" } }\n`,
  ]) {
    const file = fixture(t, original);
    const result = run(file);
    assert.notEqual(result.status, 0, original);
    assert.match(result.stderr, /unrecognized Fable configuration collision/);
    assert.equal(fs.readFileSync(file, "utf8"), original);
  }
});

test("does not treat headers inside multiline values as collisions", (t) => {
  const original = `notice = """
[agents.fable]
[model_providers.fable_subscription]
"""
values = [
  "one",
  "[agents.fable]",
]
`;
  const file = fixture(t, original);
  const result = run(file);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.readFileSync(file, "utf8"), original);
});

test("preserves config symlink identity while migrating its target", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fable-configure-link-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const target = path.join(root, "managed.toml");
  const link = path.join(root, "config.toml");
  fs.writeFileSync(target, `${legacyProviderV1}\n${legacyRole}`, { mode: 0o600 });
  fs.symlinkSync(target, link);

  const result = run(link);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.lstatSync(link).isSymbolicLink(), true);
  assert.equal(fs.realpathSync(link), fs.realpathSync(target));
  assert.doesNotMatch(fs.readFileSync(target, "utf8"), /fable_subscription|agents\.fable/);
});

test("missing base config remains absent", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fable-configure-missing-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, "config.toml");
  const result = run(file);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.existsSync(file), false);
});
