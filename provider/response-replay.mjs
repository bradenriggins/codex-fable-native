import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ProviderError } from "./provider-errors.mjs";

const schemaVersion = 1;
const defaultReplayTtlMs = 24 * 60 * 60 * 1_000;
const defaultTombstoneTtlMs = 30 * 24 * 60 * 60 * 1_000;

function isPlainObject(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (isPlainObject(value)) {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function replayError(message, code, status = 409, retryable = false) {
  return new ProviderError(message, { code, status, retryable });
}

function validatePositiveInteger(value, name) {
  if (!Number.isSafeInteger(value) || value < 1) throw new TypeError(`${name} must be a positive integer`);
  return value;
}

function validateEntry(entry) {
  if (!isPlainObject(entry)
    || typeof entry.identity !== "string"
    || !entry.identity
    || !/^[a-f0-9]{64}$/.test(entry.request_sha256 || "")
    || !["completed", "expired", "unavailable"].includes(entry.state)
    || !Number.isFinite(Date.parse(entry.created_at || ""))
    || !Number.isFinite(Date.parse(entry.expires_at || ""))) {
    throw replayError("durable response replay state contains an invalid entry", "response_replay_corrupt", 503);
  }
  if (entry.state === "completed" && !isPlainObject(entry.payload)) {
    throw replayError("completed response replay entry is missing its payload", "response_replay_corrupt", 503);
  }
  if (entry.state !== "completed" && Object.hasOwn(entry, "payload")) {
    throw replayError("response replay tombstones must not retain payloads", "response_replay_corrupt", 503);
  }
}

function atomicWriteJson(file, value, maximumBytes) {
  const serialized = `${JSON.stringify(value, null, 2)}\n`;
  if (Buffer.byteLength(serialized) > maximumBytes) {
    throw replayError("durable response replay cache reached its byte capacity", "response_replay_capacity", 507, true);
  }
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`;
  const descriptor = fs.openSync(temporary, "wx", 0o600);
  try {
    fs.writeFileSync(descriptor, serialized);
    fs.fsyncSync(descriptor);
  } finally {
    fs.closeSync(descriptor);
  }
  fs.renameSync(temporary, file);
  const directory = fs.openSync(path.dirname(file), "r");
  try {
    fs.fsyncSync(directory);
  } finally {
    fs.closeSync(directory);
  }
}

export function canonicalRequestDigest(body) {
  return crypto.createHash("sha256").update(canonicalJson(body)).digest("hex");
}

export function createResponseReplay({
  stateFile,
  replayTtlMs = defaultReplayTtlMs,
  tombstoneTtlMs = defaultTombstoneTtlMs,
  maximumCompletedEntries = 1_024,
  maximumTombstones = 8_192,
  maximumConsumersPerExecution = 64,
  maximumEntryBytes = 1024 * 1024,
  maximumFileBytes = 32 * 1024 * 1024,
  now = () => Date.now(),
} = {}) {
  if (typeof stateFile !== "string" || !path.isAbsolute(stateFile)) {
    throw new TypeError("response replay stateFile must be absolute");
  }
  validatePositiveInteger(replayTtlMs, "replayTtlMs");
  validatePositiveInteger(tombstoneTtlMs, "tombstoneTtlMs");
  validatePositiveInteger(maximumCompletedEntries, "maximumCompletedEntries");
  validatePositiveInteger(maximumTombstones, "maximumTombstones");
  validatePositiveInteger(maximumConsumersPerExecution, "maximumConsumersPerExecution");
  validatePositiveInteger(maximumEntryBytes, "maximumEntryBytes");
  validatePositiveInteger(maximumFileBytes, "maximumFileBytes");

  let state = { schema_version: schemaVersion, entries: [] };
  try {
    state = JSON.parse(fs.readFileSync(stateFile, "utf8"));
  } catch (error) {
    if (error?.code !== "ENOENT") {
      throw replayError(`durable response replay cache is unreadable: ${error}`, "response_replay_corrupt", 503);
    }
  }
  if (!isPlainObject(state) || state.schema_version !== schemaVersion || !Array.isArray(state.entries)) {
    throw replayError("durable response replay cache has an invalid schema", "response_replay_corrupt", 503);
  }
  for (const entry of state.entries) validateEntry(entry);
  if (new Set(state.entries.map((entry) => entry.identity)).size !== state.entries.length) {
    throw replayError("durable response replay cache contains duplicate identities", "response_replay_corrupt", 503);
  }

  const inFlight = new Map();
  let reservations = 0;

  function save() {
    atomicWriteJson(stateFile, state, maximumFileBytes);
  }

  function compact() {
    const current = now();
    let changed = false;
    for (const entry of state.entries) {
      if (entry.state === "completed" && current >= Date.parse(entry.expires_at)) {
        entry.state = "expired";
        entry.expired_at = new Date(current).toISOString();
        entry.tombstone_expires_at = new Date(current + tombstoneTtlMs).toISOString();
        delete entry.payload;
        changed = true;
      }
    }
    const retained = state.entries.filter((entry) => (
      entry.state === "completed"
      || !entry.tombstone_expires_at
      || current < Date.parse(entry.tombstone_expires_at)
    ));
    if (retained.length !== state.entries.length) {
      state.entries = retained;
      changed = true;
    }
    if (changed) save();
  }

  function find(identity, requestSha256) {
    compact();
    const entry = state.entries.find((candidate) => candidate.identity === identity);
    if (!entry) return null;
    if (entry.request_sha256 !== requestSha256) {
      throw replayError(
        `response identity ${identity} was already used for a different canonical request`,
        "response_replay_conflict",
      );
    }
    if (entry.state === "completed") return cloneJson(entry.payload);
    if (entry.state === "expired") {
      throw replayError(`response identity ${identity} is outside its replay window`, "response_replay_expired");
    }
    throw replayError(
      `response identity ${identity} completed but its response could not be retained safely`,
      "response_replay_unavailable",
      507,
    );
  }

  function evictOldestCompleted(reason) {
    const tombstones = state.entries.filter((entry) => entry.state !== "completed").length;
    if (tombstones >= maximumTombstones) {
      throw replayError("durable response replay tombstones reached capacity", "response_replay_capacity", 507, true);
    }
    const candidate = state.entries
      .filter((entry) => entry.state === "completed")
      .sort((left, right) => Date.parse(left.created_at) - Date.parse(right.created_at))[0];
    if (!candidate) {
      throw replayError("durable response replay cache reached its entry capacity", "response_replay_capacity", 507, true);
    }
    const current = now();
    candidate.state = "unavailable";
    candidate.reason = reason;
    candidate.evicted_at = new Date(current).toISOString();
    candidate.tombstone_expires_at = new Date(current + tombstoneTtlMs).toISOString();
    delete candidate.payload;
  }

  function assertCapacity() {
    compact();
    let completed = state.entries.filter((entry) => entry.state === "completed").length;
    while (completed + reservations >= maximumCompletedEntries) {
      evictOldestCompleted("entry_capacity_eviction");
      completed -= 1;
      save();
    }
    const minimumRecord = Buffer.byteLength(JSON.stringify({
      identity: "x".repeat(256),
      request_sha256: "0".repeat(64),
      state: "unavailable",
      created_at: new Date(now()).toISOString(),
      expires_at: new Date(now() + replayTtlMs).toISOString(),
    }));
    while (Buffer.byteLength(JSON.stringify(state)) + minimumRecord > maximumFileBytes) {
      evictOldestCompleted("byte_capacity_eviction");
      save();
    }
  }

  function record(identity, requestSha256, payload) {
    const createdAt = new Date(now()).toISOString();
    const base = {
      identity,
      request_sha256: requestSha256,
      state: "completed",
      created_at: createdAt,
      expires_at: new Date(now() + replayTtlMs).toISOString(),
      payload: cloneJson(payload),
    };
    const entryBytes = Buffer.byteLength(JSON.stringify(base));
    if (entryBytes > maximumEntryBytes) {
      delete base.payload;
      base.state = "unavailable";
      base.reason = "entry_too_large";
      base.tombstone_expires_at = new Date(now() + tombstoneTtlMs).toISOString();
      state.entries.push(base);
      save();
      throw replayError("completed response exceeds the durable replay entry limit", "response_replay_unavailable", 507);
    }
    while (Buffer.byteLength(JSON.stringify({ ...state, entries: [...state.entries, base] })) > maximumFileBytes) {
      try {
        evictOldestCompleted("byte_capacity_eviction");
      } catch (error) {
        const unavailable = { ...base, state: "unavailable", reason: "cache_byte_capacity" };
        delete unavailable.payload;
        unavailable.tombstone_expires_at = new Date(now() + tombstoneTtlMs).toISOString();
        state.entries.push(unavailable);
        save();
        throw error;
      }
    }
    state.entries.push(base);
    save();
  }

  function consumerAbortReason(signal) {
    return signal.reason ?? new DOMException("response replay consumer disconnected", "AbortError");
  }

  function consume(active, signal, replayed) {
    if (signal?.aborted) return Promise.reject(consumerAbortReason(signal));
    if (active.consumers >= maximumConsumersPerExecution) {
      throw replayError(
        `response identity ${active.identity} reached its concurrent consumer capacity`,
        "response_replay_consumer_capacity",
        503,
        true,
      );
    }
    active.consumers += 1;
    return new Promise((resolve, reject) => {
      let finished = false;
      const finish = (callback, value) => {
        if (finished) return;
        finished = true;
        signal?.removeEventListener("abort", onAbort);
        active.consumers -= 1;
        if (active.consumers === 0 && !active.settled && !active.controller.signal.aborted) {
          active.controller.abort(value);
        }
        callback(value);
      };
      const onAbort = () => finish(reject, consumerAbortReason(signal));
      signal?.addEventListener("abort", onAbort, { once: true });
      active.promise.then(
        (payload) => finish(resolve, { payload: cloneJson(payload), replayed }),
        (error) => finish(reject, error),
      );
    });
  }

  async function execute(identity, requestSha256, producer, { signal, onProducerStart } = {}) {
    if (typeof identity !== "string" || !identity || identity.length > 512) {
      throw replayError("response replay identity is missing or invalid", "response_identity_invalid", 422);
    }
    if (!/^[a-f0-9]{64}$/.test(requestSha256 || "")) {
      throw replayError("canonical response request digest is invalid", "response_identity_invalid", 422);
    }
    if (signal?.aborted) throw consumerAbortReason(signal);
    const replay = find(identity, requestSha256);
    if (replay) return { payload: replay, replayed: true };

    const active = inFlight.get(identity);
    if (active) {
      if (active.requestSha256 !== requestSha256) {
        throw replayError(
          `response identity ${identity} is already executing a different canonical request`,
          "response_replay_conflict",
        );
      }
      return consume(active, signal, true);
    }

    assertCapacity();
    reservations += 1;
    const controller = new AbortController();
    const created = {
      identity,
      requestSha256,
      controller,
      consumers: 0,
      settled: false,
      promise: null,
    };
    inFlight.set(identity, created);
    try {
      onProducerStart?.();
    } catch (error) {
      reservations -= 1;
      inFlight.delete(identity);
      controller.abort(error);
      throw error;
    }
    created.promise = Promise.resolve()
      .then(() => producer(controller.signal))
      .then((payload) => {
        if (!isPlainObject(payload)) {
          throw replayError("response producer returned an invalid payload", "response_replay_invalid", 500);
        }
        record(identity, requestSha256, payload);
        return payload;
      })
      .finally(() => {
        created.settled = true;
        reservations -= 1;
        if (inFlight.get(identity) === created) inFlight.delete(identity);
      });
    return consume(created, signal, false);
  }

  compact();
  return { execute };
}
