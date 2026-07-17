import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ProtocolViolationError } from "./provider-errors.mjs";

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

function inputHashChain(input, length = input.length) {
  let digest = "0".repeat(64);
  for (const item of input.slice(0, length)) {
    digest = crypto.createHash("sha256").update(`${digest}\n${canonicalJson(item)}`).digest("hex");
  }
  return digest;
}

export function createThreadLaneState(stateFile) {
  function load() {
    try {
      const value = JSON.parse(fs.readFileSync(stateFile, "utf8"));
      if (!isPlainObject(value)) throw new Error("thread map must be a JSON object");
      for (const [key, lane] of Object.entries(value)) {
        if (
          !/^[A-Za-z0-9._-]{1,128}$/.test(key) ||
          ["__proto__", "prototype", "constructor"].includes(key) ||
          !isPlainObject(lane)
        ) {
          throw new Error(`invalid durable lane ${JSON.stringify(key)}`);
        }
        if (typeof lane.sessionId !== "string" || typeof lane.name !== "string") {
          throw new Error(`durable lane ${key} is missing its session identity`);
        }
        const currentSchema = Number.isSafeInteger(lane.inputCount)
          && lane.inputCount >= 0
          && /^[a-f0-9]{64}$/.test(lane.inputHashChainSha256 || "");
        const legacySchema = lane.lastInputFingerprint === null
          || lane.lastInputFingerprint === undefined
          || /^[a-f0-9]{64}$/.test(lane.lastInputFingerprint);
        if (!currentSchema && !legacySchema) {
          throw new Error(`durable lane ${key} has an invalid input commitment`);
        }
      }
      return value;
    } catch (error) {
      if (error?.code === "ENOENT") return {};
      fs.mkdirSync(path.dirname(stateFile), { recursive: true, mode: 0o700 });
      const quarantine = `${stateFile}.corrupt-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
      try {
        fs.renameSync(stateFile, quarantine);
      } catch {}
      return {};
    }
  }

  const lanes = load();

  function save() {
    const temporary = `${stateFile}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, `${JSON.stringify(lanes, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(temporary, stateFile);
  }

  function threadKey(body) {
    return (
      body?.client_metadata?.thread_id ||
      body?.client_metadata?.session_id ||
      body?.prompt_cache_key ||
      `anonymous-${crypto.createHash("sha256").update(JSON.stringify(body?.input || [])).digest("hex").slice(0, 24)}`
    );
  }

  function conversationCursor(body, existing) {
    const input = Array.isArray(body?.input) ? body.input : [];
    if (!existing) {
      return { inputStart: 0, continuity: "new", resetLane: false };
    }
    if (!Number.isSafeInteger(existing.inputCount) || existing.inputCount < 0
      || !/^[a-f0-9]{64}$/.test(existing.inputHashChainSha256 || "")) {
      return { inputStart: 0, continuity: existing ? "reconstructed" : "new", resetLane: Boolean(existing) };
    }
    if (input.length < existing.inputCount
      || inputHashChain(input, existing.inputCount) !== existing.inputHashChainSha256) {
      return { inputStart: 0, continuity: "reconstructed", resetLane: true };
    }
    return { inputStart: existing.inputCount, continuity: "reused", resetLane: false };
  }

  function committedInput(body) {
    const input = Array.isArray(body?.input) ? body.input : [];
    return { inputCount: input.length, inputHashChainSha256: inputHashChain(input) };
  }

  function assertProgressBoundary(existing, envelope) {
    if (envelope.kind !== "progress") return;
    if (existing?.lastEnvelopeKind === "progress") throw new ProtocolViolationError(
      "Fable returned consecutive progress updates without evidence or a tool boundary",
    );
    if (Number(existing?.progressCount || 0) >= 31) throw new ProtocolViolationError(
      "Fable exceeded the bounded native progress-update budget",
    );
  }

  return { assertProgressBoundary, committedInput, conversationCursor, lanes, save, threadKey };
}
