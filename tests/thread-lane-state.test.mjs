import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createThreadLaneState } from "../provider/thread-lane-state.mjs";

function temporaryLaneState(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fable-thread-lane-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { root, stateFile: path.join(root, "threads.json") };
}

test("hash-chain cursors cannot skip input between duplicate tail items", (t) => {
  const { stateFile } = temporaryLaneState(t);
  const laneState = createThreadLaneState(stateFile);
  const repeated = { type: "message", role: "user", content: "repeat" };
  const firstBody = { input: [repeated] };
  const existing = {
    sessionId: "session-one",
    name: "lane-one",
    ...laneState.committedInput(firstBody),
  };
  const nextBody = {
    input: [
      repeated,
      { type: "message", role: "user", content: "must not be skipped" },
      repeated,
    ],
  };
  assert.deepEqual(laneState.conversationCursor(nextBody, existing), {
    inputStart: 1,
    continuity: "reused",
    resetLane: false,
  });
});

test("changed prefixes and legacy ambiguous cursors reconstruct instead of reusing", (t) => {
  const { stateFile } = temporaryLaneState(t);
  const laneState = createThreadLaneState(stateFile);
  const original = { input: [{ type: "message", role: "user", content: "original" }] };
  const committed = {
    sessionId: "session-one",
    name: "lane-one",
    ...laneState.committedInput(original),
  };
  assert.deepEqual(
    laneState.conversationCursor({ input: [{ ...original.input[0], content: "changed" }] }, committed),
    { inputStart: 0, continuity: "reconstructed", resetLane: true },
  );
  assert.deepEqual(
    laneState.conversationCursor(original, { sessionId: "legacy", name: "legacy", lastInputFingerprint: "a".repeat(64) }),
    { inputStart: 0, continuity: "reconstructed", resetLane: true },
  );
});

test("corrupt lane maps are quarantined without preventing startup", (t) => {
  const { root, stateFile } = temporaryLaneState(t);
  fs.writeFileSync(stateFile, "[]\n", { mode: 0o600 });
  const laneState = createThreadLaneState(stateFile);
  assert.deepEqual(laneState.lanes, {});
  assert.equal(fs.existsSync(stateFile), false);
  assert.equal(fs.readdirSync(root).some((entry) => entry.startsWith("threads.json.corrupt-")), true);
});
