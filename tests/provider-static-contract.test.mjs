import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  maximumArtifactBodyBytes,
  maximumArtifactDiffBytes,
  maximumControlResponseBytes,
  providerProtocolCapabilities,
  providerProtocolVersion,
} from "../provider/provider-errors.mjs";

test("Fable advertises unified exec shell semantics", () => {
  const catalog = JSON.parse(fs.readFileSync("config/fable-model-catalog.json", "utf8"));
  const fable = catalog.models.find((model) => model.slug === "fable-native");
  assert.equal(fable?.shell_type, "unified_exec");
  assert.equal(fable?.tool_mode, "direct");
});

test("provider protocol capabilities expose the exact bounded control contract", () => {
  assert.equal(providerProtocolVersion, 2);
  assert.equal(maximumArtifactBodyBytes, 12_288);
  assert.equal(maximumArtifactDiffBytes, 49_152);
  assert.equal(maximumControlResponseBytes, 262_144);
  assert.deepEqual(providerProtocolCapabilities, {
    inspect_pagination: true,
    inspect_max_limit: 5,
    artifact_detail: true,
    artifact_body_max_bytes: 12_288,
    artifact_diff_max_bytes: 49_152,
    control_response_max_bytes: 262_144,
    steering_acknowledgements: ["queued", "delivered", "read"],
    source_fresh_read: true,
  });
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

test("locally synthesized Fable parent notifications remain plaintext", () => {
  const patch = fs.readFileSync("patches/codex-0.145.0-alpha.18-native-fable.patch", "utf8");
  const notifyParent = patch.match(/\+async fn notify_parent\([\s\S]*?(?=\n\+async fn fable_target\()/)?.[0];
  assert.ok(notifyParent, "notify_parent patch block is present");
  assert.match(notifyParent, /CommunicationProtection::Plaintext/);
  assert.doesNotMatch(notifyParent, /CommunicationProtection::Encrypted/);
});
