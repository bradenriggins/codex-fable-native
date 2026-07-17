import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  ControlCapacityError,
  ControlConflictError,
  ControlError,
  ControlNotFoundError,
  ControlStateError,
  ControlValidationError,
  activeLifecycleStatuses,
  assertOperationId,
  assertPlainObject,
  assertText,
  assertThreadId,
  baseState,
  cloneJson,
  compactOperationResult,
  defaultInspectLimit,
  defaultOperationReplayTtlMs,
  defaultOperationTombstoneTtlMs,
  defaultThreadRetentionMs,
  dispositionRevisionId,
  documentedLifecycleStatuses,
  inspectPage,
  inspectSources,
  maximumCheckpoints,
  maximumInspectLimit,
  maximumLedgerItems,
  maximumOperationItems,
  maximumSources,
  operationDigest,
  privateWrite,
  stalledAfterMs,
  terminalLifecycleStatuses,
  timestamp,
  validateState,
} from "./provider-errors.mjs";
import { artifactDetailFromState, proposeArtifactInState } from "./artifact-state.mjs";

export { ControlError };

export class CollaborationState {
  constructor(root, {
    maximumRegisteredThreads = maximumLedgerItems,
    maximumSourceKeys = maximumLedgerItems,
    threadRetentionMs = defaultThreadRetentionMs,
    maximumArchivedThreads = maximumLedgerItems,
    operationReplayTtlMs = defaultOperationReplayTtlMs,
    operationTombstoneTtlMs = defaultOperationTombstoneTtlMs,
    now = () => Date.now(),
  } = {}) {
    this.root = root;
    this.archiveRoot = path.join(root, ".archive");
    this.corruptRoot = path.join(root, ".corrupt");
    this.locks = new Map();
    this.registrationLock = Promise.resolve();
    this.maximumRegisteredThreads = maximumRegisteredThreads;
    this.maximumSourceKeys = maximumSourceKeys;
    this.threadRetentionMs = threadRetentionMs;
    this.maximumArchivedThreads = maximumArchivedThreads;
    if (!Number.isSafeInteger(operationReplayTtlMs) || operationReplayTtlMs < 1) {
      throw new TypeError("operationReplayTtlMs must be a positive integer");
    }
    if (!Number.isSafeInteger(operationTombstoneTtlMs) || operationTombstoneTtlMs <= operationReplayTtlMs) {
      throw new TypeError("operationTombstoneTtlMs must be an integer longer than operationReplayTtlMs");
    }
    if (typeof now !== "function") throw new TypeError("now must be a function");
    this.operationReplayTtlMs = operationReplayTtlMs;
    this.operationTombstoneTtlMs = operationTombstoneTtlMs;
    this.now = now;
    this.reconciledThreadIds = [];
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    fs.mkdirSync(this.archiveRoot, { recursive: true, mode: 0o700 });
    fs.mkdirSync(this.corruptRoot, { recursive: true, mode: 0o700 });
    this.reconcileStartup();
  }

  statePath(threadId) {
    return path.join(this.root, assertThreadId(threadId), "thread.json");
  }

  archivedStatePath(threadId) {
    return path.join(this.archiveRoot, assertThreadId(threadId), "thread.json");
  }

  activeThreadIds() {
    return fs.readdirSync(this.root, { withFileTypes: true })
      .filter((entry) => (
        entry.isDirectory()
        && /^[A-Za-z0-9._-]{1,128}$/.test(entry.name)
        && !["__proto__", "prototype", "constructor"].includes(entry.name)
        && fs.existsSync(path.join(this.root, entry.name, "thread.json"))
      ))
      .map((entry) => entry.name);
  }

  quarantineThread(threadId, directory = path.dirname(this.statePath(threadId))) {
    if (!fs.existsSync(directory)) return;
    const destination = path.join(
      this.corruptRoot,
      `${threadId}-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`,
    );
    fs.renameSync(directory, destination);
  }

  archiveThread(threadId) {
    const source = path.dirname(this.statePath(threadId));
    if (!fs.existsSync(source)) return false;
    const destination = path.dirname(this.archivedStatePath(threadId));
    if (fs.existsSync(destination)) {
      fs.renameSync(destination, path.join(
        this.corruptRoot,
        `${threadId}-archive-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`,
      ));
    }
    fs.renameSync(source, destination);
    return true;
  }

  pruneArchivedThreads() {
    const entries = fs.readdirSync(this.archiveRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => {
        const directory = path.join(this.archiveRoot, entry.name);
        return { directory, modifiedAt: fs.statSync(directory).mtimeMs };
      })
      .sort((left, right) => right.modifiedAt - left.modifiedAt);
    for (const [index, entry] of entries.entries()) {
      if (index >= this.maximumArchivedThreads || Date.now() - entry.modifiedAt > this.threadRetentionMs * 2) {
        fs.rmSync(entry.directory, { recursive: true, force: true });
      }
    }
  }

  recoverCapacity(excludedThreadId = null) {
    const candidates = [];
    for (const threadId of this.activeThreadIds()) {
      if (threadId === excludedThreadId) continue;
      try {
        const state = this.load(threadId, { includeArchived: false, quarantineCorrupt: true });
        if (terminalLifecycleStatuses.has(state.provider.phase)) {
          candidates.push({ threadId, updatedAt: Date.parse(state.updated_at) || 0 });
        }
      } catch {}
    }
    candidates.sort((left, right) => left.updatedAt - right.updatedAt);
    while (this.activeThreadIds().length >= this.maximumRegisteredThreads && candidates.length > 0) {
      this.archiveThread(candidates.shift().threadId);
    }
  }

  ensureActive(threadId) {
    const activeDirectory = path.dirname(this.statePath(threadId));
    const archivedDirectory = path.dirname(this.archivedStatePath(threadId));
    if (fs.existsSync(activeDirectory) || !fs.existsSync(archivedDirectory)) return;
    this.recoverCapacity(threadId);
    if (this.activeThreadIds().length >= this.maximumRegisteredThreads) {
      throw new ControlCapacityError(
        `cannot restore archived thread while ${this.maximumRegisteredThreads} active thread slots are occupied`,
        "thread_restore_capacity_exceeded",
      );
    }
    fs.renameSync(archivedDirectory, activeDirectory);
  }

  reconcileStartup() {
    const now = Date.now();
    for (const threadId of this.activeThreadIds()) {
      let state;
      try {
        state = this.load(threadId, { includeArchived: false, quarantineCorrupt: true });
      } catch {
        continue;
      }
      if (activeLifecycleStatuses.has(state.provider.phase)) {
        const reconciledAt = timestamp();
        state.provider = {
          ...state.provider,
          phase: "interrupted",
          completed_at: reconciledAt,
          last_activity_at: reconciledAt,
          continuity: "invalidated",
          current_tool: null,
          failure: {
            code: "provider_restarted",
            message: "The provider restarted before the native Fable turn reached a terminal state",
            retryable: true,
          },
        };
        state.updated_at = reconciledAt;
        privateWrite(this.statePath(threadId), state);
        this.reconciledThreadIds.push(threadId);
        continue;
      }
      const updatedAt = Date.parse(state.updated_at);
      if (terminalLifecycleStatuses.has(state.provider.phase)
        && Number.isFinite(updatedAt)
        && now - updatedAt >= this.threadRetentionMs) {
        this.archiveThread(threadId);
      }
    }
    this.pruneArchivedThreads();
  }

  load(threadId, { includeArchived = true, quarantineCorrupt = true } = {}) {
    const activePath = this.statePath(threadId);
    const archivedPath = this.archivedStatePath(threadId);
    const filePath = fs.existsSync(activePath) ? activePath : includeArchived ? archivedPath : activePath;
    try {
      return validateState(JSON.parse(fs.readFileSync(filePath, "utf8")), threadId);
    } catch (error) {
      if (error?.code === "ENOENT") throw new ControlNotFoundError(threadId);
      if (error instanceof ControlStateError && quarantineCorrupt) {
        this.quarantineThread(threadId, path.dirname(filePath));
      }
      if (error instanceof ControlError) throw error;
      if (quarantineCorrupt) this.quarantineThread(threadId, path.dirname(filePath));
      throw new ControlStateError(`native collaboration state is unreadable for ${threadId}: ${error}`);
    }
  }

  async serialized(threadId, operation) {
    assertThreadId(threadId);
    const previous = this.locks.get(threadId) || Promise.resolve();
    const current = previous.catch(() => {}).then(async () => operation());
    this.locks.set(threadId, current);
    try {
      return await current;
    } finally {
      if (this.locks.get(threadId) === current) this.locks.delete(threadId);
    }
  }

  async mutate(threadId, operation) {
    return this.serialized(threadId, async () => {
      this.ensureActive(threadId);
      const state = this.load(threadId);
      const result = await operation(state);
      state.updated_at = timestamp();
      privateWrite(this.statePath(threadId), state);
      return result ?? state;
    });
  }

  compactOperations(state) {
    const now = this.now();
    let changed = false;
    for (const item of state.operations) {
      if ((item.status === undefined || item.status === "active")
        && now - Date.parse(item.applied_at) >= this.operationReplayTtlMs) {
        item.status = "expired";
        item.expired_at = new Date(Date.parse(item.applied_at) + this.operationReplayTtlMs).toISOString();
        item.forget_after = new Date(
          Date.parse(item.applied_at) + this.operationReplayTtlMs + this.operationTombstoneTtlMs,
        ).toISOString();
        delete item.result;
        changed = true;
      }
    }
    const retained = state.operations.filter((item) => (
      item.status !== "expired" || now < Date.parse(item.forget_after)
    ));
    if (retained.length !== state.operations.length) {
      state.operations = retained;
      changed = true;
    }
    return changed;
  }

  operationCapacityError(state) {
    const now = this.now();
    const retryAt = Math.min(...state.operations.map((item) => (
      item.status === "expired"
        ? Date.parse(item.forget_after)
        : Date.parse(item.applied_at) + this.operationReplayTtlMs + this.operationTombstoneTtlMs
    )));
    const retryAfterMs = Math.max(1, retryAt - now);
    return new ControlCapacityError(
      `durable operation ledger reached its ${maximumOperationItems}-item capacity`,
      "operation_capacity_exceeded",
      {
        retryable: true,
        evidence: {
          retry_after_ms: retryAfterMs,
          retry_after_at: new Date(now + retryAfterMs).toISOString(),
        },
      },
    );
  }

  operationExpiredError(operationId, replay) {
    return new ControlConflictError(
      `operation_id ${operationId} is outside the ${this.operationReplayTtlMs}ms replay window`,
      "operation_expired",
      {
        replay_window_ms: this.operationReplayTtlMs,
        tombstone_horizon_ms: this.operationTombstoneTtlMs,
        forget_after: replay.forget_after,
      },
    );
  }

  async mutateIdempotently(threadId, operationId, kind, payload, operation) {
    const acceptedOperationId = assertOperationId(operationId);
    assertPlainObject(payload, `${kind} payload`);
    const payloadSha256 = operationDigest(kind, payload);
    return this.serialized(threadId, async () => {
      this.ensureActive(threadId);
      const state = this.load(threadId);
      if (this.compactOperations(state)) privateWrite(this.statePath(threadId), state);
      const replay = state.operations.find((item) => item.operation_id === acceptedOperationId);
      if (replay) {
        if (replay.kind !== kind || replay.payload_sha256 !== payloadSha256) {
          throw new ControlConflictError(
            `operation_id ${acceptedOperationId} was already used for a different mutation`,
            "operation_conflict",
          );
        }
        if (replay.status === "expired") {
          throw this.operationExpiredError(acceptedOperationId, replay);
        }
        return cloneJson(replay.result);
      }
      if (state.operations.length >= maximumOperationItems) {
        throw this.operationCapacityError(state);
      }
      const result = await operation(state);
      const response = compactOperationResult(kind, result);
      state.operations.push({
        operation_id: acceptedOperationId,
        kind,
        payload_sha256: payloadSha256,
        applied_at: new Date(this.now()).toISOString(),
        result: cloneJson(response),
      });
      state.updated_at = timestamp();
      privateWrite(this.statePath(threadId), state);
      return response;
    });
  }

  register(threadId, taskName, operationId) {
    const acceptedThreadId = assertThreadId(threadId);
    const acceptedTaskName = assertText(taskName, "task_name", 256);
    const acceptedOperationId = assertOperationId(operationId);
    const payload = { task_name: acceptedTaskName };
    const payloadSha256 = operationDigest("register", payload);
    const registration = this.registrationLock.catch(() => {}).then(async () => {
      let state;
      try {
        state = this.load(acceptedThreadId);
      } catch (error) {
        if (!(error instanceof ControlNotFoundError)) throw error;
        state = baseState(acceptedThreadId);
      }
      if (this.compactOperations(state)) privateWrite(this.statePath(acceptedThreadId), state);
      const replay = state.operations.find((item) => item.operation_id === acceptedOperationId);
      if (replay) {
        if (replay.kind !== "register" || replay.payload_sha256 !== payloadSha256) {
          throw new ControlConflictError(
            `operation_id ${acceptedOperationId} was already used for a different mutation`,
            "operation_conflict",
          );
        }
        if (replay.status === "expired") {
          throw this.operationExpiredError(acceptedOperationId, replay);
        }
        return cloneJson(replay.result);
      }
      if (state.task_name !== null) {
        throw new ControlConflictError(`native Fable thread ${acceptedThreadId} is already registered`);
      }
      if (state.operations.length >= maximumOperationItems) {
        throw this.operationCapacityError(state);
      }
      this.recoverCapacity(acceptedThreadId);
      const registeredThreads = this.activeThreadIds().length;
      if (registeredThreads >= this.maximumRegisteredThreads) {
        throw new ControlCapacityError(
          `registered thread lifetime cap of ${this.maximumRegisteredThreads} reached`,
          "thread_capacity_exceeded",
        );
      }
      state.task_name = acceptedTaskName;
      const result = {
        thread_id: acceptedThreadId,
        task_name: acceptedTaskName,
        created_at: state.created_at,
      };
      state.operations.push({
        operation_id: acceptedOperationId,
        kind: "register",
        payload_sha256: payloadSha256,
        applied_at: new Date(this.now()).toISOString(),
        result: cloneJson(result),
      });
      state.updated_at = timestamp();
      privateWrite(this.statePath(acceptedThreadId), state);
      return result;
    });
    this.registrationLock = registration;
    return registration;
  }

  updateProvider(threadId, update) {
    assertPlainObject(update, "provider update");
    return this.mutate(threadId, (state) => {
      const { token_usage_delta: tokenUsageDelta, ...providerUpdate } = update;
      state.provider = { ...state.provider, ...providerUpdate };
      if (providerUpdate.token_usage) {
        assertPlainObject(providerUpdate.token_usage, "token_usage");
        state.provider.token_usage = { ...state.provider.token_usage, ...providerUpdate.token_usage };
      }
      if (tokenUsageDelta) {
        assertPlainObject(tokenUsageDelta, "token_usage_delta");
        for (const field of ["input_tokens", "output_tokens", "total_tokens"]) {
          const increment = Number(tokenUsageDelta[field] || 0);
          if (!Number.isSafeInteger(increment) || increment < 0) {
            throw new ControlValidationError(`token_usage_delta.${field} must be a non-negative integer`);
          }
          state.provider.token_usage[field] += increment;
        }
      }
      return state.provider;
    });
  }

  checkpoint(threadId, checkpoint, operationId = checkpoint?.operation_id) {
    assertPlainObject(checkpoint, "checkpoint");
    const payload = {
      phase: checkpoint.phase,
      summary: checkpoint.summary,
      current_file: checkpoint.current_file ?? null,
      current_tool: checkpoint.current_tool ?? null,
    };
    return this.mutateIdempotently(threadId, operationId, "checkpoint", payload, (state) => {
      const acceptedAt = timestamp();
      const item = {
        id: crypto.randomUUID(),
        at: acceptedAt,
        phase: assertText(checkpoint.phase, "phase", 128),
        summary: assertText(checkpoint.summary, "summary", 4_000),
        current_file: checkpoint.current_file || null,
        current_tool: checkpoint.current_tool || null,
      };
      state.activity = {
        ...state.activity,
        phase: item.phase,
        summary: item.summary,
        current_file: item.current_file,
        current_tool: item.current_tool,
        last_activity_at: acceptedAt,
        checkpoints: [...state.activity.checkpoints, item].slice(-maximumCheckpoints),
      };
      const unseenDispositions = state.dispositions.filter((item) => !item.read_at);
      return {
        checkpoint_id: item.id,
        accepted_at: acceptedAt,
        steering_pending: state.steering.filter(
          (message) => !message.read_at && message.delivery_state === "delivered",
        ).length,
        dispositions_pending: unseenDispositions.length,
        source_drift_count: state.source_drift.length,
      };
    });
  }

  pendingInputs(threadId) {
    return this.serialized(threadId, async () => {
      const state = this.load(threadId);
      return {
        steering: state.steering.filter(
          (message) => !message.read_at && message.delivery_state === "delivered",
        ),
        dispositions: state.dispositions.filter((item) => !item.read_at),
      };
    });
  }

  steeringCandidates(threadId) {
    return this.serialized(threadId, async () => {
      const state = this.load(threadId);
      return state.steering.filter(
        (message) => !message.read_at && ["pending", "delivered"].includes(message.delivery_state),
      );
    });
  }

  queueSteering(threadId, messageId, message, operationId) {
    const payload = { message_id: messageId, message };
    return this.mutateIdempotently(threadId, operationId, "queue_steering", payload, (state) => {
      if (state.steering.length >= maximumLedgerItems) {
        throw new ControlCapacityError("steering ledger is full", "steering_capacity_exceeded");
      }
      if (state.steering.some((candidate) => candidate.message_id === messageId)) {
        throw new ControlConflictError(`duplicate steering message ${messageId}`);
      }
      const item = {
        message_id: assertText(messageId, "message_id", 128),
        message: assertText(message, "message", 8_000),
        queued_at: timestamp(),
        delivered_at: null,
        read_at: null,
        delivery_state: "pending",
        failure: null,
      };
      state.steering.push(item);
      return item;
    });
  }

  steeringDelivery(threadId, messageId, deliveryState, failure = null, operationId) {
    const payload = { message_id: messageId, delivery_state: deliveryState, failure };
    return this.mutateIdempotently(threadId, operationId, "steering_delivery", payload, (state) => {
      const item = state.steering.find((candidate) => candidate.message_id === messageId);
      if (!item) throw new ControlValidationError(`unknown steering message ${messageId}`);
      if (!["delivered", "failed"].includes(deliveryState)) {
        throw new ControlValidationError("steering delivery state must be delivered or failed");
      }
      item.delivery_state = deliveryState;
      item.delivered_at = deliveryState === "delivered" ? timestamp() : null;
      item.failure = deliveryState === "failed" ? assertText(failure, "failure", 4_000) : null;
      return item;
    });
  }

  reconcileObservedSteering(threadId, messageIds) {
    if (!Array.isArray(messageIds) || messageIds.some((item) => typeof item !== "string")) {
      throw new ControlValidationError("message_ids must be an array of strings");
    }
    return this.mutate(threadId, (state) => {
      const reconciledAt = timestamp();
      const reconciled = [];
      for (const message of state.steering) {
        if (!messageIds.includes(message.message_id) || message.read_at) continue;
        if (message.delivery_state === "pending") {
          message.delivery_state = "delivered";
          message.delivered_at = reconciledAt;
          message.failure = null;
        }
        if (message.delivery_state === "delivered") {
          message.read_at = reconciledAt;
          reconciled.push(message.message_id);
        }
      }
      return { reconciled_at: reconciledAt, message_ids: reconciled };
    });
  }

  markSteeringRead(threadId, messageIds) {
    return this.mutate(threadId, (state) => {
      const readAt = timestamp();
      for (const message of state.steering) {
        if (messageIds.includes(message.message_id) && !message.read_at) message.read_at = readAt;
      }
      return { read_at: readAt, message_ids: messageIds };
    });
  }

  trackSources(threadId, request) {
    assertPlainObject(request, "source tracking request");
    const { action, snapshots, operation_id: operationId } = request;
    const payload = { action, snapshots };
    return this.mutateIdempotently(threadId, operationId, "track_sources", payload, (state) => {
      if (!["pin", "check", "refresh"].includes(action)) {
        throw new ControlValidationError("source action must be pin, check, or refresh");
      }
      if (!Array.isArray(snapshots) || snapshots.length === 0 || snapshots.length > maximumSources) {
        throw new ControlValidationError(`snapshots must contain 1-${maximumSources} entries`);
      }
      const snapshotPaths = snapshots.map((snapshot) => {
        assertPlainObject(snapshot, "source snapshot");
        return assertText(snapshot.path, "source path", 4_000);
      });
      if (new Set(snapshotPaths).size !== snapshotPaths.length) {
        throw new ControlValidationError("source snapshots must contain unique paths");
      }
      const trackedSourceKeys = new Set([
        ...Object.keys(state.sources),
        ...state.source_drift.map((item) => item.path),
        ...snapshotPaths,
      ]);
      if (trackedSourceKeys.size > this.maximumSourceKeys) {
        throw new ControlCapacityError(
          `tracked source key lifetime cap of ${this.maximumSourceKeys} reached`,
          "source_capacity_exceeded",
        );
      }
      const changes = [];
      const driftByPath = new Map(state.source_drift.map((item) => [item.path, item]));
      for (const snapshot of snapshots) {
        assertPlainObject(snapshot, "source snapshot");
        const sourcePath = assertText(snapshot.path, "source path", 4_000);
        if (!["present", "missing", "unreadable", "too_large", "not_file"].includes(snapshot.state)) {
          throw new ControlValidationError(`invalid source state for ${sourcePath}`);
        }
        const current = {
          state: snapshot.state,
          size: snapshot.size ?? null,
          sha256: snapshot.sha256 ?? null,
          environment_id: snapshot.environment_id ?? null,
        };
        const pinned = Object.hasOwn(state.sources, sourcePath) ? state.sources[sourcePath] : null;
        const changed = pinned ? JSON.stringify(pinned.fingerprint) !== JSON.stringify(current) : action === "check";
        changes.push({ path: sourcePath, changed, pinned: pinned?.fingerprint || null, current });
        if (action === "pin" || action === "refresh") {
          Object.defineProperty(state.sources, sourcePath, {
            value: { fingerprint: current, pinned_at: timestamp() },
            enumerable: true,
            configurable: true,
            writable: true,
          });
          driftByPath.delete(sourcePath);
        } else if (changed) {
          driftByPath.set(sourcePath, changes.at(-1));
        } else {
          driftByPath.delete(sourcePath);
        }
      }
      state.source_drift = [...driftByPath.values()];
      return {
        action,
        sources: changes,
        drift: changes.filter((item) => item.changed),
        source_drift_count: state.source_drift.length,
      };
    });
  }

  reportFinding(threadId, finding) {
    assertPlainObject(finding, "finding");
    const { operation_id: operationId, ...payload } = finding;
    return this.mutateIdempotently(threadId, operationId, "report_finding", payload, (state) => {
      if (state.findings.length >= maximumLedgerItems) {
        throw new ControlCapacityError("findings ledger is full", "finding_capacity_exceeded");
      }
      const severity = assertText(finding.severity, "severity", 2).toUpperCase();
      if (!/^P[0-3]$/.test(severity)) throw new ControlValidationError("severity must be P0, P1, P2, or P3");
      const supersedesFindingId = finding.supersedes_finding_id === null || finding.supersedes_finding_id === undefined
        ? null
        : assertText(finding.supersedes_finding_id, "supersedes_finding_id", 128);
      if (supersedesFindingId && !state.findings.some((item) => item.finding_id === supersedesFindingId)) {
        throw new ControlValidationError(`unknown supersedes_finding_id ${supersedesFindingId}`);
      }
      const confidence = Number(finding.confidence);
      if (!Number.isInteger(confidence) || confidence < 0 || confidence > 100) {
        throw new ControlValidationError("confidence must be an integer from 0 through 100");
      }
      const line = finding.line === null || finding.line === undefined ? null : Number(finding.line);
      if (line !== null && (!Number.isInteger(line) || line <= 0)) {
        throw new ControlValidationError("line must be a one-based integer");
      }
      const item = {
        finding_id: crypto.randomUUID(),
        reported_at: timestamp(),
        severity,
        title: assertText(finding.title, "title", 300),
        summary: assertText(finding.summary, "summary", 4_000),
        file: finding.file ? assertText(finding.file, "file", 4_000) : null,
        line,
        evidence: assertText(finding.evidence, "evidence", 8_000),
        confidence,
        supersedes_finding_id: supersedesFindingId,
      };
      state.findings.push(item);
      return item;
    });
  }

  dispositionFinding(threadId, disposition) {
    assertPlainObject(disposition, "finding disposition");
    const { operation_id: operationId, ...payload } = disposition;
    return this.mutateIdempotently(threadId, operationId, "disposition_finding", payload, (state) => {
      const decision = assertText(disposition.disposition, "disposition", 32);
      if (!["accepted", "rejected", "needs_proof"].includes(decision)) {
        throw new ControlValidationError("disposition must be accepted, rejected, or needs_proof");
      }
      const finding = state.findings.find((item) => item.finding_id === disposition.finding_id);
      if (!finding) throw new ControlValidationError(`unknown finding ${disposition.finding_id}`);
      const item = {
        finding_id: disposition.finding_id,
        disposition: decision,
        note: assertText(disposition.note, "note", 4_000),
        decided_at: timestamp(),
        read_at: null,
      };
      item.revision_id = dispositionRevisionId(item);
      state.dispositions = state.dispositions.filter((candidate) => candidate.finding_id !== item.finding_id);
      state.dispositions.push(item);
      return item;
    });
  }

  markDispositionsRead(threadId, revisionIds) {
    if (!Array.isArray(revisionIds) || revisionIds.some((item) => !/^[a-f0-9]{64}$/.test(item))) {
      throw new ControlValidationError("revision_ids must be an array of disposition revision ids");
    }
    return this.mutate(threadId, (state) => {
      const readAt = timestamp();
      const acknowledged = [];
      for (const disposition of state.dispositions) {
        if (revisionIds.includes(disposition.revision_id) && !disposition.read_at) {
          disposition.read_at = readAt;
          acknowledged.push(disposition.revision_id);
        }
      }
      return { read_at: readAt, revision_ids: acknowledged };
    });
  }

  proposeArtifact(threadId, artifact) {
    assertPlainObject(artifact, "artifact");
    const { operation_id: operationId, ...payload } = artifact;
    return this.mutateIdempotently(threadId, operationId, "propose_artifact", payload, (state) => (
      proposeArtifactInState(state, artifact, { threadId, statePath: this.statePath(threadId) })
    ));
  }

  artifact(threadId, artifactId) {
    return this.serialized(threadId, async () => {
      const state = this.load(threadId);
      return artifactDetailFromState(state, threadId, artifactId);
    });
  }

  inspect(threadId, { cursor = 0, limit = defaultInspectLimit } = {}) {
    const acceptedCursor = Number(cursor);
    const acceptedLimit = Number(limit);
    if (!Number.isSafeInteger(acceptedCursor) || acceptedCursor < 0) {
      throw new ControlValidationError("inspect cursor must be a non-negative integer");
    }
    if (!Number.isSafeInteger(acceptedLimit) || acceptedLimit < 1 || acceptedLimit > maximumInspectLimit) {
      throw new ControlValidationError(`inspect limit must be an integer from 1 through ${maximumInspectLimit}`);
    }
    return this.serialized(threadId, async () => {
      const state = this.load(threadId);
      const lastActivity = state.provider.last_activity_at || state.activity.last_activity_at;
      const lastActivityMs = lastActivity ? Date.parse(lastActivity) : NaN;
      const providerPhase = state.provider.phase;
      const stalled = activeLifecycleStatuses.has(providerPhase)
        && Number.isFinite(lastActivityMs)
        && Date.now() - lastActivityMs >= stalledAfterMs;
      let richStatus = documentedLifecycleStatuses.has(providerPhase) ? providerPhase : "provider_failed";
      if (stalled) {
        richStatus = "stalled";
      } else if (["blocked", "tool_failed"].includes(state.activity.phase)) {
        richStatus = state.activity.phase;
      }
      const sourceEntries = Object.entries(state.sources);
      const totals = {
        checkpoints: state.activity.checkpoints.length,
        steering: state.steering.length,
        sources: sourceEntries.length,
        source_drift: state.source_drift.length,
        findings: state.findings.length,
        dispositions: state.dispositions.length,
        artifacts: state.artifacts.length,
        operations: state.operations.length,
      };
      const hasNext = Object.entries(totals)
        .filter(([name]) => name !== "operations")
        .some(([, total]) => acceptedCursor + acceptedLimit < total);
      return {
        schema_version: state.schema_version,
        thread_id: state.thread_id,
        task_name: state.task_name,
        created_at: state.created_at,
        updated_at: state.updated_at,
        archived: !fs.existsSync(this.statePath(threadId)),
        activity: {
          ...state.activity,
          checkpoints: inspectPage(state.activity.checkpoints, "checkpoints", acceptedCursor, acceptedLimit),
        },
        provider: state.provider,
        steering: inspectPage(state.steering, "steering", acceptedCursor, acceptedLimit),
        sources: inspectSources(sourceEntries, acceptedCursor, acceptedLimit),
        source_drift: inspectPage(state.source_drift, "source_drift", acceptedCursor, acceptedLimit),
        findings: inspectPage(state.findings, "findings", acceptedCursor, acceptedLimit),
        dispositions: inspectPage(state.dispositions, "dispositions", acceptedCursor, acceptedLimit),
        artifacts: inspectPage(state.artifacts, "artifacts", acceptedCursor, acceptedLimit),
        operation_count: state.operations.length,
        pagination: {
          cursor: acceptedCursor,
          limit: acceptedLimit,
          next_cursor: hasNext ? acceptedCursor + acceptedLimit : null,
          totals,
        },
        rich_status: richStatus,
        stalled_after_ms: stalledAfterMs,
        elapsed_ms: state.provider.started_at
          ? Math.max(0, Date.now() - Date.parse(state.provider.started_at))
          : null,
      };
    });
  }
}
