import fs from "node:fs";
import path from "node:path";
import { ProviderError } from "./provider-errors.mjs";

export function readRequiredPrivateValue(filePath, name) {
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch (error) {
    throw new Error(`${name} is unavailable at ${filePath}: ${error}`);
  }
  if (!stat.isFile() || (stat.mode & 0o077) !== 0) throw new Error(`${name} must be a user-only regular file`);
  const value = fs.readFileSync(filePath, "utf8").trim();
  if (!value) throw new Error(`${name} is empty`);
  return value;
}
export function createProviderStorage({
  logFile,
  runRoot,
  maximumProviderLogBytes,
  maximumRetainedRuns,
  runRetentionMs,
}) {
  function rotateProviderLog() {
    let size = 0;
    try {
      size = fs.statSync(logFile).size;
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
    if (size < maximumProviderLogBytes) return;
    for (let index = 2; index >= 1; index -= 1) {
      const source = `${logFile}.${index}`;
      const destination = `${logFile}.${index + 1}`;
      if (fs.existsSync(source)) fs.renameSync(source, destination);
    }
    fs.renameSync(logFile, `${logFile}.1`);
  }

  function writeLog(entry) {
    rotateProviderLog();
    fs.appendFileSync(logFile, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`, { mode: 0o600 });
  }

  function pruneRunEvidence() {
    const now = Date.now();
    const runs = fs.readdirSync(runRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && entry.name.startsWith("fable-"))
      .map((entry) => {
        const runPath = path.join(runRoot, entry.name);
        return { runPath, modifiedAt: fs.statSync(runPath).mtimeMs };
      })
      .sort((left, right) => right.modifiedAt - left.modifiedAt);
    for (const [index, run] of runs.entries()) {
      if (index >= maximumRetainedRuns || now - run.modifiedAt > runRetentionMs) {
        fs.rmSync(run.runPath, { recursive: true, force: true });
      }
    }
  }

  function scrubStalePromptFiles() {
    for (const entry of fs.readdirSync(runRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || !entry.name.startsWith("fable-")) continue;
      fs.rmSync(path.join(runRoot, entry.name, "prompt.txt"), { force: true });
    }
  }

  return { pruneRunEvidence, scrubStalePromptFiles, writeLog };
}

function assertCount(value, name, { allowZero = false } = {}) {
  if (!Number.isSafeInteger(value) || value < (allowZero ? 0 : 1)) {
    throw new Error(`${name} must be ${allowZero ? "a non-negative" : "a positive"} integer`);
  }
  return value;
}

export class RequestCapacity {
  constructor({ maximumActive, maximumQueued, maximumPerThread }) {
    this.maximumTotal = assertCount(maximumActive, "maximumActive")
      + assertCount(maximumQueued, "maximumQueued", { allowZero: true });
    this.maximumPerThread = assertCount(maximumPerThread, "maximumPerThread");
    this.total = 0;
    this.byThread = new Map();
  }

  reserve(threadId) {
    const threadCount = this.byThread.get(threadId) || 0;
    if (threadCount >= this.maximumPerThread) {
      throw new ProviderError(
        `Fable provider per-thread active+queued limit of ${this.maximumPerThread} reached`,
        { code: "provider_thread_queue_capacity_exceeded", status: 503, retryable: true },
      );
    }
    if (this.total >= this.maximumTotal) {
      throw new ProviderError(
        `Fable provider global active+queued limit of ${this.maximumTotal} reached`,
        { code: "provider_queue_capacity_exceeded", status: 503, retryable: true },
      );
    }
    this.total += 1;
    this.byThread.set(threadId, threadCount + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.total -= 1;
      const remaining = (this.byThread.get(threadId) || 1) - 1;
      if (remaining === 0) this.byThread.delete(threadId);
      else this.byThread.set(threadId, remaining);
    };
  }
}
