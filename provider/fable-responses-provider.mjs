import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { CollaborationState, ControlError } from "./collaboration-state.mjs";
import { createProviderPreflight, subscriptionOnlyEnv } from "./auth-policy.mjs";
import { createPromptProtocol } from "./prompt-protocol.mjs";
import {
  AuthFailureError,
  BridgeAbortError,
  ContextExhaustedError,
  ContinuityLostError,
  ModelDriftError,
  ProviderError,
  ProviderTimeoutError,
  RateLimitedError,
  providerProtocolCapabilities,
  providerProtocolVersion,
} from "./provider-errors.mjs";
import { createResponsesWire } from "./responses-wire.mjs";
import { canonicalRequestDigest, createResponseReplay } from "./response-replay.mjs";
import { createHttpBoundary, responseReplayIdentity } from "./http-boundary.mjs";
import { createProviderStorage, readRequiredPrivateValue, RequestCapacity } from "./request-capacity.mjs";
import { createThreadLaneState } from "./thread-lane-state.mjs";
import { createTranscriptReader } from "./transcript-reader.mjs";

const port = Number(process.env.PORT || "42117");
const moduleDirectory = path.dirname(fileURLToPath(import.meta.url));
const providerRoot = process.env.FABLE_PROVIDER_ROOT || path.resolve(moduleDirectory, "..");
const providerCwd = process.env.FABLE_PROVIDER_CWD || process.cwd();
const logFile = process.env.LOG_FILE || path.join(providerRoot, "logs", "provider-requests.jsonl");
const runRoot = path.join(providerRoot, "runs");
const stateRoot = path.join(providerRoot, "state");
const stateFile = path.join(stateRoot, "threads.json");
const responseReplayFile = path.join(stateRoot, "responses.json");
const controlRoot = path.join(providerRoot, "control");
const ptyRunner = path.join(moduleDirectory, "interactive-pty.exp");
const claudeBinary = process.env.CLAUDE_BINARY || path.join(os.homedir(), ".local", "bin", "claude");
const requestedModel = "claude-fable-5[1m]";
const resolvedModel = "claude-fable-5";
const providerModel = "fable-native";
const effort = "max";
const claudeProjectsRoot = path.join(os.homedir(), ".claude", "projects");
const timeoutMs = Number(process.env.FABLE_PROVIDER_TIMEOUT_MS || "300000");
const authTimeoutMs = Number(process.env.FABLE_AUTH_TIMEOUT_MS || "15000");
const maximumRequestBytes = Number(process.env.FABLE_MAX_REQUEST_BYTES || String(2 * 1024 * 1024));
const maximumPromptBytes = Number(process.env.FABLE_MAX_PROMPT_BYTES || String(200 * 1024));
const maximumConcurrentRequests = Number(process.env.FABLE_MAX_CONCURRENT_REQUESTS || "4");
const maximumQueuedRequests = Number(process.env.FABLE_MAX_QUEUED_REQUESTS || "8");
const maximumRequestsPerThread = Number(process.env.FABLE_MAX_REQUESTS_PER_THREAD || "2");
const tokenFile = process.env.FABLE_NATIVE_TOKEN_FILE || path.join(providerRoot, "token");
const instanceFile = process.env.FABLE_NATIVE_INSTANCE_FILE || path.join(providerRoot, "instance-id");
const expectedClaudeVersion = process.env.FABLE_EXPECTED_CLAUDE_VERSION || null;
const readyFile = process.env.FABLE_READY_FILE || null;
const maximumTerminalTailBytes = 64 * 1024;
const maximumTerminalLogBytes = Number(process.env.FABLE_MAX_TERMINAL_LOG_BYTES || String(2 * 1024 * 1024));
const maximumProviderLogBytes = Number(process.env.FABLE_MAX_PROVIDER_LOG_BYTES || String(5 * 1024 * 1024));
const maximumRetainedRuns = Number(process.env.FABLE_MAX_RETAINED_RUNS || "200");
const runRetentionMs = Number(process.env.FABLE_RUN_RETENTION_MS || String(7 * 24 * 60 * 60 * 1000));
const responseReplayTtlMs = Number(process.env.FABLE_RESPONSE_REPLAY_TTL_MS || String(24 * 60 * 60 * 1000));
const responseReplayTombstoneTtlMs = Number(
  process.env.FABLE_RESPONSE_REPLAY_TOMBSTONE_TTL_MS || String(30 * 24 * 60 * 60 * 1000),
);
const maximumReplayEntries = Number(process.env.FABLE_RESPONSE_REPLAY_MAX_ENTRIES || "1024");
const maximumReplayTombstones = Number(process.env.FABLE_RESPONSE_REPLAY_MAX_TOMBSTONES || "8192");
const maximumReplayEntryBytes = Number(process.env.FABLE_RESPONSE_REPLAY_MAX_ENTRY_BYTES || String(1024 * 1024));
const maximumReplayFileBytes = Number(process.env.FABLE_RESPONSE_REPLAY_MAX_FILE_BYTES || String(32 * 1024 * 1024));
const allowedToolNames = new Set([
  "exec_command",
  "write_stdin",
  "view_image",
  "fable_checkpoint",
  "fable_track_sources",
  "fable_report_finding",
  "fable_propose_artifact",
]);
const {
  attestedBridgeMetadata,
  compactTools,
  extractEnvelope,
  requestPrompt,
  steeringMessages,
} = createPromptProtocol({ allowedToolNames, maximumPromptBytes, providerCwd });
const { waitForTranscriptResult } = createTranscriptReader({
  claudeProjectsRoot,
  extractEnvelope,
  resolvedModel,
  timeoutMs,
});
const { modelList, responsePayload, sendControlJson, sendJson, sendStream, startStream } = createResponsesWire(providerModel);

for (const directory of [path.dirname(logFile), runRoot, stateRoot, controlRoot]) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
}

const providerToken = readRequiredPrivateValue(tokenFile, "provider token");
const providerInstanceId = readRequiredPrivateValue(instanceFile, "provider instance id");
const { readJsonBody, requestAuthorized } = createHttpBoundary({ providerToken, maximumRequestBytes });
const collaborationState = new CollaborationState(controlRoot);
const responseReplay = createResponseReplay({
  stateFile: responseReplayFile,
  replayTtlMs: responseReplayTtlMs,
  tombstoneTtlMs: responseReplayTombstoneTtlMs,
  maximumCompletedEntries: maximumReplayEntries,
  maximumTombstones: maximumReplayTombstones,
  maximumEntryBytes: maximumReplayEntryBytes,
  maximumFileBytes: maximumReplayFileBytes,
});
const {
  assertProgressBoundary,
  committedInput,
  conversationCursor,
  lanes: threadState,
  save: saveThreadState,
} = createThreadLaneState(stateFile);
if (collaborationState.reconciledThreadIds.some((threadId) => Object.hasOwn(threadState, threadId))) {
  for (const threadId of collaborationState.reconciledThreadIds) delete threadState[threadId];
  saveThreadState();
}
const requestLanes = new Map();
const requestCapacity = new RequestCapacity({
  maximumActive: maximumConcurrentRequests,
  maximumQueued: maximumQueuedRequests,
  maximumPerThread: maximumRequestsPerThread,
});
let activeRequests = 0;
const activeControllers = new Set();
const activeChildren = new Map();
const childTerminations = new WeakMap();
let shuttingDown = false;

const { pruneRunEvidence, scrubStalePromptFiles, writeLog } = createProviderStorage({
  logFile,
  runRoot,
  maximumProviderLogBytes,
  maximumRetainedRuns,
  runRetentionMs,
});

scrubStalePromptFiles();
pruneRunEvidence();

const { assertClaudeVersion, assertSubscriptionAuth } = createProviderPreflight({
  claudeBinary,
  expectedClaudeVersion,
  authTimeoutMs,
});

async function terminateChild(child, exited) {
  if (childTerminations.has(child)) return childTerminations.get(child);
  const termination = (async () => {
    if (child.exitCode !== null) return;
    if (child.stdin.writable && !child.stdin.destroyed) child.stdin.write("\u0003\u0003");
    await Promise.race([exited, delay(500)]);
    if (child.exitCode !== null) return;
    child.kill("SIGTERM");
    await Promise.race([exited, delay(1500)]);
    if (child.exitCode !== null) return;
    child.kill("SIGKILL");
    await Promise.race([exited, delay(500)]);
  })();
  childTerminations.set(child, termination);
  return termination;
}

async function runFablePty(body, auth, lane, signal, workingDirectory) {
  const requestId = crypto.randomUUID();
  const runId = `fable-${Date.now()}-${requestId.slice(0, 8)}`;
  const runDir = path.join(runRoot, runId);
  const prompt = requestPrompt(body, requestId, lane.inputStart, lane.pendingDispositions, workingDirectory);
  const promptFile = path.join(runDir, "prompt.txt");
  const terminalLog = path.join(runDir, "terminal.log");
  const manifestFile = path.join(runDir, "manifest.json");
  const allowedTools = new Set(compactTools(body).map((tool) => tool.name));
  fs.mkdirSync(runDir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(promptFile, prompt, { mode: 0o600 });
  fs.writeFileSync(terminalLog, "", { mode: 0o600 });

  const commonArgs = [
    "--ax-screen-reader",
    "--safe-mode",
    "--strict-mcp-config",
    "--permission-mode",
    "dontAsk",
    "--tools",
    "",
    "--model",
    requestedModel,
    "--effort",
    effort,
    "--name",
    lane.name,
  ];
  const claudeArgs = lane.reused
    ? [...commonArgs, "--resume", lane.sessionId]
    : [...commonArgs, "--session-id", lane.sessionId];
  const forbiddenFlags = ["-p", "--print", "--output-format", "--include-partial-messages", "--no-session-persistence"];
  if (claudeArgs.some((argument) => forbiddenFlags.includes(argument))) {
    throw new Error("Forbidden Claude transport flag detected before launch");
  }

  fs.writeFileSync(
    manifestFile,
    `${JSON.stringify(
      {
        created_at: new Date().toISOString(),
        codex_thread_id: lane.threadId,
        request_id: requestId,
        claude_session_id: lane.sessionId,
        reused_session: lane.reused,
        input_start: lane.inputStart,
        input_end: Array.isArray(body?.input) ? body.input.length : 0,
        claude_binary: claudeBinary,
        requested_model: requestedModel,
        required_resolved_model: resolvedModel,
        effort,
        auth,
        provider_cwd: workingDirectory,
        prompt_sha256: crypto.createHash("sha256").update(prompt).digest("hex"),
        prompt_transport: "private-pty-input",
        available_codex_tools: [...allowedTools],
        forbidden_flags: forbiddenFlags,
      },
      null,
      2,
    )}\n`,
    { mode: 0o600 },
  );

  await collaborationState.updateProvider(lane.threadId, {
    phase: "launching",
    request_id: requestId,
    claude_session_id: lane.sessionId,
    continuity: lane.continuity,
    last_activity_at: new Date().toISOString(),
    current_tool: null,
    failure: null,
  });
  const child = spawn("/usr/bin/expect", ["-f", ptyRunner, "--", claudeBinary, ...claudeArgs], {
    cwd: workingDirectory,
    env: { ...subscriptionOnlyEnv(), FABLE_PROMPT_FILE: promptFile },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let terminalTail = Buffer.alloc(0);
  let terminalBytesWritten = 0;
  let lastActivityWrite = 0;
  let terminalFailureReject;
  let terminalFailureRaised = false;
  const terminalFailure = new Promise((_, reject) => {
    terminalFailureReject = reject;
  });
  const recordTerminal = (chunk) => {
    const buffer = Buffer.from(chunk);
    if (terminalBytesWritten < maximumTerminalLogBytes) {
      const remaining = maximumTerminalLogBytes - terminalBytesWritten;
      const retained = buffer.subarray(0, remaining);
      fs.appendFileSync(terminalLog, retained);
      terminalBytesWritten += retained.length;
    }
    terminalTail = Buffer.concat([terminalTail, buffer]).subarray(-maximumTerminalTailBytes);
    if (Date.now() - lastActivityWrite >= 1000) {
      lastActivityWrite = Date.now();
      void collaborationState.updateProvider(lane.threadId, {
        phase: "reasoning",
        last_activity_at: new Date().toISOString(),
      }).catch((error) => writeLog({ event: "telemetry_write_failed", codexThreadId: lane.threadId, error: String(error) }));
    }
    if (terminalFailureRaised) return;
    const tail = terminalTail.toString("utf8").slice(-12000);
    if (/Permission Required: Session paused|Switch to Opus/i.test(tail)) {
      terminalFailureRaised = true;
      terminalFailureReject(new ModelDriftError("Fable safeguards paused the request; the bridge refused the offered model switch"));
    } else if (/Invalid authentication credentials|OAuth refresh failed|not logged in/i.test(tail)) {
      terminalFailureRaised = true;
      terminalFailureReject(new AuthFailureError("The signed-in Claude subscription session became unavailable"));
    } else if (/context window|prompt is too long|maximum context/i.test(tail)) {
      terminalFailureRaised = true;
      terminalFailureReject(new ContextExhaustedError("Fable exhausted its context window"));
    }
  };
  child.stdout.on("data", recordTerminal);
  child.stderr.on("data", recordTerminal);
  const exited = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code, childSignal) => resolve({ code, childSignal }));
  });
  activeChildren.set(child, exited);
  const abortChild = () => {
    void terminateChild(child, exited);
  };
  signal?.addEventListener("abort", abortChild, { once: true });

  try {
    const result = await Promise.race([
      waitForTranscriptResult(lane.sessionId, requestId, allowedTools, signal),
      terminalFailure,
      exited.then(({ code, childSignal }) => {
        const tail = terminalTail.toString("utf8").slice(-4000);
        if (/529 Overloaded|server-side issue/i.test(tail)) {
          throw new RateLimitedError(`Fable remained overloaded: code=${code} signal=${childSignal}`);
        }
        throw new Error(`Fable PTY exited before a native response: code=${code} signal=${childSignal}\n${tail}`);
      }),
    ]);
    return {
      ...result,
      requestId,
      runDir,
      terminalLog,
      sessionId: lane.sessionId,
      reusedSession: lane.reused,
    };
  } finally {
    signal?.removeEventListener("abort", abortChild);
    await terminateChild(child, exited);
    activeChildren.delete(child);
    fs.rmSync(promptFile, { force: true });
    try {
      pruneRunEvidence();
    } catch (error) {
      try {
        writeLog({ event: "run_retention_failed", error: String(error) });
      } catch {}
    }
  }
}

async function awaitThreadRegistration(threadId, signal) {
  const deadline = Date.now() + 5_000;
  while (true) {
    try {
      await collaborationState.inspect(threadId);
      if (signal?.aborted) {
        throw new BridgeAbortError("The native Fable request was interrupted before execution", {
          invalidateLane: false,
          preserveProviderState: true,
        });
      }
      return;
    } catch (error) {
      if (!(error instanceof ControlError) || error.code !== "thread_not_found") throw error;
      if (signal?.aborted) {
        throw new BridgeAbortError("The native Fable request was interrupted before registration", {
          invalidateLane: false,
          preserveProviderState: true,
        });
      }
      if (Date.now() >= deadline) throw error;
      await delay(20);
    }
  }
}

async function bridgeToFable(body, signal, attestation) {
  const key = attestation.threadId;
  await awaitThreadRegistration(key, signal);
  if (signal?.aborted) {
    throw new BridgeAbortError("The queued native Fable request was interrupted before execution", {
      invalidateLane: false,
      preserveProviderState: true,
    });
  }
  await collaborationState.updateProvider(key, {
    phase: "authenticating",
    started_at: new Date().toISOString(),
    last_activity_at: new Date().toISOString(),
    completed_at: null,
    failure: null,
  });
  const [versionResult, authResult] = await Promise.allSettled([
    assertClaudeVersion(signal),
    assertSubscriptionAuth(signal),
  ]);
  if (versionResult.status === "rejected") throw versionResult.reason;
  if (authResult.status === "rejected") throw authResult.reason;
  const auth = authResult.value;
  const laneName = `codex-fable-${crypto.createHash("sha256").update(key).digest("hex").slice(0, 12)}`;
  let existing = threadState[key];
  const cursor = conversationCursor(body, existing);
  if (cursor.resetLane) {
    writeLog({
      event: "lane_reconstruction",
      codexThreadId: key,
      failedClaudeSessionId: existing?.sessionId,
      reason: "input_anchor_missing",
    });
    delete threadState[key];
    saveThreadState();
    existing = null;
  }
  const pending = await collaborationState.pendingInputs(key);
  const pendingDispositions = pending.dispositions;
  const steeringCandidates = await collaborationState.steeringCandidates(key);
  const candidateIds = new Set(steeringCandidates.map((item) => item.message_id));
  const observedSteering = steeringMessages(body, 0).filter((item) => candidateIds.has(item.message_id));
  const earliestSteeringIndex = observedSteering.reduce(
    (earliest, item) => Math.min(earliest, item.input_index),
    Number.POSITIVE_INFINITY,
  );
  const inputStart = Number.isFinite(earliestSteeringIndex)
    ? Math.min(cursor.inputStart, earliestSteeringIndex)
    : cursor.inputStart;
  const lane = existing
    ? {
        threadId: key,
        sessionId: existing.sessionId,
        name: laneName,
        reused: true,
        continuity: "reused",
        inputStart,
        pendingDispositions,
      }
    : {
        threadId: key,
        sessionId: crypto.randomUUID(),
        name: laneName,
        reused: false,
        continuity: cursor.continuity,
        inputStart: 0,
        pendingDispositions,
      };
  try {
    const result = await runFablePty(body, auth, lane, signal, attestation.workingDirectory);
    assertProgressBoundary(existing, result.envelope);
    if (observedSteering.length) {
      await collaborationState.reconcileObservedSteering(
        key,
        observedSteering.map((item) => item.message_id),
      );
    }
    if (pendingDispositions.length) {
      await collaborationState.markDispositionsRead(
        key,
        pendingDispositions.map((item) => item.revision_id),
      );
    }
    threadState[key] = {
      sessionId: lane.sessionId,
      name: lane.name,
      createdAt: existing?.createdAt || new Date().toISOString(),
      lastUsedAt: new Date().toISOString(),
      lastEnvelopeKind: result.envelope.kind,
      progressCount: Number(existing?.progressCount || 0)
        + (result.envelope.kind === "progress" ? 1 : 0),
      ...committedInput(body),
    };
    saveThreadState();
    await collaborationState.updateProvider(key, {
      phase: result.envelope.kind === "tool_call" ? "waiting_on_tool"
        : result.envelope.kind === "progress" ? "reporting_progress" : "completed",
      completed_at: result.envelope.kind === "final" ? new Date().toISOString() : null,
      last_activity_at: new Date().toISOString(),
      current_tool: result.envelope.kind === "tool_call" ? result.envelope.name : null,
      continuity: lane.continuity,
      token_usage_delta: result.tokenUsage,
      failure: null,
    });
    return { ...result, auth, threadId: key, continuity: lane.continuity };
  } catch (error) {
    if (error instanceof BridgeAbortError) {
      if (error.invalidateLane) {
        delete threadState[key];
        saveThreadState();
      }
      await collaborationState.updateProvider(key, {
        phase: "interrupted",
        completed_at: new Date().toISOString(),
        last_activity_at: new Date().toISOString(),
        continuity: error.invalidateLane ? "invalidated" : lane.continuity,
        failure: { code: "interrupted", message: error.message, retryable: true },
      });
      throw error;
    }
    if (error instanceof ProviderTimeoutError) {
      delete threadState[key];
      saveThreadState();
      await collaborationState.updateProvider(key, { continuity: "invalidated" });
      throw error;
    }
    if (lane.reused && !(error instanceof ProviderError)) {
      delete threadState[key];
      saveThreadState();
      throw new ContinuityLostError(`The durable Claude session could not be resumed: ${error.message}`);
    }
    throw error;
  }
}

function serializeResponseLane(key, operation) {
  const previous = requestLanes.get(key) || Promise.resolve();
  const current = previous.catch(() => {}).then(operation);
  requestLanes.set(key, current);
  return current.finally(() => {
    if (requestLanes.get(key) === current) requestLanes.delete(key);
  });
}

function typedError(error) {
  if (error instanceof BridgeAbortError) {
    return { status: 499, code: "interrupted", retryable: true, phase: "interrupted", message: error.message };
  }
  if (error instanceof ProviderError) {
    return {
      status: error.status,
      code: error.code,
      retryable: error.retryable,
      phase: error.code,
      message: error.message,
    };
  }
  if (error instanceof ControlError) {
    return {
      status: error.status,
      code: error.code,
      retryable: error.retryable,
      phase: "provider_failed",
      message: error.message,
      evidence: error.evidence,
    };
  }
  const message = error?.message || String(error);
  if (/529 Overloaded|server-side issue|rate.?limit/i.test(message)) {
    return { status: 503, code: "rate_limited", retryable: true, phase: "rate_limited", message };
  }
  if (/auth|OAuth|logged in|credential/i.test(message)) {
    return { status: 401, code: "auth_failed", retryable: false, phase: "auth_failed", message };
  }
  if (/context window|prompt is too long|maximum context/i.test(message)) {
    return { status: 422, code: "context_exhausted", retryable: false, phase: "context_exhausted", message };
  }
  if (/timed out|timeout/i.test(message)) {
    return { status: 504, code: "provider_timeout", retryable: true, phase: "provider_failed", message };
  }
  return { status: 502, code: "provider_failed", retryable: false, phase: "provider_failed", message };
}

async function handleControlRequest(req, res, requestUrl) {
  const artifactMatch = requestUrl.pathname.match(
    /^\/control\/threads\/([A-Za-z0-9._-]{1,128})\/artifacts\/([A-Za-z0-9._-]{1,128})$/,
  );
  if (req.method === "GET" && artifactMatch) {
    sendControlJson(res, 200, await collaborationState.artifact(artifactMatch[1], artifactMatch[2]));
    return true;
  }
  const inspectMatch = requestUrl.pathname.match(/^\/control\/threads\/([A-Za-z0-9._-]{1,128})$/);
  if (req.method === "GET" && inspectMatch) {
    sendControlJson(res, 200, await collaborationState.inspect(inspectMatch[1], {
      cursor: requestUrl.searchParams.get("cursor") ?? 0,
      limit: requestUrl.searchParams.get("limit") ?? 5,
    }));
    return true;
  }
  if (req.method !== "POST") return false;
  const { body } = await readJsonBody(req, 256 * 1024);
  const threadId = body.thread_id;
  let result;
  switch (requestUrl.pathname) {
    case "/control/register":
      result = await collaborationState.register(threadId, body.task_name, body.operation_id);
      break;
    case "/control/checkpoint":
      result = await collaborationState.checkpoint(threadId, body);
      break;
    case "/control/steering":
      result = await collaborationState.queueSteering(threadId, body.message_id, body.message, body.operation_id);
      break;
    case "/control/steering-delivery":
      result = await collaborationState.steeringDelivery(
        threadId,
        body.message_id,
        body.delivery_state,
        body.failure,
        body.operation_id,
      );
      break;
    case "/control/sources":
      result = await collaborationState.trackSources(threadId, body);
      break;
    case "/control/findings":
      result = await collaborationState.reportFinding(threadId, body);
      break;
    case "/control/dispositions":
      result = await collaborationState.dispositionFinding(threadId, body);
      break;
    case "/control/artifacts":
      result = await collaborationState.proposeArtifact(threadId, body);
      break;
    default:
      return false;
  }
  sendControlJson(res, 200, result);
  return true;
}

const server = http.createServer(async (req, res) => {
  let key = null;
  let liveStream = null;
  try {
    const requestUrl = new URL(req.url || "/", `http://${req.headers.host || "127.0.0.1"}`);
    if (shuttingDown) {
      sendJson(res, 503, {
        error: { type: "fable_native_error", code: "provider_shutting_down", message: "provider is shutting down", retryable: true },
      });
      req.resume();
      return;
    }
    if (!requestAuthorized(req)) {
      sendJson(res, 401, { error: { type: "authentication_error", code: "invalid_local_token", message: "unauthorized" } });
      req.resume();
      return;
    }
    if (req.method === "GET" && requestUrl.pathname === "/healthz") {
      sendJson(res, 200, {
        ok: true,
        provider: providerModel,
        protocol_version: providerProtocolVersion,
        capabilities: providerProtocolCapabilities,
        instance_id: providerInstanceId,
        model: resolvedModel,
        effort,
        claude_version: expectedClaudeVersion,
      });
      return;
    }
    if (req.method === "GET" && (requestUrl.pathname === "/models" || requestUrl.pathname === "/v1/models")) {
      sendJson(res, 200, modelList());
      return;
    }
    if (requestUrl.pathname.startsWith("/control/")) {
      if (await handleControlRequest(req, res, requestUrl)) return;
      sendJson(res, 404, { error: { type: "invalid_request_error", code: "unsupported_control_path", message: requestUrl.pathname } });
      return;
    }
    if (req.method !== "POST" || !requestUrl.pathname.endsWith("/responses")) {
      sendJson(res, 404, { error: { type: "invalid_request_error", code: "unsupported_path", message: requestUrl.pathname } });
      return;
    }
    const { body, raw } = await readJsonBody(req);
    if (body?.model !== providerModel) {
      throw new ProviderError(`unsupported model ${JSON.stringify(body?.model)}`, { code: "unsupported_model", status: 400 });
    }

    const attestation = attestedBridgeMetadata(body);
    key = attestation.threadId;
    const requestSha256 = canonicalRequestDigest(body);
    const replayIdentity = responseReplayIdentity(body, attestation, requestSha256);
    writeLog({
      event: "request",
      method: req.method,
      path: requestUrl.pathname,
      userAgent: req.headers["user-agent"],
      codexThreadId: key,
      stream: body?.stream === true,
      inputItems: Array.isArray(body?.input) ? body.input.length : 0,
      availableTools: compactTools(body).map((tool) => tool.name),
      rawLength: raw.length,
      bodySha256: crypto.createHash("sha256").update(raw).digest("hex"),
    });

    const consumerController = new AbortController();
    activeControllers.add(consumerController);
    let replayResult;
    let finished = false;
    const abort = () => {
      if (!finished) {
        consumerController.abort(new BridgeAbortError("The native Fable response consumer disconnected", {
          invalidateLane: false,
          preserveProviderState: true,
        }));
      }
    };
    req.once("aborted", abort);
    res.once("close", abort);
    try {
      replayResult = await responseReplay.execute(replayIdentity, requestSha256, async (producerSignal) => {
        const releaseRequestCapacity = requestCapacity.reserve(key);
        try {
          const bridge = await serializeResponseLane(key, async () => {
            if (producerSignal.aborted) {
              throw new BridgeAbortError("The queued native Fable request was interrupted before execution", {
                invalidateLane: false,
                preserveProviderState: true,
              });
            }
            if (activeRequests >= maximumConcurrentRequests) {
              throw new ProviderError("Fable provider concurrency limit reached", {
                code: "provider_busy",
                status: 503,
                retryable: true,
              });
            }
            activeRequests += 1;
            try {
              return await bridgeToFable(body, producerSignal, attestation);
            } finally {
              activeRequests -= 1;
            }
          });
          const payload = responsePayload(body, bridge.envelope, bridge.tokenUsage, liveStream?.responseId);
          writeLog({
            event: "completed",
            codexThreadId: bridge.threadId,
            claudeSessionId: bridge.sessionId,
            reusedSession: bridge.reusedSession,
            continuity: bridge.continuity,
            requestId: bridge.requestId,
            runDir: bridge.runDir,
            terminalLog: bridge.terminalLog,
            transcript: bridge.transcript,
            resolvedModels: bridge.models,
            authMethod: bridge.auth.authMethod,
            subscriptionType: bridge.auth.subscriptionType,
            envelopeKind: bridge.envelope.kind,
            toolName: bridge.envelope.kind === "tool_call" ? bridge.envelope.name : null,
            replayIdentity,
            requestSha256,
          });
          return payload;
        } finally {
          releaseRequestCapacity();
        }
      }, { signal: consumerController.signal,
        onProducerStart: body?.stream === true ? () => { liveStream = startStream(res, body); } : undefined });
      finished = true;
    } finally {
      activeControllers.delete(consumerController);
      req.removeListener("aborted", abort);
      res.removeListener("close", abort);
    }
    if (replayResult.replayed) {
      writeLog({ event: "response_replayed", codexThreadId: key, replayIdentity, requestSha256 });
    }
    if (liveStream) liveStream.finish(replayResult.payload);
    else if (body?.stream === true) sendStream(res, replayResult.payload);
    else sendJson(res, 200, replayResult.payload);
  } catch (error) {
    const detail = typedError(error);
    writeLog({ event: "failed", codexThreadId: key, errorName: error.name, errorCode: detail.code, error: detail.message });
    if (key && !error?.preserveProviderState) {
      await collaborationState.updateProvider(key, {
        phase: detail.phase,
        completed_at: new Date().toISOString(),
        last_activity_at: new Date().toISOString(),
        failure: { code: detail.code, message: detail.message, retryable: detail.retryable },
      }).catch(() => {});
    }
    if (liveStream && !res.destroyed) {
      liveStream.fail(detail);
    } else if (!res.headersSent && !res.destroyed) {
      sendJson(res, detail.status, {
        error: {
          type: "fable_native_error",
          code: detail.code,
          message: detail.message,
          retryable: detail.retryable,
          ...(detail.evidence ? { evidence: detail.evidence } : {}),
        },
      });
    }
  }
});

server.listen(port, "127.0.0.1", () => {
  const address = server.address();
  const listeningPort = typeof address === "object" && address ? address.port : port;
  if (readyFile) fs.writeFileSync(readyFile, `${listeningPort}\n`, { mode: 0o600 });
  writeLog({ event: "listening", port: listeningPort, providerRoot, providerCwd, instanceId: providerInstanceId });
  console.log(`Fable native Responses provider listening on http://127.0.0.1:${listeningPort}`);
});

server.on("error", (error) => {
  writeLog({ event: "server_failed", port, error: String(error) });
  console.error(`Fable native Responses provider failed to listen on 127.0.0.1:${port}: ${error.message}`);
  process.exitCode = 1;
});

async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const controller of activeControllers) controller.abort();
  const closed = new Promise((resolve) => server.close(resolve));
  const terminations = [...activeChildren.entries()].map(([child, exited]) => terminateChild(child, exited));
  await Promise.race([
    Promise.allSettled([closed, ...terminations]),
    delay(3_500),
  ]);
  server.closeAllConnections?.();
  for (const child of activeChildren.keys()) {
    if (child.exitCode === null) child.kill("SIGKILL");
  }
  process.exit(0);
}
process.once("SIGTERM", () => {
  void shutdown();
});
