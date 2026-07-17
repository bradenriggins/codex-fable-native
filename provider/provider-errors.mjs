import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const maximumCheckpoints = 100;
export const maximumSources = 100;
export const maximumLedgerItems = 1_000;
export const maximumOperationItems = 4_096;
export const defaultOperationReplayTtlMs = 24 * 60 * 60 * 1_000;
export const defaultOperationTombstoneTtlMs = 7 * 24 * 60 * 60 * 1_000;
const maximumOperationResponseItems = 10;
export const defaultInspectLimit = 5;
export const maximumInspectLimit = 5;
export const maximumArtifactBodyBytes = 12 * 1_024;
export const maximumArtifactDiffBytes = 48 * 1_024;
export const maximumControlResponseBytes = 256 * 1_024;
export const providerProtocolVersion = 2;
export const providerProtocolCapabilities = Object.freeze({
  inspect_pagination: true,
  inspect_max_limit: maximumInspectLimit,
  artifact_detail: true,
  artifact_body_max_bytes: maximumArtifactBodyBytes,
  artifact_diff_max_bytes: maximumArtifactDiffBytes,
  control_response_max_bytes: maximumControlResponseBytes,
  steering_acknowledgements: Object.freeze(["queued", "delivered", "read"]),
  source_fresh_read: true,
});
export const defaultThreadRetentionMs = 30 * 24 * 60 * 60 * 1_000;
export const stalledAfterMs = 120_000;
export const activeLifecycleStatuses = new Set(["authenticating", "launching", "reasoning", "waiting_on_tool"]);
export const terminalLifecycleStatuses = new Set([
  "blocked", "tool_failed", "completed", "interrupted", "rate_limited", "context_exhausted", "auth_failed",
  "model_drift", "compatibility_mismatch", "continuity_lost", "protocol_violation", "provider_timeout", "provider_failed",
]);
export const documentedLifecycleStatuses = new Set([
  "pending_init", "authenticating", "launching", "reasoning", "waiting_on_tool", "stalled", "blocked",
  "tool_failed", "completed", "interrupted", "rate_limited", "context_exhausted", "auth_failed", "model_drift",
  "compatibility_mismatch", "continuity_lost", "protocol_violation", "provider_timeout", "provider_failed",
]);

export class ControlError extends Error {
  constructor(message, { code, status, retryable = false, evidence = null }) {
    super(message);
    this.name = this.constructor.name;
    this.code = code;
    this.status = status;
    this.retryable = retryable;
    this.evidence = evidence;
  }
}

export class ControlValidationError extends ControlError {
  constructor(message) {
    super(message, { code: "invalid_control_input", status: 422 });
  }
}

export class ControlNotFoundError extends ControlError {
  constructor(threadId) {
    super(`native Fable thread ${threadId} is not registered`, { code: "thread_not_found", status: 404 });
  }
}

export class ArtifactNotFoundError extends ControlError {
  constructor(threadId, artifactId) {
    super(`native Fable artifact ${artifactId} was not found for thread ${threadId}`, {
      code: "artifact_not_found",
      status: 404,
    });
  }
}

export class ControlConflictError extends ControlError {
  constructor(message, code = "control_conflict", evidence = null) {
    super(message, { code, status: 409, evidence });
  }
}

export class ControlCapacityError extends ControlError {
  constructor(message, code, { retryable = false, evidence = null } = {}) {
    super(message, { code, status: 507, retryable, evidence });
  }
}

export class ControlStateError extends ControlError {
  constructor(message) {
    super(message, { code: "control_state_invalid", status: 500 });
  }
}

export function timestamp() {
  return new Date().toISOString();
}

export function assertThreadId(threadId) {
  if (
    typeof threadId !== "string"
    || !/^[A-Za-z0-9._-]{1,128}$/.test(threadId)
    || ["__proto__", "prototype", "constructor"].includes(threadId)
  ) {
    throw new ControlValidationError("invalid native Fable thread id");
  }
  return threadId;
}

export function assertText(value, name, maximum = 24_000) {
  if (typeof value !== "string" || !value.trim()) throw new ControlValidationError(`${name} must be a non-empty string`);
  if (value.length > maximum) throw new ControlValidationError(`${name} exceeds ${maximum} characters`);
  return value.trim();
}

function isPlainObject(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export function assertPlainObject(value, name) {
  if (!isPlainObject(value)) throw new ControlValidationError(`${name} must be a JSON object`);
  return value;
}

export function assertOperationId(operationId) {
  const value = assertText(operationId, "operation_id", 128);
  if (!/^[A-Za-z0-9._-]+$/.test(value)) throw new ControlValidationError("operation_id contains unsupported characters");
  return value;
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (isPlainObject(value)) {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export function operationDigest(kind, payload) {
  return crypto.createHash("sha256").update(`${kind}\n${canonicalJson(payload)}`).digest("hex");
}

export function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function truncateText(value, maximum) {
  if (typeof value !== "string" || value.length <= maximum) return value;
  return `${value.slice(0, maximum)}\n[truncated]`;
}

export function dispositionRevisionId(item) {
  return crypto.createHash("sha256").update(canonicalJson({
    finding_id: item.finding_id,
    disposition: item.disposition,
    note: item.note,
    decided_at: item.decided_at,
  })).digest("hex");
}

export function compactOperationResult(kind, result) {
  switch (kind) {
    case "checkpoint":
      return {
        checkpoint_id: result.checkpoint_id,
        accepted_at: result.accepted_at,
        steering_pending: result.steering_pending,
        dispositions_pending: result.dispositions_pending,
        source_drift_count: result.source_drift_count,
      };
    case "queue_steering":
    case "steering_delivery":
      return {
        message_id: result.message_id,
        queued_at: result.queued_at,
        delivered_at: result.delivered_at,
        read_at: result.read_at,
        delivery_state: result.delivery_state,
        failure: truncateText(result.failure, 1_000),
      };
    case "track_sources":
      return {
        action: result.action,
        source_count: result.sources.length,
        changed_count: result.drift.length,
        sources: result.sources.slice(0, maximumOperationResponseItems).map((item) => ({
          path: truncateText(item.path, 1_000),
          changed: item.changed,
        })),
        drift: result.drift.slice(0, maximumOperationResponseItems).map((item) => ({
          path: truncateText(item.path, 1_000),
          changed: true,
        })),
        sources_truncated: result.sources.length > maximumOperationResponseItems,
        source_drift_count: result.source_drift_count,
      };
    case "report_finding":
      return {
        finding_id: result.finding_id,
        reported_at: result.reported_at,
        severity: result.severity,
        title: result.title,
        file: result.file,
        line: result.line,
        supersedes_finding_id: result.supersedes_finding_id,
      };
    case "disposition_finding":
      return {
        finding_id: result.finding_id,
        revision_id: result.revision_id,
        disposition: result.disposition,
        decided_at: result.decided_at,
      };
    case "propose_artifact":
      return {
        artifact_id: result.artifact_id,
        proposed_at: result.proposed_at,
        kind: result.kind,
        title: result.title,
        file: result.file,
        body_sha256: result.body_sha256,
        diff_sha256: result.diff_sha256,
        base_source_sha256: result.base_source_sha256,
      };
    default:
      return cloneJson(result);
  }
}

function normalizedPatchPath(value) {
  const withoutTimestamp = value.split("\t", 1)[0];
  if (withoutTimestamp === "/dev/null") return null;
  if (withoutTimestamp.startsWith("a/") || withoutTimestamp.startsWith("b/")) return withoutTimestamp.slice(2);
  return withoutTimestamp;
}

export function assertPatchTargetsFile(diff, file) {
  const headerPaths = [];
  let oldHeaders = 0;
  let newHeaders = 0;
  for (const line of diff.split("\n")) {
    if (line.startsWith("diff --git ")) {
      const match = line.match(/^diff --git (\S+) (\S+)$/);
      if (!match) throw new ControlValidationError("patch diff --git header is not a supported single-file header");
      headerPaths.push(normalizedPatchPath(match[1]), normalizedPatchPath(match[2]));
    } else if (line.startsWith("--- ")) {
      oldHeaders += 1;
      headerPaths.push(normalizedPatchPath(line.slice(4)));
    } else if (line.startsWith("+++ ")) {
      newHeaders += 1;
      headerPaths.push(normalizedPatchPath(line.slice(4)));
    }
  }
  if (oldHeaders === 0 || oldHeaders !== newHeaders) {
    throw new ControlValidationError("patch must contain paired unified file headers");
  }
  if (headerPaths.some((candidate) => candidate !== file)) {
    throw new ControlValidationError(`patch headers must touch exactly artifact.file ${file}`);
  }
}

function compactInspectEntry(name, item) {
  switch (name) {
    case "checkpoints":
      return { ...item, summary: truncateText(item.summary, 512) };
    case "steering":
      return { ...item, message: truncateText(item.message, 512), failure: truncateText(item.failure, 512) };
    case "source_drift":
      return { ...item, path: truncateText(item.path, 512) };
    case "findings":
      return {
        ...item,
        summary: truncateText(item.summary, 512),
        evidence: truncateText(item.evidence, 512),
        file: truncateText(item.file, 512),
      };
    case "dispositions":
      return { ...item, note: truncateText(item.note, 512) };
    case "artifacts":
      return {
        artifact_id: item.artifact_id,
        proposed_at: item.proposed_at,
        kind: item.kind,
        title: item.title,
        file: truncateText(item.file, 512),
        start_line: item.start_line,
        end_line: item.end_line,
        body_preview: truncateText(item.body, 512),
        body_sha256: item.body_sha256,
        diff_sha256: item.diff_sha256,
        base_source_sha256: item.base_source_sha256,
      };
    default:
      return item;
  }
}

export function inspectPage(items, name, cursor, limit) {
  return items.slice(cursor, cursor + limit).map((item) => compactInspectEntry(name, item));
}

export function inspectSources(entries, cursor, limit) {
  return Object.fromEntries(entries.slice(cursor, cursor + limit).map(([sourcePath, item]) => {
    const compactPath = truncateText(sourcePath, 512);
    const key = compactPath === sourcePath
      ? sourcePath
      : `${compactPath}#${crypto.createHash("sha256").update(sourcePath).digest("hex").slice(0, 12)}`;
    return [key, item];
  }));
}

function assertLedger(value, name) {
  if (!Array.isArray(value) || value.some((item) => !isPlainObject(item))) {
    throw new ControlStateError(`${name} must be an array of objects`);
  }
}

export function validateState(value, threadId) {
  if (!isPlainObject(value)) throw new ControlStateError("thread state must be a JSON object");
  if (value.schema_version !== 1 || value.thread_id !== threadId) {
    throw new ControlStateError("thread state identity or schema version is invalid");
  }
  if (!isPlainObject(value.activity) || !isPlainObject(value.provider) || !isPlainObject(value.provider.token_usage)) {
    throw new ControlStateError("thread activity/provider state is invalid");
  }
  if (typeof value.task_name !== "string" || !value.task_name.trim()) {
    throw new ControlStateError("registered thread state is missing task_name");
  }
  if (!Array.isArray(value.activity.checkpoints)) throw new ControlStateError("thread checkpoints must be an array");
  for (const field of ["input_tokens", "output_tokens", "total_tokens"]) {
    if (!Number.isSafeInteger(value.provider.token_usage[field]) || value.provider.token_usage[field] < 0) {
      throw new ControlStateError(`provider token_usage.${field} is invalid`);
    }
  }
  if (value.provider.failure !== null && !isPlainObject(value.provider.failure)) {
    throw new ControlStateError("provider failure must be null or an object");
  }
  if (!isPlainObject(value.sources)) throw new ControlStateError("thread sources must be a JSON object");
  for (const name of ["steering", "source_drift", "findings", "dispositions", "artifacts"]) assertLedger(value[name], name);
  if (value.operations === undefined) value.operations = [];
  assertLedger(value.operations, "operations");

  const assertUnique = (items, field, name) => {
    const values = items.map((item) => item[field]);
    if (values.some((item) => typeof item !== "string" || !item) || new Set(values).size !== values.length) {
      throw new ControlStateError(`${name} contains invalid or duplicate ${field} values`);
    }
  };
  assertUnique(value.findings, "finding_id", "findings");
  assertUnique(value.dispositions, "finding_id", "dispositions");
  assertUnique(value.source_drift, "path", "source_drift");
  assertUnique(value.operations, "operation_id", "operations");
  if (value.steering.some((item) => (
    typeof item.message_id !== "string" || typeof item.message !== "string"
    || !["pending", "delivered", "failed"].includes(item.delivery_state)
  ))) throw new ControlStateError("steering entries have invalid shapes");
  if (Object.entries(value.sources).some(([sourcePath, item]) => (
    typeof sourcePath !== "string" || !sourcePath || !isPlainObject(item) || !isPlainObject(item.fingerprint)
  ))) throw new ControlStateError("source entries have invalid shapes");
  if (value.source_drift.some((item) => (
    typeof item.path !== "string" || typeof item.changed !== "boolean" || !isPlainObject(item.current)
  ))) throw new ControlStateError("source_drift entries have invalid shapes");
  if (value.findings.some((item) => (
    !/^P[0-3]$/.test(item.severity) || typeof item.title !== "string" || typeof item.summary !== "string"
    || typeof item.evidence !== "string" || !Number.isFinite(item.confidence)
  ))) throw new ControlStateError("finding entries have invalid shapes");
  if (value.dispositions.some((item) => (
    !["accepted", "rejected", "needs_proof"].includes(item.disposition) || typeof item.note !== "string"
    || (item.revision_id !== undefined && !/^[a-f0-9]{64}$/.test(item.revision_id))
  ))) throw new ControlStateError("disposition entries have invalid shapes");
  for (const item of value.dispositions) {
    if (!item.revision_id) item.revision_id = dispositionRevisionId(item);
  }
  if (value.artifacts.some((item) => (
    typeof item.artifact_id !== "string" || !["inline_comment", "patch"].includes(item.kind) || typeof item.body !== "string"
  ))) throw new ControlStateError("artifact entries have invalid shapes");
  if (value.operations.some((item) => {
    const commonInvalid = typeof item.kind !== "string"
      || !/^[a-f0-9]{64}$/.test(item.payload_sha256)
      || typeof item.applied_at !== "string"
      || !Number.isFinite(Date.parse(item.applied_at));
    if (commonInvalid) return true;
    if (item.status === undefined || item.status === "active") return !("result" in item);
    return item.status !== "expired"
      || "result" in item
      || typeof item.expired_at !== "string"
      || !Number.isFinite(Date.parse(item.expired_at))
      || typeof item.forget_after !== "string"
      || !Number.isFinite(Date.parse(item.forget_after));
  })) throw new ControlStateError("operation entries have invalid shapes");
  if (value.operations.length > maximumOperationItems) {
    throw new ControlStateError(`operations exceeds the durable ${maximumOperationItems}-item capacity`);
  }
  const findingIds = new Set(value.findings.map((item) => item.finding_id));
  if (value.dispositions.some((item) => !findingIds.has(item.finding_id))) {
    throw new ControlStateError("dispositions reference unknown findings");
  }
  if (value.findings.some((item) => item.supersedes_finding_id && !findingIds.has(item.supersedes_finding_id))) {
    throw new ControlStateError("findings contain unknown supersedes_finding_id values");
  }
  return value;
}

export function privateWrite(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const temporary = `${filePath}.${process.pid}.${crypto.randomUUID()}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(temporary, filePath);
}

export function baseState(threadId) {
  return {
    schema_version: 1,
    thread_id: threadId,
    task_name: null,
    created_at: timestamp(),
    updated_at: timestamp(),
    activity: {
      phase: "pending_init", summary: null, current_file: null, current_tool: null, last_activity_at: null, checkpoints: [],
    },
    provider: {
      phase: "pending_init",
      started_at: null,
      last_activity_at: null,
      completed_at: null,
      request_id: null,
      claude_session_id: null,
      continuity: "new",
      current_tool: null,
      token_usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 },
      failure: null,
    },
    steering: [], sources: {}, source_drift: [], findings: [], dispositions: [], artifacts: [], operations: [],
  };
}

export class BridgeAbortError extends Error {
  constructor(message, { invalidateLane = true, preserveProviderState = false } = {}) {
    super(message);
    this.name = "BridgeAbortError";
    this.invalidateLane = invalidateLane;
    this.preserveProviderState = preserveProviderState;
  }
}

export class ProviderError extends Error {
  constructor(message, { code = "provider_failed", status = 502, retryable = false } = {}) {
    super(message);
    this.name = this.constructor.name;
    this.code = code;
    this.status = status;
    this.retryable = retryable;
  }
}

export class InputTooLargeError extends ProviderError {
  constructor(message) {
    super(message, { code: "input_too_large", status: 413 });
  }
}

export class CompatibilityError extends ProviderError {
  constructor(message) {
    super(message, { code: "compatibility_mismatch", status: 503 });
  }
}

export class WorkspaceAttestationError extends ProviderError {
  constructor(message) {
    super(message, { code: "workspace_attestation_failed", status: 403 });
  }
}

export class AuthFailureError extends ProviderError {
  constructor(message) {
    super(message, { code: "auth_failed", status: 401 });
  }
}

export class RateLimitedError extends ProviderError {
  constructor(message) {
    super(message, { code: "rate_limited", status: 503, retryable: true });
  }
}

export class ContextExhaustedError extends ProviderError {
  constructor(message) {
    super(message, { code: "context_exhausted", status: 422 });
  }
}

export class ContinuityLostError extends ProviderError {
  constructor(message) {
    super(message, { code: "continuity_lost", status: 409 });
  }
}

export class ProviderTimeoutError extends ProviderError {
  constructor(message) {
    super(message, { code: "provider_timeout", status: 504, retryable: true });
  }
}

export class ProtocolViolationError extends ProviderError {
  constructor(message) {
    super(message, { code: "protocol_violation", status: 502, retryable: true });
  }
}

export class ModelDriftError extends ProviderError {
  constructor(message) {
    super(message, { code: "model_drift", status: 409 });
  }
}
