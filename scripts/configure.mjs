import fs from "node:fs";
import path from "node:path";

const configPath = process.argv[2];
if (!configPath) {
  console.error("usage: configure.mjs /path/to/config.toml");
  process.exit(64);
}

let text = fs.existsSync(configPath) ? fs.readFileSync(configPath, "utf8") : "";
if (/^\s*\[agents\.default\]\s*$/m.test(text)) {
  console.error("Refusing to install while [agents.default] exists; audit that override manually first");
  process.exit(1);
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function upsertSection(source, name, entries) {
  const lines = source.replace(/\n$/, "").split("\n");
  if (lines.length === 1 && lines[0] === "") lines.length = 0;
  const header = `[${name}]`;
  const headerIndexes = lines
    .map((line, index) => (line.trim() === header ? index : -1))
    .filter((index) => index >= 0);
  if (headerIndexes.length > 1) throw new Error(`duplicate ${header} sections`);
  if (headerIndexes.length === 0) {
    if (lines.length && lines.at(-1) !== "") lines.push("");
    lines.push(header);
    for (const [key, value] of entries) lines.push(`${key} = ${value}`);
    return `${lines.join("\n")}\n`;
  }

  const start = headerIndexes[0];
  let end = lines.findIndex((line, index) => index > start && /^\s*\[.+\]\s*$/.test(line));
  if (end < 0) end = lines.length;
  for (const [key, value] of entries) {
    const keyPattern = new RegExp(`^\\s*${escapeRegExp(key)}\\s*=`);
    const matches = [];
    for (let index = start + 1; index < end; index += 1) {
      if (keyPattern.test(lines[index])) matches.push(index);
    }
    if (matches.length > 1) throw new Error(`duplicate ${key} in ${header}`);
    const replacement = `${key} = ${value}`;
    if (matches.length === 1) {
      lines[matches[0]] = replacement;
    } else {
      lines.splice(end, 0, replacement);
      end += 1;
    }
  }
  return `${lines.join("\n")}\n`;
}

text = upsertSection(text, "features", [
  ["multi_agent", "true"],
  ["enable_fanout", "true"],
]);
text = upsertSection(text, "features.multi_agent_v2", [
  ["enabled", "true"],
  ["max_concurrent_threads_per_session", "10"],
  ["hide_spawn_agent_metadata", "true"],
]);
text = upsertSection(text, "model_providers.fable_subscription", [
  ["name", '"Fable subscription bridge"'],
  ["base_url", '"http://127.0.0.1:42117/v1"'],
  ["wire_api", '"responses"'],
  ["requires_openai_auth", "false"],
]);
text = upsertSection(text, "agents.fable", [
  ["description", '"Fable 5 at max effort through the signed-in Claude Max binary; read-only and Codex-tool mediated."'],
  ["config_file", '"./agents/fable.toml"'],
  ["nickname_candidates", '[ "Fable" ]'],
]);

fs.mkdirSync(path.dirname(configPath), { recursive: true, mode: 0o700 });
if (fs.existsSync(configPath)) {
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  fs.copyFileSync(configPath, `${configPath}.backup-${timestamp}`);
}
const temporary = `${configPath}.${process.pid}.tmp`;
fs.writeFileSync(temporary, text, { mode: 0o600 });
fs.renameSync(temporary, configPath);
console.log(`Configured ${configPath}`);
