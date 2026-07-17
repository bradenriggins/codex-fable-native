import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

test("Fable advertises unified exec shell semantics", () => {
  const catalog = JSON.parse(fs.readFileSync("config/fable-model-catalog.json", "utf8"));
  const fable = catalog.models.find((model) => model.slug === "fable-native");
  assert.equal(fable?.shell_type, "unified_exec");
  assert.equal(fable?.tool_mode, "direct");
});

test("provider modules stay below the focused-module line budget", () => {
  const modules = fs.readdirSync("provider")
    .filter((name) => name.endsWith(".mjs"))
    .map((name) => path.join("provider", name));
  for (const modulePath of modules) {
    const lines = fs.readFileSync(modulePath, "utf8").split("\n").length - 1;
    assert.ok(lines < 800, `${modulePath} has ${lines} lines`);
  }
});

test("installer stages and attests every provider runtime file", () => {
  const installer = fs.readFileSync("scripts/install.sh", "utf8");
  const declared = installer.match(/provider_files="\n([\s\S]*?)\n"/)?.[1]
    .split("\n")
    .filter(Boolean)
    .sort();
  const actual = fs.readdirSync("provider").sort();
  assert.deepEqual(declared, actual);
  assert.match(installer, /record_asset "\$stage_home\/agents\/fable\.toml" 0644 agents\/fable\.toml/);
  assert.match(installer, /record_asset "\$stage_home\/agents\/fable-model-catalog\.json" 0644 agents\/fable-model-catalog\.json/);
  assert.match(installer, /record_asset "\$stage_provider\/provider\/\$provider_file" "\$provider_mode"/);
  assert.match(installer, /record_asset "\$stage_provider\/bin\/activate-runtime-env\.sh" 0755/);
});
