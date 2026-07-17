import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import test from "node:test";

const checker = path.resolve("scripts/check-process.mjs");
const runtime = "/Users/example/.codex/bin/codex-fable-runtime";
const bundled = "/Applications/ChatGPT.app/Contents/Resources/codex";

function check(input) {
  return spawnSync(process.execPath, [checker, runtime, bundled], { input, encoding: "utf8" });
}

test("accepts exactly one anchored patched app-server process", () => {
  const result = check(`100 ${runtime} app-server\n200 /bin/zsh unrelated\n`);
  assert.equal(result.status, 0, result.stderr);
});

test("accepts Desktop config overrides before the app-server argument", () => {
  const result = check(`100 ${runtime} -c features.code_mode_host=true app-server --analytics-default-enabled\n`);
  assert.equal(result.status, 0, result.stderr);
});

test("does not self-match a grep-like checker command", () => {
  const result = check(`100 /usr/bin/grep ${runtime} app-server\n`);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /found 0/);
});

test("rejects ambiguous duplicate runtime processes", () => {
  const result = check(`100 ${runtime} app-server\n101 ${runtime} app-server --duplicate\n`);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /found 2 expected and 0 unexpected/);
});

test("rejects simultaneous patched and stock app-server processes", () => {
  const result = check(
    `100 ${runtime} app-server\n101 ${bundled} app-server\n`,
  );
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /found 1 expected and 1 unexpected/);
  assert.match(result.stderr, /101 .*\/codex app-server/);
});

test("rejects a conflicting installed Fable Desktop runtime but allows unrelated Codex servers", () => {
  const result = check(
    `100 ${runtime} app-server\n101 /Users/example/.codex/bin/codex-fable-runtime-0.143.0 app-server --flag\n102 /opt/homebrew/bin/codex app-server\n`,
  );
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /found 1 expected and 1 unexpected/);
  assert.match(result.stderr, /101 .*codex-fable-runtime-0\.143\.0 app-server --flag/);
});
