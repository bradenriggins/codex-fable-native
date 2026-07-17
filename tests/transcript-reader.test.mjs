import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createTranscriptReader } from "../provider/transcript-reader.mjs";

function record(text, model = "claude-fable-5") {
  return JSON.stringify({
    type: "assistant",
    message: {
      role: "assistant",
      model,
      usage: { input_tokens: 2, output_tokens: 3 },
      content: [{ type: "text", text }],
    },
  });
}

function extractEnvelope(text, requestId) {
  const match = text.match(new RegExp(
    `FABLE_NATIVE_RESPONSE_BEGIN:${requestId}\\n(\\{[^\\n]+\\})\\nFABLE_NATIVE_RESPONSE_END:${requestId}`,
  ));
  return match ? JSON.parse(match[1]) : null;
}

test("transcript polling reads bounded tails and follows incremental appends", { timeout: 5_000 }, async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fable-transcript-reader-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const project = path.join(root, "project");
  fs.mkdirSync(project, { recursive: true });
  const sessionId = "session-bounded";
  const requestId = "11111111-1111-4111-8111-111111111111";
  const transcript = path.join(project, `${sessionId}.jsonl`);
  fs.writeFileSync(
    transcript,
    `${Array.from({ length: 100 }, (_, index) => record(`old response ${index}`)).join("\n")}\n${record("FABLE_NATIVE_RESPONSE_END:33333333-3333-4333-8333-333333333333")}\n`,
    { mode: 0o600 },
  );
  const reader = createTranscriptReader({
    claudeProjectsRoot: root,
    extractEnvelope,
    resolvedModel: "claude-fable-5",
    timeoutMs: 2_000,
    maximumTranscriptBytes: 1_024,
  });
  const waiting = reader.waitForTranscriptResult(sessionId, requestId, new Set(), null);
  await new Promise((resolve) => setTimeout(resolve, 300));
  const envelopeText = `FABLE_NATIVE_RESPONSE_BEGIN:${requestId}\n${JSON.stringify({ kind: "final", text: "bounded" })}\nFABLE_NATIVE_RESPONSE_END:${requestId}`;
  fs.appendFileSync(transcript, `${record(envelopeText)}\n`, { mode: 0o600 });
  const result = await waiting;
  assert.deepEqual(result.envelope, { kind: "final", text: "bounded" });
  assert.deepEqual(result.tokenUsage, { input_tokens: 2, output_tokens: 3, total_tokens: 5 });
});

test("transcript timeout is typed and retryable", { timeout: 3_000 }, async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fable-transcript-timeout-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const reader = createTranscriptReader({
    claudeProjectsRoot: root,
    extractEnvelope,
    resolvedModel: "claude-fable-5",
    timeoutMs: 20,
  });
  await assert.rejects(
    () => reader.waitForTranscriptResult("missing", "22222222-2222-4222-8222-222222222222", new Set(), null),
    (error) => error.code === "provider_timeout" && error.status === 504 && error.retryable,
  );
});

test("transcript reader contains no synchronous full-file polling APIs", () => {
  const source = fs.readFileSync(path.resolve("provider/transcript-reader.mjs"), "utf8");
  assert.doesNotMatch(source, /readFileSync|readdirSync|existsSync/);
});
