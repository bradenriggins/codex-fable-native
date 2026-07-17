import fs from "node:fs";
import path from "node:path";

const [destination, code, detail = ""] = process.argv.slice(2);
if (!destination || !/^[a-z0-9_]{1,80}$/.test(code || "")) {
  throw new Error("usage: write-supervisor-status.mjs DESTINATION REASON_CODE [DETAIL]");
}
fs.mkdirSync(path.dirname(destination), { recursive: true, mode: 0o700 });
const temporary = `${destination}.${process.pid}.tmp`;
fs.writeFileSync(temporary, `${JSON.stringify({ code, detail: detail.slice(0, 500), checked_at: new Date().toISOString() })}\n`, { mode: 0o600 });
fs.renameSync(temporary, destination);
