import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { CollaborationState } from "../provider/collaboration-state.mjs";

function temporaryState(t, options) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fable-collaboration-state-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { root, state: new CollaborationState(root, options) };
}

let operationSequence = 0;

function operationId(prefix = "test") {
  operationSequence += 1;
  return `${prefix}-${operationSequence}`;
}

async function registeredState(t, threadId) {
  const value = temporaryState(t);
  await value.state.register(threadId, `task for ${threadId}`, operationId("register"));
  return value;
}

test("serializes concurrent per-thread writes and persists private state", async (t) => {
  const threadId = "thread-concurrent";
  const { root, state } = await registeredState(t, threadId);
  await Promise.all(
    Array.from({ length: 30 }, (_, index) =>
      state.checkpoint(
        threadId,
        { phase: `phase-${index}`, summary: `checkpoint ${index}` },
        operationId("checkpoint"),
      ),
    ),
  );

  let cursor = 0;
  let checkpointCount = 0;
  do {
    const page = await state.inspect(threadId, { cursor, limit: 5 });
    checkpointCount += page.activity.checkpoints.length;
    cursor = page.pagination.next_cursor;
  } while (cursor !== null);
  assert.equal(checkpointCount, 30);
  const file = path.join(root, threadId, "thread.json");
  assert.equal(fs.statSync(file).mode & 0o077, 0);
});

test("steering exposes distinct queued, delivered, and read acknowledgements", async (t) => {
  const threadId = "thread-steering";
  const { state } = await registeredState(t, threadId);
  const queued = await state.queueSteering(
    threadId,
    "message-1",
    "Inspect the exact source hash",
    operationId("steering"),
  );
  assert.equal(queued.delivery_state, "pending");
  assert.equal(queued.delivered_at, null);
  assert.equal(queued.read_at, null);

  const delivered = await state.steeringDelivery(
    threadId,
    "message-1",
    "delivered",
    null,
    operationId("delivery"),
  );
  assert.equal(delivered.delivery_state, "delivered");
  assert.ok(delivered.delivered_at);
  assert.equal((await state.pendingInputs(threadId)).steering.length, 1);

  await state.markSteeringRead(threadId, ["message-1"]);
  const inspected = await state.inspect(threadId);
  assert.ok(inspected.steering[0].read_at);
  assert.equal((await state.pendingInputs(threadId)).steering.length, 0);
});

test("source pins, findings, dispositions, and artifacts remain durable", async (t) => {
  const threadId = "thread-ledger";
  const { state } = await registeredState(t, threadId);
  await state.trackSources(threadId, {
    action: "pin",
    snapshots: [{ path: "/repo/README.md", state: "present", size: 10, sha256: "a".repeat(64), environment_id: "local" }],
    operation_id: operationId("sources"),
  });
  const checked = await state.trackSources(threadId, {
    action: "check",
    snapshots: [{ path: "/repo/README.md", state: "present", size: 11, sha256: "b".repeat(64), environment_id: "local" }],
    operation_id: operationId("sources"),
  });
  assert.equal(checked.drift.length, 1);

  const finding = await state.reportFinding(threadId, {
    severity: "p1",
    title: "Hash drift",
    summary: "The reviewed source changed.",
    file: "/repo/README.md",
    line: 1,
    evidence: "Expected a, observed b.",
    confidence: 99,
    operation_id: operationId("finding"),
  });
  const disposition = await state.dispositionFinding(threadId, {
    finding_id: finding.finding_id,
    disposition: "needs_proof",
    note: "Re-read the current file.",
    operation_id: operationId("disposition"),
  });
  assert.equal((await state.pendingInputs(threadId)).dispositions.length, 1);
  await state.markDispositionsRead(threadId, [disposition.revision_id]);

  const artifactInput = {
    kind: "inline_comment",
    title: "Pin the current hash",
    file: "/repo/README.md",
    start_line: 1,
    body: "Record the reviewed commit and digest.",
    base_source_sha256: "a".repeat(64),
    current_source: {
      path: "/repo/README.md",
      state: "present",
      size: 11,
      sha256: "b".repeat(64),
      environment_id: "local",
    },
  };
  await assert.rejects(
    () => state.proposeArtifact(threadId, { ...artifactInput, operation_id: operationId("artifact-drift") }),
    (error) => (
      error.code === "artifact_source_drift"
      && error.evidence.expected.sha256 === "a".repeat(64)
      && error.evidence.actual.sha256 === "b".repeat(64)
    ),
  );
  await state.trackSources(threadId, {
    action: "refresh",
    snapshots: [{ path: "/repo/README.md", state: "present", size: 11, sha256: "b".repeat(64), environment_id: "local" }],
    operation_id: operationId("sources-refresh"),
  });
  const artifact = await state.proposeArtifact(threadId, {
    ...artifactInput,
    base_source_sha256: "b".repeat(64),
    current_source: {
      ...artifactInput.current_source,
      sha256: "b".repeat(64),
    },
    operation_id: operationId("artifact"),
  });
  const inspected = await state.inspect(threadId);
  assert.equal(inspected.findings[0].severity, "P1");
  assert.ok(inspected.dispositions[0].read_at);
  assert.equal(inspected.artifacts[0].artifact_id, artifact.artifact_id);
  assert.match(inspected.artifacts[0].body_sha256, /^[a-f0-9]{64}$/);
  assert.equal(inspected.artifacts[0].base_source_sha256, "b".repeat(64));
  assert.equal(inspected.source_drift.length, 0);
  const artifactDetail = await state.artifact(threadId, artifact.artifact_id);
  assert.equal(artifactDetail.artifact_id, artifact.artifact_id);
  assert.equal(artifactDetail.body, artifactInput.body);
  assert.equal(artifactDetail.diff, null);
  await assert.rejects(
    () => state.artifact(threadId, "missing-artifact"),
    (error) => error.code === "artifact_not_found" && error.status === 404,
  );
});

test("corrupt durable state is surfaced instead of silently discarded", async (t) => {
  const { root, state } = temporaryState(t);
  const threadId = "thread-corrupt";
  const directory = path.join(root, threadId);
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, "thread.json"), "{not-json", { mode: 0o600 });
  await assert.rejects(() => state.inspect(threadId), /state is unreadable/);
});

test("only register creates a thread and missing threads return typed not-found errors", async (t) => {
  const { root, state } = temporaryState(t);
  const threadId = "thread-missing";

  await assert.rejects(
    () => state.inspect(threadId),
    (error) => error.code === "thread_not_found" && error.status === 404,
  );
  await assert.rejects(
    () => state.checkpoint(threadId, { phase: "review", summary: "missing" }, operationId()),
    (error) => error.code === "thread_not_found" && error.status === 404,
  );
  assert.equal(fs.existsSync(path.join(root, threadId, "thread.json")), false);

  const registered = await state.register(threadId, "explicit registration", operationId("register"));
  assert.equal(registered.thread_id, threadId);
  assert.equal(fs.existsSync(path.join(root, threadId, "thread.json")), true);
});

test("operation ids make mutations durable and conflict on payload reuse", async (t) => {
  const threadId = "thread-idempotent";
  const { state } = temporaryState(t);
  const registerOperation = operationId("register-replay");
  const firstRegistration = await state.register(threadId, "idempotent task", registerOperation);
  const replayedRegistration = await state.register(threadId, "idempotent task", registerOperation);
  assert.deepEqual(replayedRegistration, firstRegistration);

  const findingOperation = operationId("finding-replay");
  const finding = {
    severity: "P2",
    title: "Stable replay",
    summary: "The mutation must be applied once.",
    evidence: "The same operation is retried.",
    confidence: 90,
    operation_id: findingOperation,
  };
  const first = await state.reportFinding(threadId, finding);
  const replay = await state.reportFinding(threadId, finding);
  assert.deepEqual(replay, first);
  assert.equal((await state.inspect(threadId)).findings.length, 1);

  await assert.rejects(
    () => state.reportFinding(threadId, { ...finding, title: "Conflicting replay" }),
    (error) => error.code === "operation_conflict" && error.status === 409,
  );
});

test("unexpired operation replay survives more than 256 intervening mutations", async (t) => {
  const threadId = "thread-long-idempotency-window";
  const { state } = await registeredState(t, threadId);
  const replayOperation = operationId("long-replay");
  const first = await state.checkpoint(
    threadId,
    { phase: "first", summary: "must remain replayable" },
    replayOperation,
  );
  for (let index = 0; index < 300; index += 1) {
    await state.checkpoint(
      threadId,
      { phase: `phase-${index}`, summary: `intervening ${index}` },
      operationId("intervening"),
    );
  }
  const replay = await state.checkpoint(
    threadId,
    { phase: "first", summary: "must remain replayable" },
    replayOperation,
  );
  assert.deepEqual(replay, first);
  assert.equal((await state.inspect(threadId)).operation_count, 302);
});

test("expired operation ids fail explicitly instead of silently reapplying", async (t) => {
  const threadId = "thread-expired-idempotency";
  let now = Date.parse("2026-07-17T00:00:00.000Z");
  const { root, state } = temporaryState(t, {
    operationReplayTtlMs: 10,
    operationTombstoneTtlMs: 100,
    now: () => now,
  });
  await state.register(threadId, "expired operation proof", operationId("expired-register"));
  const replayOperation = operationId("expired-checkpoint");
  await state.checkpoint(threadId, { phase: "first", summary: "apply once" }, replayOperation);
  now += 11;
  const stateFile = path.join(root, threadId, "thread.json");
  await assert.rejects(
    () => state.checkpoint(threadId, { phase: "first", summary: "apply once" }, replayOperation),
    (error) => error.code === "operation_expired" && error.status === 409,
  );
  await assert.rejects(
    () => state.checkpoint(threadId, { phase: "changed", summary: "different digest" }, replayOperation),
    (error) => error.code === "operation_conflict" && error.status === 409,
  );
  assert.equal((await state.inspect(threadId)).activity.checkpoints.length, 1);
  const tombstone = JSON.parse(fs.readFileSync(stateFile, "utf8")).operations
    .find((item) => item.operation_id === replayOperation);
  assert.equal(tombstone.status, "expired");
  assert.equal(Object.hasOwn(tombstone, "result"), false);
});

test("operation tombstone compaction keeps long-lived threads bounded beyond 4096 mutations", async (t) => {
  const threadId = "thread-operation-compaction";
  let now = Date.parse("2026-07-17T00:00:00.000Z");
  const { root, state } = temporaryState(t, {
    operationReplayTtlMs: 1,
    operationTombstoneTtlMs: 2,
    now: () => now,
  });
  await state.register(threadId, "operation compaction", operationId("compaction-register"));
  for (let index = 0; index < 4_200; index += 1) {
    await state.checkpoint(
      threadId,
      { phase: "compaction", summary: `mutation ${index}` },
      operationId("compaction-operation"),
    );
    now += 4;
  }
  const file = path.join(root, threadId, "thread.json");
  const durable = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.ok(durable.operations.length <= 2, `retained ${durable.operations.length} operation records`);
  assert.ok(fs.statSync(file).size < 100_000, `operation state grew to ${fs.statSync(file).size} bytes`);
  assert.equal((await state.inspect(threadId)).activity.checkpoints.length, 5);
});

test("operation capacity is retryable and recovers at the explicit tombstone horizon", async (t) => {
  const threadId = "thread-operation-capacity-recovery";
  let now = Date.parse("2026-07-17T00:00:00.000Z");
  const { root, state } = temporaryState(t, {
    operationReplayTtlMs: 10,
    operationTombstoneTtlMs: 100,
    now: () => now,
  });
  await state.register(threadId, "capacity recovery", operationId("capacity-register"));
  const file = path.join(root, threadId, "thread.json");
  const durable = JSON.parse(fs.readFileSync(file, "utf8"));
  const template = durable.operations[0];
  durable.operations = Array.from({ length: 4_096 }, (_, index) => ({
    ...template,
    operation_id: `capacity-seed-${index}`,
  }));
  fs.writeFileSync(file, `${JSON.stringify(durable, null, 2)}\n`, { mode: 0o600 });

  const nextOperation = "capacity-next-operation";
  await assert.rejects(
    () => state.checkpoint(threadId, { phase: "capacity", summary: "retry later" }, nextOperation),
    (error) => (
      error.code === "operation_capacity_exceeded"
      && error.retryable === true
      && error.evidence.retry_after_ms === 110
    ),
  );
  now += 111;
  const recovered = await state.checkpoint(
    threadId,
    { phase: "capacity", summary: "retry later" },
    nextOperation,
  );
  assert.match(recovered.checkpoint_id, /^[a-f0-9-]{36}$/);
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).operations.length, 1);
});

test("source drift is retained per path and refresh clears only refreshed paths", async (t) => {
  const threadId = "thread-source-drift";
  const { state } = await registeredState(t, threadId);
  const snapshot = (sourcePath, sha256) => ({
    path: sourcePath,
    state: "present",
    size: 10,
    sha256,
    environment_id: "local",
  });
  await state.trackSources(threadId, {
    action: "pin",
    snapshots: [snapshot("/repo/a", "a".repeat(64)), snapshot("/repo/b", "b".repeat(64))],
    operation_id: operationId("sources"),
  });
  await state.trackSources(threadId, {
    action: "check",
    snapshots: [snapshot("/repo/a", "c".repeat(64)), snapshot("/repo/b", "d".repeat(64))],
    operation_id: operationId("sources"),
  });

  await state.trackSources(threadId, {
    action: "check",
    snapshots: [snapshot("/repo/a", "c".repeat(64))],
    operation_id: operationId("sources"),
  });
  assert.deepEqual((await state.inspect(threadId)).source_drift.map((entry) => entry.path).sort(), ["/repo/a", "/repo/b"]);

  await state.trackSources(threadId, {
    action: "refresh",
    snapshots: [snapshot("/repo/a", "c".repeat(64))],
    operation_id: operationId("sources"),
  });
  assert.deepEqual((await state.inspect(threadId)).source_drift.map((entry) => entry.path), ["/repo/b"]);
});

test("findings validate supersession and keep one active disposition per finding", async (t) => {
  const threadId = "thread-findings";
  const { state } = await registeredState(t, threadId);
  const original = await state.reportFinding(threadId, {
    severity: "P1",
    title: "Original",
    summary: "Original finding.",
    evidence: "Original evidence.",
    confidence: 80,
    operation_id: operationId("finding"),
  });
  const replacement = await state.reportFinding(threadId, {
    severity: "P1",
    title: "Replacement",
    summary: "Replacement finding.",
    evidence: "Replacement evidence.",
    confidence: 90,
    supersedes_finding_id: original.finding_id,
    operation_id: operationId("finding"),
  });
  assert.equal(replacement.supersedes_finding_id, original.finding_id);
  await assert.rejects(
    () => state.reportFinding(threadId, {
      severity: "P2",
      title: "Unknown predecessor",
      summary: "Invalid supersession.",
      evidence: "No same-thread finding exists.",
      confidence: 50,
      supersedes_finding_id: "missing-finding",
      operation_id: operationId("finding"),
    }),
    (error) => error.code === "invalid_control_input" && error.status === 422,
  );

  await state.dispositionFinding(threadId, {
    finding_id: original.finding_id,
    disposition: "needs_proof",
    note: "First decision.",
    operation_id: operationId("disposition"),
  });
  await state.dispositionFinding(threadId, {
    finding_id: original.finding_id,
    disposition: "accepted",
    note: "Final decision.",
    operation_id: operationId("disposition"),
  });
  const inspected = await state.inspect(threadId);
  assert.equal(inspected.dispositions.length, 1);
  assert.equal(inspected.dispositions[0].disposition, "accepted");
});

test("finding confidence and all evidence line numbers use strict integer contracts", async (t) => {
  const threadId = "thread-numeric-contract";
  const { state } = await registeredState(t, threadId);
  const finding = {
    severity: "P2",
    title: "Numeric contract",
    summary: "Reject fractional contract values.",
    evidence: "Direct provider callers must match the native schema.",
    confidence: 75,
  };
  await assert.rejects(
    () => state.reportFinding(threadId, { ...finding, confidence: 75.5, operation_id: operationId("fractional-confidence") }),
    /confidence must be an integer/,
  );
  await assert.rejects(
    () => state.reportFinding(threadId, { ...finding, line: 1.5, operation_id: operationId("fractional-line") }),
    /line must be a one-based integer/,
  );

  await state.trackSources(threadId, {
    action: "pin",
    snapshots: [{ path: "README.md", state: "present", size: 10, sha256: "c".repeat(64), environment_id: "local" }],
    operation_id: operationId("numeric-source"),
  });
  const artifact = {
    kind: "inline_comment",
    title: "Numeric artifact",
    file: "README.md",
    body: "Exact lines only.",
    base_source_sha256: "c".repeat(64),
    current_source: {
      path: "README.md",
      state: "present",
      size: 10,
      sha256: "c".repeat(64),
      environment_id: "local",
    },
  };
  await assert.rejects(
    () => state.proposeArtifact(threadId, { ...artifact, start_line: 2.5, operation_id: operationId("fractional-artifact") }),
    /artifact lines must be one-based integers/,
  );
  await assert.rejects(
    () => state.proposeArtifact(threadId, { ...artifact, start_line: 3, end_line: 2, operation_id: operationId("reverse-artifact") }),
    /end_line cannot precede/,
  );
});

test("observed steering recovery transitions pending messages to delivered and read atomically", async (t) => {
  const threadId = "thread-steering-recovery";
  const { state } = await registeredState(t, threadId);
  await state.queueSteering(threadId, "message-lost-ack", "Recover this marker", operationId("steering"));

  const candidates = await state.steeringCandidates(threadId);
  assert.deepEqual(candidates.map((item) => item.message_id), ["message-lost-ack"]);
  await state.reconcileObservedSteering(threadId, ["message-lost-ack"]);

  const inspected = await state.inspect(threadId);
  assert.equal(inspected.steering[0].delivery_state, "delivered");
  assert.ok(inspected.steering[0].delivered_at);
  assert.ok(inspected.steering[0].read_at);
  assert.equal((await state.pendingInputs(threadId)).steering.length, 0);
});

test("durable state shapes, lifecycle status, and capacity failures are typed", async (t) => {
  const threadId = "thread-state-shape";
  const { root, state } = await registeredState(t, threadId);
  await state.updateProvider(threadId, {
    phase: "input_too_large",
    failure: { code: "input_too_large", message: "too large", retryable: false },
  });
  const inspected = await state.inspect(threadId);
  assert.equal(inspected.rich_status, "provider_failed");
  assert.equal(inspected.provider.failure.code, "input_too_large");

  const file = path.join(root, threadId, "thread.json");
  const durable = JSON.parse(fs.readFileSync(file, "utf8"));
  durable.steering = Array.from({ length: 1_000 }, (_, index) => ({
    message_id: `full-${index}`,
    message: "capacity entry",
    queued_at: durable.created_at,
    delivered_at: null,
    read_at: null,
    delivery_state: "pending",
    failure: null,
  }));
  fs.writeFileSync(file, `${JSON.stringify(durable)}\n`, { mode: 0o600 });
  await assert.rejects(
    () => state.queueSteering(threadId, "overflow", "capacity", operationId("steering")),
    (error) => error.code === "steering_capacity_exceeded" && error.status === 507,
  );

  fs.writeFileSync(file, "[]\n", { mode: 0o600 });
  await assert.rejects(
    () => state.inspect(threadId),
    (error) => error.code === "control_state_invalid" && error.status === 500,
  );
});

test("registered threads and tracked source keys have stable typed lifetime caps", async (t) => {
  const { state } = temporaryState(t, { maximumRegisteredThreads: 1, maximumSourceKeys: 2 });
  const registrations = await Promise.allSettled([
    state.register("thread-cap-one", "first registered thread", operationId("register")),
    state.register("thread-cap-two", "second registered thread", operationId("register")),
  ]);
  assert.equal(registrations.filter((result) => result.status === "fulfilled").length, 1);
  const capacityFailure = registrations.find((result) => result.status === "rejected").reason;
  assert.equal(capacityFailure.code, "thread_capacity_exceeded");
  assert.equal(capacityFailure.status, 507);
  const registeredThreadId = registrations.find((result) => result.status === "fulfilled").value.thread_id;

  const snapshot = (sourcePath, sha256) => ({
    path: sourcePath,
    state: "present",
    size: 1,
    sha256,
    environment_id: "local",
  });
  await state.trackSources(registeredThreadId, {
    action: "pin",
    snapshots: [snapshot("/repo/one", "1".repeat(64)), snapshot("/repo/two", "2".repeat(64))],
    operation_id: operationId("sources"),
  });
  await assert.rejects(
    () => state.trackSources(registeredThreadId, {
      action: "check",
      snapshots: [snapshot("/repo/three", "3".repeat(64))],
      operation_id: operationId("sources"),
    }),
    (error) => error.code === "source_capacity_exceeded" && error.status === 507,
  );
  assert.deepEqual(Object.keys((await state.inspect(registeredThreadId)).sources).sort(), ["/repo/one", "/repo/two"]);
});

test("operation results stay compact and durable source checks grow linearly", async (t) => {
  const threadId = "thread-bounded-operations";
  const { root, state } = await registeredState(t, threadId);
  let sizeAt100 = 0;
  for (let index = 0; index < 200; index += 1) {
    const result = await state.trackSources(threadId, {
      action: "check",
      snapshots: [{
        path: `/repo/source-${index}`,
        state: "present",
        size: index,
        sha256: index.toString(16).padStart(64, "0"),
        environment_id: "local",
      }],
      operation_id: operationId("bounded-source"),
    });
    assert.equal(result.source_drift_count, index + 1);
    assert.equal(Object.hasOwn(result, "source_drift"), false);
    if (index === 99) sizeAt100 = fs.statSync(path.join(root, threadId, "thread.json")).size;
  }
  const file = path.join(root, threadId, "thread.json");
  const sizeAt200 = fs.statSync(file).size;
  const durable = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.ok(sizeAt200 < sizeAt100 * 2.5, `${sizeAt100} -> ${sizeAt200}`);
  assert.ok(durable.operations.length <= 256);

  const firstPage = await state.inspect(threadId, { limit: 5 });
  assert.equal(firstPage.source_drift.length, 5);
  assert.equal(firstPage.pagination.totals.source_drift, 200);
  assert.equal(firstPage.pagination.next_cursor, 5);
  assert.equal(Object.hasOwn(firstPage, "operations"), false);
  assert.ok(JSON.stringify(firstPage).length < 50_000);
});

test("disposition acknowledgements bind to the exact immutable revision", async (t) => {
  const threadId = "thread-disposition-revision";
  const { state } = await registeredState(t, threadId);
  const finding = await state.reportFinding(threadId, {
    severity: "P1",
    title: "Revision race",
    summary: "A controller can revise a disposition during a turn.",
    evidence: "The original acknowledgement must not consume the replacement.",
    confidence: 100,
    operation_id: operationId("revision-finding"),
  });
  const original = await state.dispositionFinding(threadId, {
    finding_id: finding.finding_id,
    disposition: "needs_proof",
    note: "Original revision",
    operation_id: operationId("revision-disposition"),
  });
  const snapshot = (await state.pendingInputs(threadId)).dispositions[0];
  assert.equal(snapshot.revision_id, original.revision_id);

  const replacement = await state.dispositionFinding(threadId, {
    finding_id: finding.finding_id,
    disposition: "accepted",
    note: "Replacement revision",
    operation_id: operationId("revision-disposition"),
  });
  assert.notEqual(replacement.revision_id, original.revision_id);
  const acknowledged = await state.markDispositionsRead(threadId, [snapshot.revision_id]);
  assert.deepEqual(acknowledged.revision_ids, []);
  assert.equal((await state.pendingInputs(threadId)).dispositions[0].revision_id, replacement.revision_id);
});

test("patch artifacts reject every unified header that differs from artifact.file", async (t) => {
  const threadId = "thread-patch-target";
  const { state } = await registeredState(t, threadId);
  const digest = "e".repeat(64);
  await state.trackSources(threadId, {
    action: "pin",
    snapshots: [{ path: "provider/target.mjs", state: "present", size: 10, sha256: digest, environment_id: "local" }],
    operation_id: operationId("patch-source"),
  });
  const artifact = {
    kind: "patch",
    title: "Exact target",
    file: "provider/target.mjs",
    body: "Change the exact pinned file.",
    base_source_sha256: digest,
    current_source: {
      path: "provider/target.mjs",
      state: "present",
      size: 10,
      sha256: digest,
      environment_id: "local",
    },
  };
  await assert.rejects(
    () => state.proposeArtifact(threadId, {
      ...artifact,
      diff: "diff --git a/provider/target.mjs b/provider/other.mjs\n--- a/provider/target.mjs\n+++ b/provider/other.mjs\n@@ -1 +1 @@\n-old\n+new",
      operation_id: operationId("patch-wrong-target"),
    }),
    /touch exactly artifact\.file/,
  );
  const accepted = await state.proposeArtifact(threadId, {
    ...artifact,
    diff: "diff --git a/provider/target.mjs b/provider/target.mjs\n--- a/provider/target.mjs\n+++ b/provider/target.mjs\n@@ -1 +1 @@\n-old\n+new",
    operation_id: operationId("patch-exact-target"),
  });
  assert.match(accepted.diff_sha256, /^[a-f0-9]{64}$/);
});

test("startup isolates corruption, reconciles active lifecycle state, and archives terminal capacity", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fable-collaboration-recovery-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const original = new CollaborationState(root, { maximumRegisteredThreads: 1 });
  await original.register("thread-restart", "restart recovery", operationId("recovery-register"));
  await original.updateProvider("thread-restart", {
    phase: "waiting_on_tool",
    last_activity_at: new Date().toISOString(),
  });
  const corruptDirectory = path.join(root, "thread-corrupt-startup");
  fs.mkdirSync(corruptDirectory, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(corruptDirectory, "thread.json"), "{not-json", { mode: 0o600 });

  const recovered = new CollaborationState(root, { maximumRegisteredThreads: 1 });
  const restarted = await recovered.inspect("thread-restart");
  assert.equal(restarted.provider.phase, "interrupted");
  assert.equal(restarted.provider.failure.code, "provider_restarted");
  assert.deepEqual(recovered.reconciledThreadIds, ["thread-restart"]);
  await assert.rejects(
    () => recovered.inspect("thread-corrupt-startup"),
    (error) => error.code === "thread_not_found",
  );
  assert.equal(fs.readdirSync(path.join(root, ".corrupt")).length, 1);

  await recovered.register("thread-capacity-recovered", "capacity recovery", operationId("recovery-register"));
  const archived = await recovered.inspect("thread-restart");
  assert.equal(archived.archived, true);
  await recovered.updateProvider("thread-capacity-recovered", { phase: "completed" });
  await recovered.updateProvider("thread-restart", { phase: "completed" });
  assert.equal((await recovered.inspect("thread-restart")).archived, false);
  assert.equal((await recovered.inspect("thread-capacity-recovered")).archived, true);
});
