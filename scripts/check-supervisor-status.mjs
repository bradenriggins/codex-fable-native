import fs from "node:fs";

const [statusPath, timeoutText = "30000", pollText = "100"] = process.argv.slice(2);
const timeoutMs = Number(timeoutText);
const pollMs = Number(pollText);

if (!statusPath || !Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 60_000 ||
    !Number.isInteger(pollMs) || pollMs < 10 || pollMs > 1_000 || pollMs > timeoutMs) {
  throw new Error("usage: check-supervisor-status.mjs STATUS_PATH [TIMEOUT_MS] [POLL_MS]");
}

const deadline = Date.now() + timeoutMs;
while (true) {
  const stat = fs.lstatSync(statusPath, { throwIfNoEntry: false });
  if (stat) {
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 4096) {
      throw new Error("supervisor status is not a bounded regular file");
    }
    let status;
    try {
      status = JSON.parse(fs.readFileSync(statusPath, "utf8"));
    } catch {
      throw new Error("supervisor status is not valid JSON");
    }
    if (!status || Array.isArray(status) || typeof status !== "object" ||
        typeof status.code !== "string" || !/^[a-z0-9_]{1,80}$/.test(status.code) ||
        typeof status.checked_at !== "string" || !Number.isFinite(Date.parse(status.checked_at))) {
      throw new Error("supervisor status has an invalid shape");
    }
    if (status.code === "compatible_active") {
      process.stdout.write(`${JSON.stringify(status)}\n`);
      break;
    }
    if (status.code !== "lock_busy") {
      throw new Error(`supervisor rejected activation: ${status.code}`);
    }
  }
  if (Date.now() >= deadline) throw new Error("timed out waiting for compatible supervisor activation");
  await new Promise((resolve) => setTimeout(resolve, pollMs));
}
