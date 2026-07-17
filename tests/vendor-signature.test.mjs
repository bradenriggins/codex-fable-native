import assert from "node:assert/strict";
import test from "node:test";
import { parseCodesignDetails } from "../scripts/check-vendor-signature.mjs";

test("parses pinned identifier, Team ID, and Developer ID authority", () => {
  const parsed = parseCodesignDetails(`Executable=/Applications/ChatGPT.app/Contents/MacOS/ChatGPT
Identifier=com.openai.codex
Authority=Developer ID Application: OpenAI OpCo, LLC (2DC432GLL2)
Authority=Developer ID Certification Authority
TeamIdentifier=2DC432GLL2
`);
  assert.equal(parsed.identifier, "com.openai.codex");
  assert.equal(parsed.teamId, "2DC432GLL2");
  assert.deepEqual(parsed.authorities, [
    "Developer ID Application: OpenAI OpCo, LLC (2DC432GLL2)",
    "Developer ID Certification Authority",
  ]);
});

test("does not infer identity from a misleading authority line", () => {
  const parsed = parseCodesignDetails(`Identifier=evil.example
Authority=Developer ID Application: OpenAI OpCo, LLC (2DC432GLL2)
TeamIdentifier=ATTACKER00
`);
  assert.notEqual(parsed.identifier, "com.openai.codex");
  assert.notEqual(parsed.teamId, "2DC432GLL2");
});
