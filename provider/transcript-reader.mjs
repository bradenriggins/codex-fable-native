import fs from "node:fs/promises";
import path from "node:path";
import {
  BridgeAbortError,
  ModelDriftError,
  ProtocolViolationError,
  ProviderTimeoutError,
} from "./provider-errors.mjs";

const completedResponseMarker = /FABLE_NATIVE_RESPONSE_END:[0-9a-f-]{36}/;

function recordText(record) {
  return (record?.message?.content || [])
    .filter((block) => block?.type === "text" && typeof block.text === "string")
    .map((block) => block.text)
    .join("\n");
}

function isInferenceRecord(record) {
  if (record?.type !== "assistant" || record?.message?.role !== "assistant") return false;
  if (record.message.model !== "<synthetic>") return true;
  const usage = record.message.usage;
  const text = recordText(record);
  const zeroTokenRecord = usage?.input_tokens === 0 && usage?.output_tokens === 0;
  const nonInferenceRecord = record?.isApiErrorMessage === true || text === "No response requested.";
  return !zeroTokenRecord || !nonInferenceRecord;
}

export function createTranscriptReader({
  claudeProjectsRoot,
  extractEnvelope,
  resolvedModel,
  timeoutMs,
  maximumTranscriptBytes = 4 * 1024 * 1024,
}) {
  async function findTranscript(sessionId) {
    let projectDirs;
    try {
      projectDirs = await fs.readdir(claudeProjectsRoot, { withFileTypes: true });
    } catch (error) {
      if (error?.code === "ENOENT") return null;
      throw error;
    }
    for (const projectDir of projectDirs) {
      if (!projectDir.isDirectory()) continue;
      const candidate = path.join(claudeProjectsRoot, projectDir.name, `${sessionId}.jsonl`);
      try {
        if ((await fs.stat(candidate)).isFile()) return candidate;
      } catch (error) {
        if (error?.code !== "ENOENT") throw error;
      }
    }
    return null;
  }

  async function appendTranscriptRecords(reader, sessionId) {
    if (!reader.transcript) reader.transcript = await findTranscript(sessionId);
    if (!reader.transcript) return;
    let stat;
    try {
      stat = await fs.stat(reader.transcript);
    } catch (error) {
      if (error?.code === "ENOENT") {
        reader.transcript = null;
        reader.offset = 0;
        reader.carry = "";
        reader.records = [];
        reader.recordBytes = 0;
        return;
      }
      throw error;
    }

    let start = reader.offset;
    let discardPartialLine = false;
    if (!reader.initialized || stat.size < reader.offset || stat.size - reader.offset > maximumTranscriptBytes) {
      start = Math.max(0, stat.size - maximumTranscriptBytes);
      discardPartialLine = start > 0;
      reader.carry = "";
      reader.records = [];
      reader.recordBytes = 0;
      reader.initialized = true;
    }
    if (stat.size <= start) {
      reader.offset = stat.size;
      return;
    }

    const length = stat.size - start;
    const buffer = Buffer.allocUnsafe(length);
    const handle = await fs.open(reader.transcript, "r");
    try {
      await handle.read(buffer, 0, length, start);
    } finally {
      await handle.close();
    }
    const lines = `${reader.carry}${buffer.toString("utf8")}`.split("\n");
    reader.carry = lines.pop() || "";
    if (discardPartialLine) lines.shift();
    reader.offset = stat.size;

    for (const line of lines) {
      if (!line.trim()) continue;
      let record;
      try {
        record = JSON.parse(line);
      } catch {
        continue;
      }
      if (!isInferenceRecord(record)) continue;
      const bytes = Buffer.byteLength(line);
      reader.records.push({ record, bytes });
      reader.recordBytes += bytes;
      while (reader.recordBytes > maximumTranscriptBytes && reader.records.length > 1) {
        reader.recordBytes -= reader.records.shift().bytes;
      }
    }
  }

  function transcriptResult(reader, sessionId, requestId, allowedTools) {
    if (reader.records.length === 0) return null;
    const targetEnd = `FABLE_NATIVE_RESPONSE_END:${requestId}`;
    let responseEnd = -1;
    for (let index = reader.records.length - 1; index >= 0; index -= 1) {
      if (recordText(reader.records[index].record).includes(targetEnd)) {
        responseEnd = index;
        break;
      }
    }
    if (responseEnd < 0) {
      let responseStart = 0;
      for (let index = reader.records.length - 1; index >= 0; index -= 1) {
        if (completedResponseMarker.test(recordText(reader.records[index].record))) {
          responseStart = index + 1;
          break;
        }
      }
      const completedWithoutEnvelope = reader.records
        .slice(responseStart)
        .some(({ record }) => (
          record?.message?.stop_reason === "end_turn"
          && recordText(record).trim().length > 0
        ));
      if (completedWithoutEnvelope) {
        throw new ProtocolViolationError(
          `Fable ended the turn without the required native response envelope for ${requestId}`,
        );
      }
      return null;
    }
    let responseStart = 0;
    for (let index = responseEnd - 1; index >= 0; index -= 1) {
      if (completedResponseMarker.test(recordText(reader.records[index].record))) {
        responseStart = index + 1;
        break;
      }
    }
    const responseRecords = reader.records.slice(responseStart, responseEnd + 1).map((item) => item.record);
    const models = [...new Set(responseRecords.map((record) => record?.message?.model).filter(Boolean))];
    const unexpected = models.filter((model) => model !== resolvedModel);
    if (unexpected.length > 0) {
      throw new ModelDriftError(`Resolved-model violation: required ${resolvedModel}, observed ${unexpected.join(", ")}`);
    }
    const text = responseRecords.map(recordText).filter(Boolean).join("\n");
    const envelope = extractEnvelope(text, requestId, allowedTools);
    if (!envelope) return null;
    if (models.length !== 1 || models[0] !== resolvedModel) {
      throw new ModelDriftError(`Fable identity was not proven in the transcript for ${sessionId}`);
    }
    const tokenUsage = responseRecords.reduce(
      (total, record) => {
        const usage = record?.message?.usage || {};
        total.input_tokens += Number(usage.input_tokens || 0);
        total.output_tokens += Number(usage.output_tokens || 0);
        total.total_tokens += Number(usage.input_tokens || 0) + Number(usage.output_tokens || 0);
        return total;
      },
      { input_tokens: 0, output_tokens: 0, total_tokens: 0 },
    );
    return { envelope, transcript: reader.transcript, models, tokenUsage };
  }

  function waitForTranscriptResult(sessionId, requestId, allowedTools, signal) {
    const startedAt = Date.now();
    const reader = {
      transcript: null,
      initialized: false,
      offset: 0,
      carry: "",
      records: [],
      recordBytes: 0,
    };
    return new Promise((resolve, reject) => {
      let timer;
      let settled = false;
      const finish = (callback, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        callback(value);
      };
      const onAbort = () => finish(reject, new BridgeAbortError(`Fable request ${requestId} was interrupted`));
      const poll = async () => {
        try {
          await appendTranscriptRecords(reader, sessionId);
          const result = transcriptResult(reader, sessionId, requestId, allowedTools);
          if (result) {
            finish(resolve, result);
            return;
          }
        } catch (error) {
          finish(reject, error);
          return;
        }
        if (Date.now() - startedAt >= timeoutMs) {
          finish(reject, new ProviderTimeoutError(`Timed out waiting for Fable transcript result for ${sessionId}`));
          return;
        }
        timer = setTimeout(poll, 250);
      };
      if (signal?.aborted) {
        onAbort();
        return;
      }
      signal?.addEventListener("abort", onAbort, { once: true });
      void poll();
    });
  }

  return { waitForTranscriptResult };
}
