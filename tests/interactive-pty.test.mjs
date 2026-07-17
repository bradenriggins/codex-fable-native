import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";

const root = path.resolve(import.meta.dirname, "..");
const runner = path.join(root, "provider", "interactive-pty.exp");

test("submits a multiline prompt separately after the paste settles", () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "fable-pty-"));
  const promptFile = path.join(temp, "prompt.txt");
  const captureFile = path.join(temp, "capture.json");
  const fakeCli = path.join(temp, "fake-cli.mjs");
  const prompt = Array.from({ length: 40 }, (_, index) => `line ${index}`).join("\n");

  fs.writeFileSync(promptFile, prompt);
  fs.writeFileSync(
    fakeCli,
    `import fs from "node:fs";
process.stdin.setRawMode(true);
process.stdin.resume();
process.stdout.write("ready\\n$");
let bytes = Buffer.alloc(0);
let firstAt = null;
let rendered = false;
process.stdin.on("data", (chunk) => {
  if (firstAt === null) firstAt = Date.now();
  bytes = Buffer.concat([bytes, chunk]);
  if (!rendered && bytes.includes(Buffer.from("\\u001b[201~"))) {
    rendered = true;
    setTimeout(() => process.stdout.write("[Pasted text #1 +40 lines]"), 300);
  }
  const submitAt = bytes.indexOf(13) >= 0 ? Date.now() : null;
  if (submitAt === null) return;
  const input = bytes.subarray(0, bytes.indexOf(13)).toString("utf8");
  fs.writeFileSync(process.env.CAPTURE_FILE, JSON.stringify({
    input,
    delayMs: submitAt - firstAt,
  }));
  process.exit(0);
});
`,
  );

  const result = spawnSync("/usr/bin/expect", ["-f", runner, "--", process.execPath, fakeCli], {
    env: { ...process.env, FABLE_PROMPT_FILE: promptFile, CAPTURE_FILE: captureFile },
    encoding: "utf8",
    timeout: 5000,
  });

  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.equal(fs.existsSync(promptFile), false);
  const capture = JSON.parse(fs.readFileSync(captureFile, "utf8"));
  assert.equal(capture.input, `\u001b[200~${prompt}\u001b[201~`);
  assert.ok(capture.delayMs >= 500, `submit delay was only ${capture.delayMs}ms`);
});
