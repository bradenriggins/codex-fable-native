import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const checker = path.resolve("scripts/check-supervisor-status.mjs");

function run(statusPath, timeout = 1000, poll = 20) {
  const child = spawn(process.execPath, [checker, statusPath, String(timeout), String(poll)], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "fable-supervisor-status-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return path.join(directory, "status.json");
}

test("waits for the first compatible supervisor status", async (t) => {
  const statusPath = fixture(t);
  const resultPromise = run(statusPath);
  await new Promise((resolve) => setTimeout(resolve, 80));
  fs.writeFileSync(statusPath, `${JSON.stringify({
    code: "compatible_active",
    detail: "exact signed compatibility kit passed full verification",
    checked_at: new Date().toISOString(),
  })}\n`, { mode: 0o600 });
  const result = await resultPromise;
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).code, "compatible_active");
});

test("fails immediately on a terminal supervisor rejection", async (t) => {
  const statusPath = fixture(t);
  fs.writeFileSync(statusPath, `${JSON.stringify({
    code: "live_install_mismatch",
    detail: "live assets changed",
    checked_at: new Date().toISOString(),
  })}\n`, { mode: 0o600 });
  const result = await run(statusPath);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /live_install_mismatch/);
});

test("fails closed on malformed status and times out when status stays absent", async (t) => {
  const malformed = fixture(t);
  fs.writeFileSync(malformed, "not-json\n", { mode: 0o600 });
  assert.match((await run(malformed)).stderr, /not valid JSON/);

  const absent = fixture(t);
  const result = await run(absent, 100, 20);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /timed out/);
});
