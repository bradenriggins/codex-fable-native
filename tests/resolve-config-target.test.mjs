import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const resolver = path.resolve("scripts/resolve-config-target.mjs");

test("resolves an existing config symlink without replacing its identity", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fable-config-target-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const target = path.join(root, "shared.toml");
  const link = path.join(root, "config.toml");
  fs.writeFileSync(target, "[features]\n");
  fs.symlinkSync("shared.toml", link);

  const result = spawnSync(process.execPath, [resolver, link], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), fs.realpathSync(target));
  assert.equal(fs.lstatSync(link).isSymbolicLink(), true);
});

test("returns a missing regular config path and rejects a dangling symlink", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fable-config-target-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const missing = path.join(root, "config.toml");
  const normal = spawnSync(process.execPath, [resolver, missing], { encoding: "utf8" });
  assert.equal(normal.status, 0, normal.stderr);
  assert.equal(normal.stdout.trim(), missing);

  fs.symlinkSync("gone.toml", missing);
  const dangling = spawnSync(process.execPath, [resolver, missing], { encoding: "utf8" });
  assert.notEqual(dangling.status, 0);
});
