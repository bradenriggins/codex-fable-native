import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { canonicalRequestDigest, createResponseReplay } from "../provider/response-replay.mjs";

function replayFixture(t, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fable-response-replay-"));
  const stateFile = path.join(root, "state", "responses.json");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return {
    root,
    stateFile,
    replay: createResponseReplay({ stateFile, ...options }),
  };
}

test("canonical request digests ignore object key ordering", () => {
  assert.equal(
    canonicalRequestDigest({ model: "fable-native", input: [{ b: 2, a: 1 }] }),
    canonicalRequestDigest({ input: [{ a: 1, b: 2 }], model: "fable-native" }),
  );
});

test("exact duplicates replay one durable response and conflicts never execute", async (t) => {
  const { stateFile, replay } = replayFixture(t);
  let executions = 0;
  const requestSha256 = canonicalRequestDigest({ input: ["same"] });
  const first = await replay.execute("thread:turn", requestSha256, async () => {
    executions += 1;
    return { id: "response-1", status: "completed" };
  });
  const duplicate = await replay.execute("thread:turn", requestSha256, async () => {
    executions += 1;
    return { id: "wrong", status: "completed" };
  });
  assert.equal(first.replayed, false);
  assert.equal(duplicate.replayed, true);
  assert.deepEqual(duplicate.payload, first.payload);
  assert.equal(executions, 1);
  assert.equal(fs.statSync(stateFile).mode & 0o077, 0);

  await assert.rejects(
    () => replay.execute("thread:turn", canonicalRequestDigest({ input: ["changed"] }), async () => {
      executions += 1;
      return { id: "wrong", status: "completed" };
    }),
    (error) => error.code === "response_replay_conflict" && error.status === 409,
  );
  assert.equal(executions, 1);
});

test("concurrent duplicates are single-flight", async (t) => {
  const { replay } = replayFixture(t);
  let executions = 0;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const digest = canonicalRequestDigest({ input: ["concurrent"] });
  const produce = async () => {
    executions += 1;
    await gate;
    return { id: "single-flight", status: "completed" };
  };
  const first = replay.execute("thread:concurrent", digest, produce);
  const second = replay.execute("thread:concurrent", digest, produce);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(executions, 1);
  release();
  const results = await Promise.all([first, second]);
  assert.deepEqual(results[0].payload, results[1].payload);
  assert.deepEqual(results.map((result) => result.replayed), [false, true]);
});

test("only the producer consumer receives the live-start callback", async (t) => {
  const { replay } = replayFixture(t);
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const digest = canonicalRequestDigest({ input: ["live start"] });
  const starts = [];
  const produce = async () => {
    await gate;
    return { id: "live-start", status: "completed" };
  };

  const leader = replay.execute("thread:live-start", digest, produce, {
    onProducerStart: () => starts.push("leader"),
  });
  const follower = replay.execute("thread:live-start", digest, produce, {
    onProducerStart: () => starts.push("follower"),
  });
  assert.deepEqual(starts, ["leader"]);
  release();
  await Promise.all([leader, follower]);

  const replayed = await replay.execute("thread:live-start", digest, produce, {
    onProducerStart: () => starts.push("replay"),
  });
  assert.equal(replayed.replayed, true);
  assert.deepEqual(starts, ["leader"]);
});

test("leader cancellation releases only its consumer while a follower completes", async (t) => {
  const { replay } = replayFixture(t);
  const leaderController = new AbortController();
  const followerController = new AbortController();
  const leaderReason = new Error("leader disconnected");
  let executions = 0;
  let producerSignal;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const digest = canonicalRequestDigest({ input: ["leader cancellation"] });
  const produce = async (signal) => {
    executions += 1;
    producerSignal = signal;
    await gate;
    return { id: "follower-completed", status: "completed" };
  };

  const leader = replay.execute("thread:leader-cancelled", digest, produce, {
    signal: leaderController.signal,
  });
  const follower = replay.execute("thread:leader-cancelled", digest, produce, {
    signal: followerController.signal,
  });
  leaderController.abort(leaderReason);

  await assert.rejects(leader, (error) => error === leaderReason);
  assert.equal(producerSignal.aborted, false);
  assert.equal(executions, 1);
  release();
  const result = await follower;
  assert.equal(result.payload.id, "follower-completed");
  assert.equal(result.replayed, true);
});

test("follower cancellation releases only its consumer while the leader completes", async (t) => {
  const { replay } = replayFixture(t);
  const leaderController = new AbortController();
  const followerController = new AbortController();
  const followerReason = new Error("follower disconnected");
  let executions = 0;
  let producerSignal;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const digest = canonicalRequestDigest({ input: ["follower cancellation"] });
  const produce = async (signal) => {
    executions += 1;
    producerSignal = signal;
    await gate;
    return { id: "leader-completed", status: "completed" };
  };

  const leader = replay.execute("thread:follower-cancelled", digest, produce, {
    signal: leaderController.signal,
  });
  const follower = replay.execute("thread:follower-cancelled", digest, produce, {
    signal: followerController.signal,
  });
  followerController.abort(followerReason);

  await assert.rejects(follower, (error) => error === followerReason);
  assert.equal(producerSignal.aborted, false);
  assert.equal(executions, 1);
  release();
  const result = await leader;
  assert.equal(result.payload.id, "leader-completed");
  assert.equal(result.replayed, false);
});

test("the last disconnected consumer aborts one shared producer", async (t) => {
  const { replay } = replayFixture(t);
  const leaderController = new AbortController();
  const followerController = new AbortController();
  const leaderReason = new Error("leader disconnected");
  const followerReason = new Error("follower disconnected");
  let executions = 0;
  let producerAborts = 0;
  let producerStarted;
  const started = new Promise((resolve) => { producerStarted = resolve; });
  const digest = canonicalRequestDigest({ input: ["all consumers cancel"] });
  const produce = (signal) => new Promise((resolve, reject) => {
    executions += 1;
    signal.addEventListener("abort", () => {
      producerAborts += 1;
      reject(signal.reason);
    }, { once: true });
    producerStarted();
  });

  const leader = replay.execute("thread:all-cancelled", digest, produce, {
    signal: leaderController.signal,
  });
  const follower = replay.execute("thread:all-cancelled", digest, produce, {
    signal: followerController.signal,
  });
  await started;
  leaderController.abort(leaderReason);
  await assert.rejects(leader, (error) => error === leaderReason);
  assert.equal(producerAborts, 0);

  followerController.abort(followerReason);
  await assert.rejects(follower, (error) => error === followerReason);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(executions, 1);
  assert.equal(producerAborts, 1);
});

test("shared producer consumers are bounded", async (t) => {
  const { replay } = replayFixture(t, { maximumConsumersPerExecution: 2 });
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const digest = canonicalRequestDigest({ input: ["bounded consumers"] });
  const produce = async () => {
    await gate;
    return { id: "bounded", status: "completed" };
  };
  const first = replay.execute("thread:bounded-consumers", digest, produce);
  const second = replay.execute("thread:bounded-consumers", digest, produce);
  await assert.rejects(
    () => replay.execute("thread:bounded-consumers", digest, produce),
    (error) => error.code === "response_replay_consumer_capacity" && error.status === 503 && error.retryable,
  );
  release();
  await Promise.all([first, second]);
});

test("completed responses replay after restart", async (t) => {
  const { stateFile, replay } = replayFixture(t);
  const digest = canonicalRequestDigest({ input: ["restart"] });
  await replay.execute("thread:restart", digest, async () => ({ id: "persisted", status: "completed" }));
  const restarted = createResponseReplay({ stateFile });
  let executions = 0;
  const result = await restarted.execute("thread:restart", digest, async () => {
    executions += 1;
    return { id: "wrong", status: "completed" };
  });
  assert.equal(result.replayed, true);
  assert.equal(result.payload.id, "persisted");
  assert.equal(executions, 0);
});

test("expiry evicts payloads to durable tombstones and frees bounded replay slots", async (t) => {
  let current = Date.parse("2026-07-17T00:00:00.000Z");
  const { stateFile, replay } = replayFixture(t, {
    replayTtlMs: 100,
    tombstoneTtlMs: 10_000,
    maximumCompletedEntries: 1,
    now: () => current,
  });
  const firstDigest = canonicalRequestDigest({ input: ["first"] });
  await replay.execute("thread:first", firstDigest, async () => ({ id: "first", status: "completed" }));
  current += 101;
  await assert.rejects(
    () => replay.execute("thread:first", firstDigest, async () => ({ id: "wrong" })),
    (error) => error.code === "response_replay_expired",
  );
  const secondDigest = canonicalRequestDigest({ input: ["second"] });
  await replay.execute("thread:second", secondDigest, async () => ({ id: "second", status: "completed" }));
  const durable = JSON.parse(fs.readFileSync(stateFile, "utf8"));
  const expired = durable.entries.find((entry) => entry.identity === "thread:first");
  assert.equal(expired.state, "expired");
  assert.equal(Object.hasOwn(expired, "payload"), false);
});

test("capacity pressure admits new work and evicted retries never re-execute", async (t) => {
  const { stateFile, replay } = replayFixture(t, {
    maximumCompletedEntries: 1,
    maximumTombstones: 4,
  });
  let executions = 0;
  const firstDigest = canonicalRequestDigest({ input: ["capacity-first"] });
  const secondDigest = canonicalRequestDigest({ input: ["capacity-second"] });
  await replay.execute("thread:capacity-first", firstDigest, async () => {
    executions += 1;
    return { id: "first", status: "completed" };
  });
  await replay.execute("thread:capacity-second", secondDigest, async () => {
    executions += 1;
    return { id: "second", status: "completed" };
  });
  assert.equal(executions, 2);
  await assert.rejects(
    () => replay.execute("thread:capacity-first", firstDigest, async () => {
      executions += 1;
      return { id: "must-not-run" };
    }),
    (error) => error.code === "response_replay_unavailable" && error.status === 507,
  );
  assert.equal(executions, 2);
  const durable = JSON.parse(fs.readFileSync(stateFile, "utf8"));
  assert.equal(durable.entries.find((entry) => entry.identity === "thread:capacity-first").reason, "entry_capacity_eviction");
});

test("corrupt durable replay state fails closed", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fable-response-replay-corrupt-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const stateFile = path.join(root, "responses.json");
  fs.writeFileSync(stateFile, "{not-json\n", { mode: 0o600 });
  assert.throws(
    () => createResponseReplay({ stateFile }),
    (error) => error.code === "response_replay_corrupt" && error.status === 503,
  );
});
