import crypto from "node:crypto";
import {
  ArtifactNotFoundError,
  ControlCapacityError,
  ControlConflictError,
  ControlStateError,
  ControlValidationError,
  assertPatchTargetsFile,
  assertPlainObject,
  assertText,
  cloneJson,
  maximumArtifactBodyBytes,
  maximumArtifactDiffBytes,
  maximumControlResponseBytes,
  maximumLedgerItems,
  privateWrite,
  timestamp,
} from "./provider-errors.mjs";

function boundedUtf8Text(value, name, maximumBytes) {
  const text = assertText(value, name, maximumBytes);
  if (Buffer.byteLength(text) > maximumBytes) {
    throw new ControlValidationError(`${name} exceeds ${maximumBytes} UTF-8 bytes`);
  }
  return text;
}

export function proposeArtifactInState(state, artifact, { threadId, statePath }) {
  if (state.artifacts.length >= maximumLedgerItems) {
    throw new ControlCapacityError("artifact ledger is full", "artifact_capacity_exceeded");
  }
  const kind = assertText(artifact.kind, "kind", 32);
  if (!["inline_comment", "patch"].includes(kind)) {
    throw new ControlValidationError("artifact kind must be inline_comment or patch");
  }
  const file = assertText(artifact.file, "file", 4_000);
  assertPlainObject(artifact.current_source, "current_source");
  const currentSourcePath = assertText(artifact.current_source.path, "current_source.path", 4_000);
  if (currentSourcePath !== file) {
    throw new ControlValidationError("current_source.path must exactly match artifact.file");
  }
  if (artifact.current_source.state !== "present") {
    throw new ControlValidationError("current_source.state must be present");
  }
  const currentSourceSize = Number(artifact.current_source.size);
  if (!Number.isSafeInteger(currentSourceSize) || currentSourceSize < 0) {
    throw new ControlValidationError("current_source.size must be a non-negative integer");
  }
  const currentSourceSha256 = assertText(artifact.current_source.sha256, "current_source.sha256", 64);
  if (!/^[a-f0-9]{64}$/.test(currentSourceSha256)) {
    throw new ControlValidationError("current_source.sha256 must be a lowercase SHA-256 digest");
  }
  const currentSourceEnvironmentId = assertText(
    artifact.current_source.environment_id,
    "current_source.environment_id",
    256,
  );
  const currentFingerprint = {
    state: "present",
    size: currentSourceSize,
    sha256: currentSourceSha256,
    environment_id: currentSourceEnvironmentId,
  };
  const baseSourceSha256 = assertText(artifact.base_source_sha256, "base_source_sha256", 64);
  if (!/^[a-f0-9]{64}$/.test(baseSourceSha256)) {
    throw new ControlValidationError("base_source_sha256 must be a lowercase SHA-256 digest");
  }
  const pinnedSource = state.sources[file];
  if (pinnedSource?.fingerprint?.state !== "present" || pinnedSource.fingerprint.sha256 !== baseSourceSha256) {
    throw new ControlConflictError(`artifact base digest does not match the pinned source ${file}`, "artifact_source_mismatch");
  }
  const fingerprintChanged = JSON.stringify(pinnedSource.fingerprint) !== JSON.stringify(currentFingerprint);
  if (currentSourceSha256 !== baseSourceSha256 || fingerprintChanged) {
    const drift = {
      path: file,
      changed: true,
      pinned: cloneJson(pinnedSource.fingerprint),
      current: cloneJson(currentFingerprint),
    };
    state.source_drift = state.source_drift.filter((item) => item.path !== file);
    state.source_drift.push(drift);
    state.updated_at = timestamp();
    privateWrite(statePath, state);
    throw new ControlConflictError(
      `artifact source drift for ${file}: expected ${baseSourceSha256}, actual ${currentSourceSha256}`,
      "artifact_source_drift",
      { expected: cloneJson(pinnedSource.fingerprint), actual: cloneJson(currentFingerprint) },
    );
  }
  state.source_drift = state.source_drift.filter((item) => item.path !== file);
  const startLine = artifact.start_line === null || artifact.start_line === undefined
    ? null
    : Number(artifact.start_line);
  const endLine = artifact.end_line === null || artifact.end_line === undefined
    ? null
    : Number(artifact.end_line);
  if ((startLine !== null && (!Number.isInteger(startLine) || startLine <= 0))
    || (endLine !== null && (!Number.isInteger(endLine) || endLine <= 0))) {
    throw new ControlValidationError("artifact lines must be one-based integers");
  }
  if (startLine !== null && endLine !== null && endLine < startLine) {
    throw new ControlValidationError("artifact end_line cannot precede start_line");
  }
  const diff = artifact.diff ? boundedUtf8Text(artifact.diff, "diff", maximumArtifactDiffBytes) : null;
  if (kind === "patch") {
    if (!diff) throw new ControlValidationError("patch artifacts require a unified diff");
    assertPatchTargetsFile(diff, file);
  }
  const item = {
    artifact_id: crypto.randomUUID(),
    proposed_at: timestamp(),
    kind,
    title: assertText(artifact.title, "title", 300),
    file,
    start_line: startLine,
    end_line: endLine,
    body: boundedUtf8Text(artifact.body, "body", maximumArtifactBodyBytes),
    diff,
    base_source_sha256: baseSourceSha256,
  };
  item.body_sha256 = crypto.createHash("sha256").update(item.body).digest("hex");
  item.diff_sha256 = item.diff ? crypto.createHash("sha256").update(item.diff).digest("hex") : null;
  if (Buffer.byteLength(JSON.stringify(item)) > maximumControlResponseBytes) {
    throw new ControlValidationError(`artifact response exceeds ${maximumControlResponseBytes} bytes`);
  }
  state.artifacts.push(item);
  return item;
}

export function artifactDetailFromState(state, threadId, artifactId) {
  const acceptedArtifactId = assertText(artifactId, "artifact_id", 128);
  if (!/^[A-Za-z0-9._-]+$/.test(acceptedArtifactId)) {
    throw new ControlValidationError("artifact_id contains unsupported characters");
  }
  const item = state.artifacts.find((candidate) => candidate.artifact_id === acceptedArtifactId);
  if (!item) throw new ArtifactNotFoundError(threadId, acceptedArtifactId);
  const response = cloneJson(item);
  if (Buffer.byteLength(JSON.stringify(response)) > maximumControlResponseBytes) {
    throw new ControlStateError(`artifact response exceeds ${maximumControlResponseBytes} bytes`);
  }
  return response;
}
