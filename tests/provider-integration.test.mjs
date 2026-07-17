import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const provider = path.resolve("provider/fable-responses-provider.mjs");
const fakeClaude = path.resolve("tests/fixtures/fake-claude.mjs");
let operationSequence = 0;
const workspaceByBaseUrl = new Map();

function operationId(prefix = "integration") {
  operationSequence += 1;
  return `${prefix}-${operationSequence}`;
}

async function waitForFile(file, timeoutMs = 10_000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (fs.existsSync(file)) {
      const value = fs.readFileSync(file, "utf8").trim();
      if (value) return value;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`timed out waiting for ${file}`);
}

async function waitForLineCount(file, count, timeoutMs = 10_000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (fs.existsSync(file)) {
      const lines = fs.readFileSync(file, "utf8").trim().split("\n").filter(Boolean);
      if (lines.length >= count) return lines;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`timed out waiting for ${count} lines in ${file}`);
}

async function waitForRequestCount(file, threadId, count, timeoutMs = 10_000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (fs.existsSync(file)) {
      const requests = fs.readFileSync(file, "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line))
        .filter((entry) => entry.event === "request" && entry.codexThreadId === threadId);
      if (requests.length >= count) return requests;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`timed out waiting for ${count} request logs for ${threadId}`);
}

async function waitForProcessExit(pid, timeoutMs = 5_000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      process.kill(pid, 0);
    } catch (error) {
      if (error?.code === "ESRCH") return;
      throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`timed out waiting for process ${pid} to exit`);
}

async function request(baseUrl, token, pathname, options = {}) {
  const { attestWorkspace = true, ...fetchOptions } = options;
  if (attestWorkspace && pathname.endsWith("/responses") && typeof fetchOptions.body === "string") {
    const workspace = workspaceByBaseUrl.get(baseUrl);
    const body = JSON.parse(fetchOptions.body);
    if (workspace && body?.client_metadata && !body.client_metadata["x-codex-turn-metadata"]) {
      const threadId = body.client_metadata.thread_id;
      const sessionId = body.client_metadata.session_id || `session-${threadId}`;
      const turnId = body.client_metadata.turn_id || `turn-${crypto.createHash("sha256")
        .update(JSON.stringify({ input: body.input, tools: body.tools, previous_response_id: body.previous_response_id }))
        .digest("hex").slice(0, 24)}`;
      const installationId = body.client_metadata["x-codex-installation-id"] || "test-installation";
      const windowId = body.client_metadata["x-codex-window-id"] || "test-window";
      body.client_metadata = {
        ...body.client_metadata,
        "x-codex-installation-id": installationId,
        session_id: sessionId,
        turn_id: turnId,
        "x-codex-window-id": windowId,
        "x-codex-turn-metadata": JSON.stringify({
          installation_id: installationId,
          session_id: sessionId,
          thread_id: threadId,
          turn_id: turnId,
          window_id: windowId,
          request_kind: "turn",
          workspaces: { [workspace]: {} },
        }),
      };
      fetchOptions.body = JSON.stringify(body);
    }
  }
  return fetch(`${baseUrl}${pathname}`, {
    ...fetchOptions,
    headers: {
      "x-codex-fable-native-token": token,
      "content-type": "application/json",
      ...fetchOptions.headers,
    },
  });
}

test("provider authenticates loopback clients and completes durable native collaboration", { timeout: 30_000 }, async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fable-provider-integration-"));
  const home = path.join(root, "home");
  const providerRoot = path.join(root, "provider");
  const readyFile = path.join(root, "ready");
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  fs.mkdirSync(providerRoot, { recursive: true, mode: 0o700 });
  const token = "integration-token-1234567890";
  const instance = "integration-instance";
  const tokenFile = path.join(providerRoot, "token");
  const instanceFile = path.join(providerRoot, "instance-id");
  fs.writeFileSync(tokenFile, `${token}\n`, { mode: 0o600 });
  fs.writeFileSync(instanceFile, `${instance}\n`, { mode: 0o600 });

  const child = spawn(process.execPath, [provider], {
    cwd: root,
    env: {
      HOME: home,
      PATH: process.env.PATH,
      PORT: "0",
      FABLE_PROVIDER_ROOT: providerRoot,
      FABLE_PROVIDER_CWD: root,
      FABLE_NATIVE_TOKEN_FILE: tokenFile,
      FABLE_NATIVE_INSTANCE_FILE: instanceFile,
      FABLE_EXPECTED_CLAUDE_VERSION: "fake-claude 1.0",
      FABLE_READY_FILE: readyFile,
      FABLE_PROVIDER_TIMEOUT_MS: "5000",
      CLAUDE_BINARY: fakeClaude,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  t.after(async () => {
    child.kill("SIGTERM");
    await new Promise((resolve) => child.once("close", resolve));
    fs.rmSync(root, { recursive: true, force: true });
  });

  const port = await waitForFile(readyFile);
  const baseUrl = `http://127.0.0.1:${port}`;
  workspaceByBaseUrl.set(baseUrl, fs.realpathSync.native(root));
  t.after(() => workspaceByBaseUrl.delete(baseUrl));
  const unauthorized = await fetch(`${baseUrl}/healthz`);
  assert.equal(unauthorized.status, 401);
  const unauthorizedMalformedBody = await fetch(`${baseUrl}/v1/responses`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{not-json",
  });
  assert.equal(unauthorizedMalformedBody.status, 401);
  assert.equal((await unauthorizedMalformedBody.json()).error.code, "invalid_local_token");
  const health = await request(baseUrl, token, "/healthz");
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), {
    ok: true,
    provider: "fable-native",
    protocol_version: 2,
    capabilities: {
      inspect_pagination: true,
      inspect_max_limit: 5,
      artifact_detail: true,
      artifact_body_max_bytes: 12_288,
      artifact_diff_max_bytes: 49_152,
      control_response_max_bytes: 262_144,
      steering_acknowledgements: ["queued", "delivered", "read"],
      source_fresh_read: true,
    },
    instance_id: instance,
    model: "claude-fable-5",
    effort: "max",
    claude_version: "fake-claude 1.0",
  });

  const threadId = "native-thread-1";
  await request(baseUrl, token, "/control/register", {
    method: "POST",
    body: JSON.stringify({
      thread_id: threadId,
      task_name: "provider integration",
      operation_id: operationId("register"),
    }),
  });
  await request(baseUrl, token, "/control/steering", {
    method: "POST",
    body: JSON.stringify({
      thread_id: threadId,
      message_id: "steer-1",
      message: "Verify the exact hash",
      operation_id: operationId("steering"),
    }),
  });
  await request(baseUrl, token, "/control/steering-delivery", {
    method: "POST",
    body: JSON.stringify({
      thread_id: threadId,
      message_id: "steer-1",
      delivery_state: "delivered",
      operation_id: operationId("delivery"),
    }),
  });

  const baseInput = [
    { type: "agent_message", content: "FABLE_NATIVE_STEER:steer-1\nVerify the exact hash" },
    { type: "message", role: "user", content: "private-user-sentinel-should-not-be-in-argv" },
  ];
  const first = await request(baseUrl, token, "/v1/responses", {
    method: "POST",
    body: JSON.stringify({
      model: "fable-native",
      client_metadata: { thread_id: threadId },
      input: baseInput,
      tools: [],
    }),
  });
  const firstText = await first.text();
  assert.equal(first.status, 200, `${firstText}\n${output}`);
  const firstPayload = JSON.parse(firstText);
  assert.equal(firstPayload.output[0].content[0].text, "fake native Fable response");
  assert.deepEqual(firstPayload.usage, { input_tokens: 10, output_tokens: 5, total_tokens: 15 });

  const findingResponse = await request(baseUrl, token, "/control/findings", {
    method: "POST",
    body: JSON.stringify({
      thread_id: threadId,
      severity: "P1",
      title: "Integration finding",
      summary: "A bounded test finding.",
      evidence: "Provider state persisted it.",
      confidence: 100,
      operation_id: operationId("finding"),
    }),
  });
  const finding = await findingResponse.json();
  await request(baseUrl, token, "/control/dispositions", {
    method: "POST",
    body: JSON.stringify({
      thread_id: threadId,
      finding_id: finding.finding_id,
      disposition: "needs_proof",
      note: "Verify through a second durable turn.",
      operation_id: operationId("disposition"),
    }),
  });
  await request(baseUrl, token, "/control/steering", {
    method: "POST",
    body: JSON.stringify({
      thread_id: threadId,
      message_id: "steer-lost-ack",
      message: "Recover the missing delivery acknowledgement",
      operation_id: operationId("steering"),
    }),
  });

  const second = await request(baseUrl, token, "/v1/responses", {
    method: "POST",
    body: JSON.stringify({
      model: "fable-native",
      client_metadata: { thread_id: threadId },
      input: [
        ...baseInput,
        {
          type: "agent_message",
          content: "FABLE_NATIVE_STEER:steer-lost-ack\nRecover the missing delivery acknowledgement",
        },
        { type: "message", role: "user", content: "second turn" },
      ],
      tools: [],
    }),
  });
  const secondText = await second.text();
  assert.equal(second.status, 200, `${secondText}\n${output}`);
  const secondPayload = JSON.parse(secondText);
  assert.deepEqual(secondPayload.usage, { input_tokens: 10, output_tokens: 5, total_tokens: 15 });
  const inspectedResponse = await request(baseUrl, token, `/control/threads/${threadId}`);
  const inspected = await inspectedResponse.json();
  assert.equal(inspected.provider.continuity, "reused");
  assert.ok(inspected.steering[0].delivered_at);
  assert.ok(inspected.steering[0].read_at);
  assert.equal(inspected.steering[1].delivery_state, "delivered");
  assert.ok(inspected.steering[1].delivered_at);
  assert.ok(inspected.steering[1].read_at);
  assert.ok(inspected.dispositions[0].read_at);
  assert.equal(inspected.provider.token_usage.total_tokens, 30);

  const promptCaptures = fs.readFileSync(path.join(home, "fake-claude-prompts.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.equal(promptCaptures.length, 2);
  assert.equal(promptCaptures.every((capture) => capture.prompt_file_exists_when_received === false), true);
  assert.equal((promptCaptures[1].prompt.match(/"type":"finding_disposition"/g) || []).length, 1);

  const argvLines = fs.readFileSync(path.join(home, "fake-claude-argv.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.ok(argvLines.some((args) => args.includes("--session-id")));
  assert.ok(argvLines.some((args) => args.includes("--resume")));
  const sessionArgv = argvLines.filter((args) => args.includes("--session-id") || args.includes("--resume"));
  assert.equal(sessionArgv.every((args) => args[args.indexOf("--permission-mode") + 1] === "dontAsk"), true);
  assert.equal(sessionArgv.every((args) => args[args.indexOf("--tools") + 1] === ""), true);
  assert.equal(argvLines.flat().some((argument) => argument.includes("private-user-sentinel")), false);
  assert.equal(argvLines.flat().some((argument) => argument.includes("FABLE_NATIVE_RESPONSE_BEGIN")), false);

  const runDirectories = fs.readdirSync(path.join(providerRoot, "runs"));
  assert.ok(runDirectories.length >= 2);
  for (const runDirectory of runDirectories) {
    assert.equal(fs.existsSync(path.join(providerRoot, "runs", runDirectory, "prompt.txt")), false);
    const terminal = fs.readFileSync(path.join(providerRoot, "runs", runDirectory, "terminal.log"), "utf8");
    assert.equal(terminal.includes("private-user-sentinel"), false);
    assert.equal(terminal.includes("FABLE_NATIVE_RESPONSE_BEGIN"), false);
  }
});

async function launchProvider(t, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fable-provider-contract-"));
  const home = path.join(root, "home");
  const providerRoot = path.join(root, "provider");
  const readyFile = path.join(root, "ready");
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  fs.mkdirSync(providerRoot, { recursive: true, mode: 0o700 });
  const token = `contract-token-${crypto.randomUUID()}`;
  const tokenFile = path.join(providerRoot, "token");
  const instanceFile = path.join(providerRoot, "instance-id");
  fs.writeFileSync(tokenFile, `${token}\n`, { mode: 0o600 });
  fs.writeFileSync(instanceFile, "contract-instance\n", { mode: 0o600 });
  if (options.authResponse !== undefined) {
    fs.writeFileSync(path.join(home, "fake-claude-auth-response"), options.authResponse, { mode: 0o600 });
  }
  if (options.responseDelayMs !== undefined) {
    fs.writeFileSync(path.join(home, "fake-claude-delay-ms"), `${options.responseDelayMs}\n`, { mode: 0o600 });
  }
  if (options.responseEnvelopes !== undefined) {
    fs.writeFileSync(
      path.join(home, "fake-claude-envelopes.json"),
      `${JSON.stringify(options.responseEnvelopes)}\n`,
      { mode: 0o600 },
    );
  }
  if (options.malformedThreadState) {
    const stateDirectory = path.join(providerRoot, "state");
    fs.mkdirSync(stateDirectory, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(stateDirectory, "threads.json"), "[]\n", { mode: 0o600 });
  }
  let stalePrompt;
  if (options.stalePrompt) {
    stalePrompt = path.join(providerRoot, "runs", "fable-stale", "prompt.txt");
    fs.mkdirSync(path.dirname(stalePrompt), { recursive: true, mode: 0o700 });
    fs.writeFileSync(stalePrompt, "stale-secret-prompt", { mode: 0o600 });
  }

  const child = spawn(process.execPath, [provider], {
    cwd: root,
    env: {
      HOME: home,
      PATH: process.env.PATH,
      PORT: "0",
      FABLE_PROVIDER_ROOT: providerRoot,
      FABLE_PROVIDER_CWD: fs.realpathSync.native(root),
      FABLE_NATIVE_TOKEN_FILE: tokenFile,
      FABLE_NATIVE_INSTANCE_FILE: instanceFile,
      FABLE_EXPECTED_CLAUDE_VERSION: "fake-claude 1.0",
      FABLE_READY_FILE: readyFile,
      FABLE_PROVIDER_TIMEOUT_MS: String(options.timeoutMs ?? 5_000),
      CLAUDE_BINARY: fakeClaude,
      ...(options.maximumPromptBytes ? { FABLE_MAX_PROMPT_BYTES: String(options.maximumPromptBytes) } : {}),
      ...(options.maximumConcurrentRequests !== undefined
        ? { FABLE_MAX_CONCURRENT_REQUESTS: String(options.maximumConcurrentRequests) }
        : {}),
      ...(options.maximumQueuedRequests !== undefined
        ? { FABLE_MAX_QUEUED_REQUESTS: String(options.maximumQueuedRequests) }
        : {}),
      ...(options.maximumRequestsPerThread !== undefined
        ? { FABLE_MAX_REQUESTS_PER_THREAD: String(options.maximumRequestsPerThread) }
        : {}),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  t.after(async () => {
    if (child.exitCode === null) {
      child.kill("SIGTERM");
      await new Promise((resolve) => child.once("close", resolve));
    }
    fs.rmSync(root, { recursive: true, force: true });
  });
  const port = await waitForFile(readyFile);
  const baseUrl = `http://127.0.0.1:${port}`;
  workspaceByBaseUrl.set(baseUrl, fs.realpathSync.native(root));
  t.after(() => workspaceByBaseUrl.delete(baseUrl));
  return {
    root,
    home,
    providerRoot,
    child,
    stalePrompt,
    token,
    baseUrl,
    output: () => output,
  };
}

test("the first native response tolerates registration racing the child turn", { timeout: 30_000 }, async (t) => {
  const fixture = await launchProvider(t);
  const threadId = "registration-race-thread";
  const responsePromise = request(fixture.baseUrl, fixture.token, "/v1/responses", {
    method: "POST",
    body: JSON.stringify({
      model: "fable-native",
      client_metadata: { thread_id: threadId },
      input: [{ type: "message", role: "user", content: "bounded race proof" }],
      tools: [],
    }),
  });
  await new Promise((resolve) => setTimeout(resolve, 75));
  const registration = await request(fixture.baseUrl, fixture.token, "/control/register", {
    method: "POST",
    body: JSON.stringify({
      thread_id: threadId,
      task_name: "registration race proof",
      operation_id: operationId("register-race"),
    }),
  });
  assert.equal(registration.status, 200, await registration.text());

  const response = await responsePromise;
  const responseText = await response.text();
  assert.equal(response.status, 200, `${responseText}\n${fixture.output()}`);
  assert.equal(JSON.parse(responseText).output[0].content[0].text, "fake native Fable response");
});

test("streaming responses use the Codex Responses SSE contract through completion", { timeout: 30_000 }, async (t) => {
  const fixture = await launchProvider(t);
  const threadId = "streaming-contract-thread";
  const registration = await request(fixture.baseUrl, fixture.token, "/control/register", {
    method: "POST",
    body: JSON.stringify({
      thread_id: threadId,
      task_name: "streaming contract",
      operation_id: operationId("register-stream"),
    }),
  });
  assert.equal(registration.status, 200, await registration.text());

  const response = await request(fixture.baseUrl, fixture.token, "/v1/responses", {
    method: "POST",
    body: JSON.stringify({
      model: "fable-native",
      stream: true,
      client_metadata: { thread_id: threadId },
      input: [{ type: "message", role: "user", content: "prove streaming transport" }],
      tools: [],
    }),
  });
  const stream = await response.text();
  assert.equal(response.status, 200, `${stream}\n${fixture.output()}`);
  assert.match(response.headers.get("content-type") || "", /^text\/event-stream\b/);
  assert.match(stream, /event: response\.created\n/);
  assert.match(stream, /event: response\.output_text\.delta\n/);
  assert.match(stream, /event: response\.completed\n/);
  assert.match(stream, /data: \[DONE\]\n\n$/);

  const completedLine = stream
    .split("\n")
    .find((line) => line.startsWith("data: ") && line.includes('"type":"response.completed"'));
  assert.ok(completedLine);
  const completed = JSON.parse(completedLine.slice("data: ".length));
  assert.equal(completed.response.output[0].type, "reasoning");
  assert.equal(completed.response.output[0].summary[0].text, "Starting the native Fable session.");
  assert.equal(completed.response.output[1].type, "message");
  assert.equal(completed.response.output[1].content[0].text, "fake native Fable response");
  assert.deepEqual(completed.response.usage, { input_tokens: 10, output_tokens: 5, total_tokens: 15 });
});

test("streaming responses expose native progress before Fable completes", { timeout: 30_000 }, async (t) => {
  const responseDelayMs = 1_500;
  const fixture = await launchProvider(t, { responseDelayMs });
  const threadId = "live-streaming-progress-thread";
  const registration = await request(fixture.baseUrl, fixture.token, "/control/register", {
    method: "POST",
    body: JSON.stringify({
      thread_id: threadId,
      task_name: "live streaming progress",
      operation_id: operationId("register-live-stream"),
    }),
  });
  assert.equal(registration.status, 200, await registration.text());

  const startedAt = performance.now();
  const response = await request(fixture.baseUrl, fixture.token, "/v1/responses", {
    method: "POST",
    body: JSON.stringify({
      model: "fable-native",
      stream: true,
      client_metadata: { thread_id: threadId },
      input: [{ type: "message", role: "user", content: "prove progress arrives before completion" }],
      tools: [],
    }),
  });
  const headersAt = performance.now();
  assert.equal(response.status, 200, fixture.output());
  assert.ok(headersAt - startedAt < 1_000, `stream headers arrived after ${Math.round(headersAt - startedAt)}ms`);

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let prefix = "";
  while (!prefix.includes("Starting the native Fable session")) {
    const { value, done } = await reader.read();
    assert.equal(done, false, prefix);
    prefix += decoder.decode(value, { stream: true });
  }
  const progressAt = performance.now();
  assert.ok(progressAt - startedAt < 1_000, `progress arrived after ${Math.round(progressAt - startedAt)}ms`);
  assert.match(prefix, /Starting the native Fable session/);
  assert.doesNotMatch(prefix, /event: response\.completed\n/);

  let remainder = "";
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    remainder += decoder.decode(value, { stream: true });
  }
  remainder += decoder.decode();
  const stream = prefix + remainder;
  assert.match(stream, /event: response\.output_text\.delta\n/);
  assert.match(stream, /event: response\.completed\n/);
  assert.match(stream, /data: \[DONE\]\n\n$/);
  assert.ok(performance.now() - startedAt >= responseDelayMs);
});

test("Fable-authored progress becomes native commentary and resumes to a final answer", { timeout: 30_000 }, async (t) => {
  const progressText = "Pinned the source boundary; checking the replay path next.";
  const fixture = await launchProvider(t, {
    responseEnvelopes: [
      { kind: "progress", text: progressText },
      { kind: "final", text: "Replay path verified." },
    ],
  });
  const threadId = "progress-continuation-thread";
  assert.equal((await request(fixture.baseUrl, fixture.token, "/control/register", {
    method: "POST",
    body: JSON.stringify({
      thread_id: threadId,
      task_name: "progress continuation",
      operation_id: operationId("register-progress"),
    }),
  })).status, 200);

  const initialInput = [{ type: "message", role: "user", content: "verify the replay path" }];
  const progressResponse = await request(fixture.baseUrl, fixture.token, "/v1/responses", {
    method: "POST",
    body: JSON.stringify({
      model: "fable-native",
      client_metadata: { thread_id: threadId },
      input: initialInput,
      tools: [],
    }),
  });
  const progressPayload = await progressResponse.json();
  assert.equal(progressResponse.status, 200, fixture.output());
  assert.equal(progressPayload.output[0].phase, "commentary");
  assert.equal(progressPayload.output[0].content[0].text, progressText);
  assert.equal(progressPayload.end_turn, false);

  const finalResponse = await request(fixture.baseUrl, fixture.token, "/v1/responses", {
    method: "POST",
    body: JSON.stringify({
      model: "fable-native",
      client_metadata: { thread_id: threadId },
      input: [
        ...initialInput,
        { type: "message", role: "assistant", phase: "commentary", content: progressText },
      ],
      tools: [],
    }),
  });
  const finalPayload = await finalResponse.json();
  assert.equal(finalResponse.status, 200, fixture.output());
  assert.equal(finalPayload.output[0].phase, "final_answer");
  assert.equal(finalPayload.output[0].content[0].text, "Replay path verified.");
  assert.equal(finalPayload.end_turn, true);

  const argv = fs.readFileSync(path.join(fixture.home, "fake-claude-argv.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.ok(argv.some((entry) => entry.includes("--session-id")));
  assert.ok(argv.some((entry) => entry.includes("--resume")));
  const prompts = fs.readFileSync(path.join(fixture.home, "fake-claude-prompts.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line).prompt);
  assert.match(prompts[1], /"phase":"commentary"/);
});

test("typed provider failures remain valid native SSE after streaming begins", { timeout: 30_000 }, async (t) => {
  const fixture = await launchProvider(t, {
    authResponse: `${JSON.stringify({
      loggedIn: false,
      authMethod: "none",
      subscriptionType: null,
      apiProvider: "firstParty",
      apiKey: null,
    })}\n`,
  });
  const threadId = "streamed-failure-thread";
  assert.equal((await request(fixture.baseUrl, fixture.token, "/control/register", {
    method: "POST",
    body: JSON.stringify({
      thread_id: threadId,
      task_name: "streamed failure",
      operation_id: operationId("register-streamed-failure"),
    }),
  })).status, 200);

  const response = await request(fixture.baseUrl, fixture.token, "/v1/responses", {
    method: "POST",
    body: JSON.stringify({
      model: "fable-native",
      stream: true,
      client_metadata: { thread_id: threadId },
      input: [{ type: "message", role: "user", content: "prove typed streamed failure" }],
      tools: [],
    }),
  });
  const stream = await response.text();
  assert.equal(response.status, 200, fixture.output());
  assert.match(response.headers.get("content-type") || "", /^text\/event-stream\b/);
  assert.match(stream, /event: response\.created\n/);
  assert.match(stream, /event: response\.failed\n/);
  assert.match(stream, /"code":"auth_failed"/);
  assert.doesNotMatch(stream, /event: response\.completed\n/);
  assert.match(stream, /data: \[DONE\]\n\n$/);
});

test("native progress is bounded and cannot repeat without a tool boundary", { timeout: 30_000 }, async (t) => {
  const fixture = await launchProvider(t, {
    responseEnvelopes: [
      { kind: "progress", text: "Established the first phase." },
      { kind: "progress", text: "Unbounded filler must be rejected." },
    ],
  });
  const threadId = "bounded-progress-thread";
  assert.equal((await request(fixture.baseUrl, fixture.token, "/control/register", {
    method: "POST",
    body: JSON.stringify({
      thread_id: threadId,
      task_name: "bounded progress",
      operation_id: operationId("register-bounded-progress"),
    }),
  })).status, 200);
  const initialInput = [{ type: "message", role: "user", content: "bounded work" }];
  const first = await request(fixture.baseUrl, fixture.token, "/v1/responses", {
    method: "POST",
    body: JSON.stringify({
      model: "fable-native",
      client_metadata: { thread_id: threadId },
      input: initialInput,
      tools: [],
    }),
  });
  assert.equal(first.status, 200, fixture.output());
  assert.equal((await first.json()).end_turn, false);

  const second = await request(fixture.baseUrl, fixture.token, "/v1/responses", {
    method: "POST",
    body: JSON.stringify({
      model: "fable-native",
      client_metadata: { thread_id: threadId },
      input: [
        ...initialInput,
        { type: "message", role: "assistant", phase: "commentary", content: "Established the first phase." },
      ],
      tools: [],
    }),
  });
  const failure = await second.json();
  assert.equal(second.status, 502, fixture.output());
  assert.equal(failure.error.code, "protocol_violation");
  assert.match(failure.error.message, /consecutive progress updates/);
});

test("response retries are durable, single-flight, and conflict on identity reuse", { timeout: 30_000 }, async (t) => {
  const fixture = await launchProvider(t, { responseDelayMs: 250 });
  const threadId = "response-replay-thread";
  assert.equal((await request(fixture.baseUrl, fixture.token, "/control/register", {
    method: "POST",
    body: JSON.stringify({
      thread_id: threadId,
      task_name: "response replay",
      operation_id: operationId("response-replay-register"),
    }),
  })).status, 200);
  const responseBody = JSON.stringify({
    model: "fable-native",
    client_metadata: {
      thread_id: threadId,
      turn_id: "response-replay-turn",
      operation_id: "response-replay-operation",
    },
    input: [{ type: "message", role: "user", content: "execute exactly once" }],
    tools: [],
  });
  const [first, concurrent] = await Promise.all([
    request(fixture.baseUrl, fixture.token, "/v1/responses", { method: "POST", body: responseBody }),
    request(fixture.baseUrl, fixture.token, "/v1/responses", { method: "POST", body: responseBody }),
  ]);
  const firstPayload = await first.json();
  const concurrentPayload = await concurrent.json();
  assert.equal(first.status, 200, fixture.output());
  assert.equal(concurrent.status, 200, fixture.output());
  assert.equal(concurrentPayload.id, firstPayload.id);
  assert.equal((await waitForLineCount(path.join(fixture.home, "fake-claude-prompts.jsonl"), 1)).length, 1);

  const replay = await request(fixture.baseUrl, fixture.token, "/v1/responses", {
    method: "POST",
    body: responseBody,
  });
  assert.equal(replay.status, 200);
  assert.equal((await replay.json()).id, firstPayload.id);
  const promptLines = fs.readFileSync(path.join(fixture.home, "fake-claude-prompts.jsonl"), "utf8").trim().split("\n");
  assert.equal(promptLines.length, 1);

  const conflict = await request(fixture.baseUrl, fixture.token, "/v1/responses", {
    method: "POST",
    body: JSON.stringify({
      model: "fable-native",
      client_metadata: {
        thread_id: threadId,
        turn_id: "response-replay-turn",
        operation_id: "response-replay-operation",
      },
      input: [{ type: "message", role: "user", content: "changed under same identity" }],
      tools: [],
    }),
  });
  assert.equal(conflict.status, 409);
  assert.equal((await conflict.json()).error.code, "response_replay_conflict");
  assert.equal(fs.readFileSync(path.join(fixture.home, "fake-claude-prompts.jsonl"), "utf8").trim().split("\n").length, 1);
});

test("a disconnected replay leader does not abort its connected follower", { timeout: 30_000 }, async (t) => {
  const fixture = await launchProvider(t, { responseDelayMs: 800 });
  const threadId = "replay-leader-disconnect-thread";
  assert.equal((await request(fixture.baseUrl, fixture.token, "/control/register", {
    method: "POST",
    body: JSON.stringify({
      thread_id: threadId,
      task_name: "replay leader disconnect",
      operation_id: operationId("replay-leader-disconnect-register"),
    }),
  })).status, 200);
  const body = JSON.stringify({
    model: "fable-native",
    client_metadata: { thread_id: threadId, turn_id: "shared-turn", operation_id: "shared-operation" },
    input: [{ type: "message", role: "user", content: "leader can disconnect" }],
    tools: [],
  });
  const leaderController = new AbortController();
  const leader = request(fixture.baseUrl, fixture.token, "/v1/responses", {
    method: "POST",
    signal: leaderController.signal,
    body,
  });
  await waitForLineCount(path.join(fixture.home, "fake-claude-argv.jsonl"), 3);
  const follower = request(fixture.baseUrl, fixture.token, "/v1/responses", { method: "POST", body });
  await waitForRequestCount(path.join(fixture.providerRoot, "logs", "provider-requests.jsonl"), threadId, 2);

  const leaderAborted = assert.rejects(leader, (error) => error.name === "AbortError");
  leaderController.abort();
  await leaderAborted;
  const completed = await follower;
  assert.equal(completed.status, 200, fixture.output());
  assert.equal((await completed.json()).status, "completed");
  assert.equal(fs.readFileSync(path.join(fixture.home, "fake-claude-prompts.jsonl"), "utf8").trim().split("\n").length, 1);
  assert.equal(fs.readFileSync(path.join(fixture.home, "fake-claude-pids.jsonl"), "utf8").trim().split("\n").length, 3);
});

test("a disconnected replay follower does not abort its connected leader", { timeout: 30_000 }, async (t) => {
  const fixture = await launchProvider(t, { responseDelayMs: 800 });
  const threadId = "replay-follower-disconnect-thread";
  assert.equal((await request(fixture.baseUrl, fixture.token, "/control/register", {
    method: "POST",
    body: JSON.stringify({
      thread_id: threadId,
      task_name: "replay follower disconnect",
      operation_id: operationId("replay-follower-disconnect-register"),
    }),
  })).status, 200);
  const body = JSON.stringify({
    model: "fable-native",
    client_metadata: { thread_id: threadId, turn_id: "shared-turn", operation_id: "shared-operation" },
    input: [{ type: "message", role: "user", content: "follower can disconnect" }],
    tools: [],
  });
  const leader = request(fixture.baseUrl, fixture.token, "/v1/responses", { method: "POST", body });
  await waitForLineCount(path.join(fixture.home, "fake-claude-argv.jsonl"), 3);
  const followerController = new AbortController();
  const follower = request(fixture.baseUrl, fixture.token, "/v1/responses", {
    method: "POST",
    signal: followerController.signal,
    body,
  });
  await waitForRequestCount(path.join(fixture.providerRoot, "logs", "provider-requests.jsonl"), threadId, 2);

  const followerAborted = assert.rejects(follower, (error) => error.name === "AbortError");
  followerController.abort();
  await followerAborted;
  const completed = await leader;
  assert.equal(completed.status, 200, fixture.output());
  assert.equal((await completed.json()).status, "completed");
  assert.equal(fs.readFileSync(path.join(fixture.home, "fake-claude-prompts.jsonl"), "utf8").trim().split("\n").length, 1);
  assert.equal(fs.readFileSync(path.join(fixture.home, "fake-claude-pids.jsonl"), "utf8").trim().split("\n").length, 3);
});

test("the last disconnected replay consumer aborts and reaps the shared producer", { timeout: 30_000 }, async (t) => {
  const fixture = await launchProvider(t, { responseDelayMs: 10_000 });
  const threadId = "replay-all-disconnect-thread";
  assert.equal((await request(fixture.baseUrl, fixture.token, "/control/register", {
    method: "POST",
    body: JSON.stringify({
      thread_id: threadId,
      task_name: "replay all disconnect",
      operation_id: operationId("replay-all-disconnect-register"),
    }),
  })).status, 200);
  const body = JSON.stringify({
    model: "fable-native",
    client_metadata: { thread_id: threadId, turn_id: "shared-turn", operation_id: "shared-operation" },
    input: [{ type: "message", role: "user", content: "all consumers disconnect" }],
    tools: [],
  });
  const leaderController = new AbortController();
  const followerController = new AbortController();
  const leader = request(fixture.baseUrl, fixture.token, "/v1/responses", {
    method: "POST",
    signal: leaderController.signal,
    body,
  });
  const pids = await waitForLineCount(path.join(fixture.home, "fake-claude-pids.jsonl"), 3);
  const interactivePid = Number(pids.at(-1));
  const follower = request(fixture.baseUrl, fixture.token, "/v1/responses", {
    method: "POST",
    signal: followerController.signal,
    body,
  });
  await waitForRequestCount(path.join(fixture.providerRoot, "logs", "provider-requests.jsonl"), threadId, 2);

  const leaderAborted = assert.rejects(leader, (error) => error.name === "AbortError");
  leaderController.abort();
  await leaderAborted;
  await new Promise((resolve) => setTimeout(resolve, 50));
  process.kill(interactivePid, 0);

  const followerAborted = assert.rejects(follower, (error) => error.name === "AbortError");
  const abortStarted = Date.now();
  followerController.abort();
  await Promise.all([followerAborted, waitForProcessExit(interactivePid)]);
  assert.ok(Date.now() - abortStarted < 3_000, "shared producer did not reap within its escalation bound");
  assert.equal(fs.readFileSync(path.join(fixture.home, "fake-claude-pids.jsonl"), "utf8").trim().split("\n").length, 3);

  fs.writeFileSync(path.join(fixture.home, "fake-claude-delay-ms"), "30\n", { mode: 0o600 });
  const retry = await request(fixture.baseUrl, fixture.token, "/v1/responses", { method: "POST", body });
  assert.equal(retry.status, 200, fixture.output());
  assert.equal((await retry.json()).status, "completed");
  assert.equal((await waitForLineCount(path.join(fixture.home, "fake-claude-pids.jsonl"), 6)).length, 6);
});

test("one Codex turn can execute distinct tool-loop requests while exact retries replay", { timeout: 30_000 }, async (t) => {
  const fixture = await launchProvider(t);
  const threadId = "same-turn-tool-loop";
  await request(fixture.baseUrl, fixture.token, "/control/register", {
    method: "POST",
    body: JSON.stringify({
      thread_id: threadId,
      task_name: "same turn tool loop",
      operation_id: operationId("same-turn-register"),
    }),
  });
  const clientMetadata = { thread_id: threadId, turn_id: "shared-codex-turn" };
  const requestA = JSON.stringify({
    model: "fable-native",
    client_metadata: clientMetadata,
    input: [{ type: "message", role: "user", content: "request A" }],
    tools: [],
  });
  const firstA = await request(fixture.baseUrl, fixture.token, "/v1/responses", { method: "POST", body: requestA });
  const replayA = await request(fixture.baseUrl, fixture.token, "/v1/responses", { method: "POST", body: requestA });
  assert.equal(firstA.status, 200, fixture.output());
  assert.equal(replayA.status, 200, fixture.output());
  assert.equal((await replayA.json()).id, (await firstA.json()).id);

  const requestB = JSON.stringify({
    model: "fable-native",
    client_metadata: clientMetadata,
    input: [
      { type: "message", role: "user", content: "request A" },
      { type: "function_call", call_id: "call-1", name: "exec_command", arguments: "{}" },
      { type: "function_call_output", call_id: "call-1", output: "bounded evidence" },
    ],
    tools: [],
  });
  const firstB = await request(fixture.baseUrl, fixture.token, "/v1/responses", { method: "POST", body: requestB });
  const replayB = await request(fixture.baseUrl, fixture.token, "/v1/responses", { method: "POST", body: requestB });
  assert.equal(firstB.status, 200, fixture.output());
  assert.equal(replayB.status, 200, fixture.output());
  assert.equal((await replayB.json()).id, (await firstB.json()).id);
  assert.equal(fs.readFileSync(path.join(fixture.home, "fake-claude-prompts.jsonl"), "utf8").trim().split("\n").length, 2);
});

test("provider rejects response requests without workspace attestation", { timeout: 10_000 }, async (t) => {
  const fixture = await launchProvider(t);
  const response = await request(fixture.baseUrl, fixture.token, "/v1/responses", {
    method: "POST",
    attestWorkspace: false,
    body: JSON.stringify({
      model: "fable-native",
      client_metadata: { thread_id: "missing-workspace-thread" },
      input: [{ type: "message", role: "user", content: "<cwd>/Users/example/project</cwd>" }],
      tools: [],
    }),
  });
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error.code, "workspace_attestation_failed");
  assert.equal(fs.existsSync(path.join(fixture.home, "fake-claude-prompts.jsonl")), false);
});

test("inspect accepts limit five, rejects six, and preserves next_cursor continuity", { timeout: 10_000 }, async (t) => {
  const fixture = await launchProvider(t);
  const threadId = "inspect-pagination-thread";
  assert.equal((await request(fixture.baseUrl, fixture.token, "/control/register", {
    method: "POST",
    body: JSON.stringify({
      thread_id: threadId,
      task_name: "inspect pagination",
      operation_id: operationId("inspect-pagination-register"),
    }),
  })).status, 200);
  for (let index = 0; index < 7; index += 1) {
    assert.equal((await request(fixture.baseUrl, fixture.token, "/control/checkpoint", {
      method: "POST",
      body: JSON.stringify({
        thread_id: threadId,
        phase: "testing",
        summary: `checkpoint-${index}`,
        operation_id: operationId("inspect-pagination-checkpoint"),
      }),
    })).status, 200);
  }

  const firstResponse = await request(fixture.baseUrl, fixture.token, `/control/threads/${threadId}?cursor=0&limit=5`);
  assert.equal(firstResponse.status, 200);
  const first = await firstResponse.json();
  assert.deepEqual(first.activity.checkpoints.map((item) => item.summary), [
    "checkpoint-0", "checkpoint-1", "checkpoint-2", "checkpoint-3", "checkpoint-4",
  ]);
  assert.deepEqual(first.pagination, {
    cursor: 0,
    limit: 5,
    next_cursor: 5,
    totals: {
      checkpoints: 7,
      steering: 0,
      sources: 0,
      source_drift: 0,
      findings: 0,
      dispositions: 0,
      artifacts: 0,
      operations: 8,
    },
  });

  const secondResponse = await request(
    fixture.baseUrl,
    fixture.token,
    `/control/threads/${threadId}?cursor=${first.pagination.next_cursor}&limit=5`,
  );
  assert.equal(secondResponse.status, 200);
  const second = await secondResponse.json();
  assert.deepEqual(second.activity.checkpoints.map((item) => item.summary), ["checkpoint-5", "checkpoint-6"]);
  assert.equal(second.pagination.cursor, 5);
  assert.equal(second.pagination.next_cursor, null);

  const rejected = await request(fixture.baseUrl, fixture.token, `/control/threads/${threadId}?limit=6`);
  assert.equal(rejected.status, 422);
  assert.equal((await rejected.json()).error.code, "invalid_control_input");
});

test("artifact detail retrieval is bounded and source re-read drift is durable", { timeout: 10_000 }, async (t) => {
  const fixture = await launchProvider(t);
  const threadId = "artifact-detail-thread";
  await request(fixture.baseUrl, fixture.token, "/control/register", {
    method: "POST",
    body: JSON.stringify({
      thread_id: threadId,
      task_name: "artifact detail",
      operation_id: operationId("artifact-detail-register"),
    }),
  });
  const file = "provider/example.mjs";
  const digest = "a".repeat(64);
  const body = `${'"\\\n'.repeat(4_095)}XYZ`;
  const diffPrefix = [
    `diff --git a/${file} b/${file}`,
    `--- a/${file}`,
    `+++ b/${file}`,
    "@@ -1 +1 @@",
    "",
  ].join("\n");
  const diffUnit = '+"\\\n';
  let diff = diffPrefix + diffUnit.repeat(Math.floor((49_152 - Buffer.byteLength(diffPrefix) - 1) / 4));
  diff += "x".repeat(49_152 - Buffer.byteLength(diff));
  assert.equal(Buffer.byteLength(body), 12_288);
  assert.equal(Buffer.byteLength(diff), 49_152);
  const snapshot = { path: file, state: "present", size: 12, sha256: digest, environment_id: "local" };
  await request(fixture.baseUrl, fixture.token, "/control/sources", {
    method: "POST",
    body: JSON.stringify({
      thread_id: threadId,
      action: "pin",
      snapshots: [snapshot],
      operation_id: operationId("artifact-detail-source"),
    }),
  });
  const createdResponse = await request(fixture.baseUrl, fixture.token, "/control/artifacts", {
    method: "POST",
    body: JSON.stringify({
      thread_id: threadId,
      kind: "patch",
      title: "Exact artifact",
      file,
      body,
      diff,
      base_source_sha256: digest,
      current_source: snapshot,
      operation_id: operationId("artifact-detail-create"),
    }),
  });
  assert.equal(createdResponse.status, 200);
  const created = await createdResponse.json();
  const detailResponse = await request(
    fixture.baseUrl,
    fixture.token,
    `/control/threads/${threadId}/artifacts/${created.artifact_id}`,
  );
  assert.equal(detailResponse.status, 200);
  const detailText = await detailResponse.text();
  assert.ok(Buffer.byteLength(detailText) > 64 * 1_024);
  assert.ok(Buffer.byteLength(detailText) <= 262_144);
  const detail = JSON.parse(detailText);
  assert.equal(detail.body, body);
  assert.equal(detail.diff, diff);
  assert.equal(detail.body_sha256, created.body_sha256);
  assert.equal(detail.diff_sha256, created.diff_sha256);
  assert.equal(detail.body_sha256, crypto.createHash("sha256").update(body).digest("hex"));
  assert.equal(detail.diff_sha256, crypto.createHash("sha256").update(diff).digest("hex"));

  const oversizedBody = await request(fixture.baseUrl, fixture.token, "/control/artifacts", {
    method: "POST",
    body: JSON.stringify({
      thread_id: threadId,
      kind: "inline_comment",
      title: "Oversized artifact body",
      file,
      body: `${body}x`,
      base_source_sha256: digest,
      current_source: snapshot,
      operation_id: operationId("artifact-detail-oversized-body"),
    }),
  });
  assert.equal(oversizedBody.status, 422);
  assert.equal((await oversizedBody.json()).error.code, "invalid_control_input");

  const oversizedDiff = await request(fixture.baseUrl, fixture.token, "/control/artifacts", {
    method: "POST",
    body: JSON.stringify({
      thread_id: threadId,
      kind: "patch",
      title: "Oversized artifact diff",
      file,
      body: "bounded",
      diff: `${diff}x`,
      base_source_sha256: digest,
      current_source: snapshot,
      operation_id: operationId("artifact-detail-oversized-diff"),
    }),
  });
  assert.equal(oversizedDiff.status, 422);
  assert.equal((await oversizedDiff.json()).error.code, "invalid_control_input");

  const driftResponse = await request(fixture.baseUrl, fixture.token, "/control/artifacts", {
    method: "POST",
    body: JSON.stringify({
      thread_id: threadId,
      kind: "inline_comment",
      title: "Drifted artifact",
      file,
      body: "Must not be accepted",
      base_source_sha256: digest,
      current_source: { ...snapshot, sha256: "b".repeat(64) },
      operation_id: operationId("artifact-detail-drift"),
    }),
  });
  const drift = await driftResponse.json();
  assert.equal(driftResponse.status, 409);
  assert.equal(drift.error.code, "artifact_source_drift");
  assert.equal(drift.error.evidence.expected.sha256, digest);
  assert.equal(drift.error.evidence.actual.sha256, "b".repeat(64));
  const inspected = await (await request(fixture.baseUrl, fixture.token, `/control/threads/${threadId}`)).json();
  assert.equal(inspected.source_drift[0].current.sha256, "b".repeat(64));
});

test("control contracts are typed, idempotent, registration-gated, and enforce the final prompt budget", { timeout: 30_000 }, async (t) => {
  const fixture = await launchProvider(t, { maximumPromptBytes: 1_000, stalePrompt: true });
  assert.equal(fs.existsSync(fixture.stalePrompt), false);

  const missing = await request(fixture.baseUrl, fixture.token, "/control/threads/not-registered");
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).error.code, "thread_not_found");

  const invalidShape = await request(fixture.baseUrl, fixture.token, "/control/register", {
    method: "POST",
    body: "[]",
  });
  assert.equal(invalidShape.status, 400);
  assert.equal((await invalidShape.json()).error.code, "invalid_request_shape");

  const threadId = "contract-thread";
  const registerOperation = operationId("register-contract");
  const registration = {
    thread_id: threadId,
    task_name: "contract checks",
    operation_id: registerOperation,
  };
  const registered = await request(fixture.baseUrl, fixture.token, "/control/register", {
    method: "POST",
    body: JSON.stringify(registration),
  });
  assert.equal(registered.status, 200);
  const replay = await request(fixture.baseUrl, fixture.token, "/control/register", {
    method: "POST",
    body: JSON.stringify(registration),
  });
  assert.equal(replay.status, 200);

  const conflict = await request(fixture.baseUrl, fixture.token, "/control/register", {
    method: "POST",
    body: JSON.stringify({ ...registration, task_name: "changed payload" }),
  });
  assert.equal(conflict.status, 409);
  assert.equal((await conflict.json()).error.code, "operation_conflict");

  const missingOperation = await request(fixture.baseUrl, fixture.token, "/control/checkpoint", {
    method: "POST",
    body: JSON.stringify({ thread_id: threadId, phase: "review", summary: "missing operation" }),
  });
  assert.equal(missingOperation.status, 422);
  assert.equal((await missingOperation.json()).error.code, "invalid_control_input");

  const tooLarge = await request(fixture.baseUrl, fixture.token, "/v1/responses", {
    method: "POST",
    body: JSON.stringify({
      model: "fable-native",
      client_metadata: { thread_id: threadId },
      input: [{ type: "message", role: "user", content: "small delegated request" }],
      tools: [],
    }),
  });
  const tooLargePayload = await tooLarge.json();
  assert.equal(tooLarge.status, 413, fixture.output());
  assert.equal(tooLargePayload.error.code, "input_too_large");
});

test("invalid subscription JSON and invalid subscription status fail as auth errors", { timeout: 30_000 }, async (t) => {
  for (const [name, authResponse] of [
    ["invalid-json", "{not-json\n"],
    ["invalid-status", `${JSON.stringify({ loggedIn: false, authMethod: "claude.ai" })}\n`],
  ]) {
    await t.test(name, async (subtest) => {
      const fixture = await launchProvider(subtest, { authResponse });
      const threadId = `auth-${name}`;
      const registered = await request(fixture.baseUrl, fixture.token, "/control/register", {
        method: "POST",
        body: JSON.stringify({
          thread_id: threadId,
          task_name: "auth contract",
          operation_id: operationId("register-auth"),
        }),
      });
      assert.equal(registered.status, 200);
      const response = await request(fixture.baseUrl, fixture.token, "/v1/responses", {
        method: "POST",
        body: JSON.stringify({
          model: "fable-native",
          client_metadata: { thread_id: threadId },
          input: [{ type: "message", role: "user", content: "verify auth" }],
          tools: [],
        }),
      });
      const payload = await response.json();
      assert.equal(response.status, 401, `${JSON.stringify(payload)}\n${fixture.output()}`);
      assert.equal(payload.error.code, "auth_failed");
    });
  }
});

test("provider startup quarantines a malformed lane map and remains healthy", { timeout: 10_000 }, async (t) => {
  const fixture = await launchProvider(t, { malformedThreadState: true });
  const health = await request(fixture.baseUrl, fixture.token, "/healthz");
  assert.equal(health.status, 200, fixture.output());
  const stateDirectory = path.join(fixture.providerRoot, "state");
  assert.equal(fs.existsSync(path.join(stateDirectory, "threads.json")), false);
  assert.equal(fs.readdirSync(stateDirectory).some((entry) => entry.startsWith("threads.json.corrupt-")), true);
});

test("provider rejects global and per-thread request backlog before serialization", { timeout: 30_000 }, async (t) => {
  const responseBody = (threadId, requestLabel = "hold this bounded request") => JSON.stringify({
    model: "fable-native",
    client_metadata: { thread_id: threadId },
    input: [{ type: "message", role: "user", content: requestLabel }],
    tools: [],
  });
  const register = async (fixture, threadId) => {
    const response = await request(fixture.baseUrl, fixture.token, "/control/register", {
      method: "POST",
      body: JSON.stringify({
        thread_id: threadId,
        task_name: "request capacity",
        operation_id: operationId("register-capacity"),
      }),
    });
    assert.equal(response.status, 200);
  };

  await t.test("global", async (subtest) => {
    const fixture = await launchProvider(subtest, {
      maximumConcurrentRequests: 1,
      maximumQueuedRequests: 0,
      maximumRequestsPerThread: 2,
      responseDelayMs: 500,
    });
    await register(fixture, "capacity-global-one");
    await register(fixture, "capacity-global-two");
    const first = request(fixture.baseUrl, fixture.token, "/v1/responses", {
      method: "POST",
      body: responseBody("capacity-global-one"),
    });
    await waitForFile(path.join(fixture.home, "fake-claude-argv.jsonl"));
    const rejected = await request(fixture.baseUrl, fixture.token, "/v1/responses", {
      method: "POST",
      body: responseBody("capacity-global-two"),
    });
    assert.equal(rejected.status, 503);
    assert.equal((await rejected.json()).error.code, "provider_queue_capacity_exceeded");
    assert.equal((await first).status, 200);
  });

  await t.test("per-thread", async (subtest) => {
    const fixture = await launchProvider(subtest, {
      maximumConcurrentRequests: 4,
      maximumQueuedRequests: 8,
      maximumRequestsPerThread: 1,
      responseDelayMs: 500,
    });
    await register(fixture, "capacity-thread");
    const first = request(fixture.baseUrl, fixture.token, "/v1/responses", {
      method: "POST",
      body: responseBody("capacity-thread"),
    });
    await waitForFile(path.join(fixture.home, "fake-claude-argv.jsonl"));
    const rejected = await request(fixture.baseUrl, fixture.token, "/v1/responses", {
      method: "POST",
      body: responseBody("capacity-thread", "a distinct queued turn"),
    });
    assert.equal(rejected.status, 503);
    assert.equal((await rejected.json()).error.code, "provider_thread_queue_capacity_exceeded");
    assert.equal((await first).status, 200);
  });
});

test("an aborted queued turn preserves the healthy result and lane from the active turn", { timeout: 30_000 }, async (t) => {
  const fixture = await launchProvider(t);
  const threadId = "queued-abort-thread";
  const registered = await request(fixture.baseUrl, fixture.token, "/control/register", {
    method: "POST",
    body: JSON.stringify({
      thread_id: threadId,
      task_name: "queued abort preservation",
      operation_id: operationId("queued-abort-register"),
    }),
  });
  assert.equal(registered.status, 200);
  const baseInput = [{ type: "message", role: "user", content: "establish the lane" }];
  const established = await request(fixture.baseUrl, fixture.token, "/v1/responses", {
    method: "POST",
    body: JSON.stringify({ model: "fable-native", client_metadata: { thread_id: threadId }, input: baseInput, tools: [] }),
  });
  assert.equal(established.status, 200, fixture.output());

  fs.writeFileSync(path.join(fixture.home, "fake-claude-delay-ms"), "700\n", { mode: 0o600 });
  const activeInput = [...baseInput, { type: "message", role: "user", content: "active turn" }];
  const active = request(fixture.baseUrl, fixture.token, "/v1/responses", {
    method: "POST",
    body: JSON.stringify({ model: "fable-native", client_metadata: { thread_id: threadId }, input: activeInput, tools: [] }),
  });
  await waitForLineCount(path.join(fixture.home, "fake-claude-argv.jsonl"), 6);
  const controller = new AbortController();
  const queued = request(fixture.baseUrl, fixture.token, "/v1/responses", {
    method: "POST",
    signal: controller.signal,
    body: JSON.stringify({
      model: "fable-native",
      client_metadata: { thread_id: threadId },
      input: [...activeInput, { type: "message", role: "user", content: "aborted queued turn" }],
      tools: [],
    }),
  });
  await new Promise((resolve) => setTimeout(resolve, 50));
  controller.abort();
  await assert.rejects(() => queued, (error) => error.name === "AbortError");
  assert.equal((await active).status, 200, fixture.output());
  await new Promise((resolve) => setTimeout(resolve, 100));

  const inspected = await (await request(fixture.baseUrl, fixture.token, `/control/threads/${threadId}`)).json();
  assert.equal(inspected.provider.phase, "completed");
  assert.equal(inspected.provider.failure, null);
  assert.equal(inspected.provider.continuity, "reused");
  const lanes = JSON.parse(fs.readFileSync(path.join(fixture.providerRoot, "state", "threads.json"), "utf8"));
  assert.equal(lanes[threadId].inputCount, activeInput.length);
});

test("a reused transcript timeout is retryable and invalidates the ambiguous lane", { timeout: 30_000 }, async (t) => {
  const fixture = await launchProvider(t, { timeoutMs: 1_500 });
  const threadId = "retryable-timeout-thread";
  await request(fixture.baseUrl, fixture.token, "/control/register", {
    method: "POST",
    body: JSON.stringify({
      thread_id: threadId,
      task_name: "retryable timeout",
      operation_id: operationId("timeout-register"),
    }),
  });
  const baseInput = [{ type: "message", role: "user", content: "establish timeout lane" }];
  assert.equal((await request(fixture.baseUrl, fixture.token, "/v1/responses", {
    method: "POST",
    body: JSON.stringify({ model: "fable-native", client_metadata: { thread_id: threadId }, input: baseInput, tools: [] }),
  })).status, 200);

  fs.writeFileSync(path.join(fixture.home, "fake-claude-delay-ms"), "4000\n", { mode: 0o600 });
  const timedInput = [...baseInput, { type: "message", role: "user", content: "must time out" }];
  const timed = await request(fixture.baseUrl, fixture.token, "/v1/responses", {
    method: "POST",
    body: JSON.stringify({ model: "fable-native", client_metadata: { thread_id: threadId }, input: timedInput, tools: [] }),
  });
  const failure = await timed.json();
  assert.equal(timed.status, 504, `${JSON.stringify(failure)}\n${fixture.output()}`);
  assert.equal(failure.error.code, "provider_timeout");
  assert.equal(failure.error.retryable, true);
  const inspected = await (await request(fixture.baseUrl, fixture.token, `/control/threads/${threadId}`)).json();
  assert.equal(inspected.provider.phase, "provider_timeout");
  assert.equal(inspected.provider.continuity, "invalidated");
  const lanes = JSON.parse(fs.readFileSync(path.join(fixture.providerRoot, "state", "threads.json"), "utf8"));
  assert.equal(Object.hasOwn(lanes, threadId), false);
});

test("SIGTERM aborts active work, reaps the interactive child, and exits within its grace bound", { timeout: 15_000 }, async (t) => {
  const fixture = await launchProvider(t, { responseDelayMs: 20_000 });
  const threadId = "sigterm-active-thread";
  await request(fixture.baseUrl, fixture.token, "/control/register", {
    method: "POST",
    body: JSON.stringify({
      thread_id: threadId,
      task_name: "SIGTERM cleanup",
      operation_id: operationId("sigterm-register"),
    }),
  });
  const response = request(fixture.baseUrl, fixture.token, "/v1/responses", {
    method: "POST",
    body: JSON.stringify({
      model: "fable-native",
      client_metadata: { thread_id: threadId },
      input: [{ type: "message", role: "user", content: "stay active until shutdown" }],
      tools: [],
    }),
  }).catch((error) => error);
  await waitForLineCount(path.join(fixture.home, "fake-claude-argv.jsonl"), 3);
  const interactivePid = Number((await waitForLineCount(path.join(fixture.home, "fake-claude-pids.jsonl"), 3)).at(-1));
  const startedAt = Date.now();
  fixture.child.kill("SIGTERM");
  await new Promise((resolve) => fixture.child.once("close", resolve));
  const elapsed = Date.now() - startedAt;
  await response;
  assert.ok(elapsed < 5_000, `provider took ${elapsed}ms to exit`);
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.throws(
    () => process.kill(interactivePid, 0),
    (error) => error.code === "ESRCH",
  );
});
