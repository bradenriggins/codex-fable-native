#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const home = process.env.HOME;
fs.appendFileSync(path.join(home, "fake-claude-argv.jsonl"), `${JSON.stringify(args)}\n`, { mode: 0o600 });
fs.appendFileSync(path.join(home, "fake-claude-pids.jsonl"), `${process.pid}\n`, { mode: 0o600 });

if (args[0] === "auth" && args[1] === "status") {
  const override = path.join(home, "fake-claude-auth-response");
  if (fs.existsSync(override)) {
    process.stdout.write(fs.readFileSync(override));
    process.exit(0);
  }
  process.stdout.write(`${JSON.stringify({
    loggedIn: true,
    authMethod: "claude.ai",
    subscriptionType: "max",
    apiProvider: "firstParty",
    apiKey: null,
  })}\n`);
  process.exit(0);
}

if (args[0] === "--version") {
  process.stdout.write("fake-claude 1.0\n");
  process.exit(0);
}

const sessionFlag = args.indexOf("--session-id");
const resumeFlag = args.indexOf("--resume");
const sessionId = sessionFlag >= 0 ? args[sessionFlag + 1] : args[resumeFlag + 1];
if (!sessionId) process.exit(64);

if (process.stdin.isTTY) process.stdin.setRawMode(true);
process.stdout.write("\n$");
let prompt = "";
let completed = false;
let timer;
let pasteRendered = false;
const delayFile = path.join(home, "fake-claude-delay-ms");
const responseDelayMs = fs.existsSync(delayFile) ? Number(fs.readFileSync(delayFile, "utf8").trim()) : 30;

function writeTranscript() {
  if (completed) return;
  const match = prompt.match(/FABLE_NATIVE_RESPONSE_BEGIN:([0-9a-f-]{36})/);
  if (!match) return;
  completed = true;
  const requestId = match[1];
  fs.appendFileSync(
    path.join(home, "fake-claude-prompts.jsonl"),
    `${JSON.stringify({
      prompt,
      prompt_file_exists_when_received: fs.existsSync(process.env.FABLE_PROMPT_FILE || ""),
    })}\n`,
    { mode: 0o600 },
  );
  const project = path.join(home, ".claude", "projects", "fake");
  fs.mkdirSync(project, { recursive: true, mode: 0o700 });
  const envelopesFile = path.join(home, "fake-claude-envelopes.json");
  const responseIndexFile = path.join(home, "fake-claude-response-index");
  const responseIndex = fs.existsSync(responseIndexFile)
    ? Number(fs.readFileSync(responseIndexFile, "utf8").trim())
    : 0;
  const configuredEnvelopes = fs.existsSync(envelopesFile)
    ? JSON.parse(fs.readFileSync(envelopesFile, "utf8"))
    : [];
  const envelope = configuredEnvelopes[responseIndex] || { kind: "final", text: "fake native Fable response" };
  fs.writeFileSync(responseIndexFile, `${responseIndex + 1}\n`, { mode: 0o600 });
  const text = `FABLE_NATIVE_RESPONSE_BEGIN:${requestId}\n${JSON.stringify(envelope)}\nFABLE_NATIVE_RESPONSE_END:${requestId}`;
  const record = {
    type: "assistant",
    message: {
      role: "assistant",
      model: "claude-fable-5",
      usage: { input_tokens: 10, output_tokens: 5 },
      content: [{ type: "text", text }],
    },
  };
  fs.appendFileSync(path.join(project, `${sessionId}.jsonl`), `${JSON.stringify(record)}\n`, { mode: 0o600 });
}

process.stdin.on("data", (chunk) => {
  prompt += chunk.toString("utf8");
  if (!pasteRendered && prompt.includes("\u001b[201~")) {
    pasteRendered = true;
    process.stdout.write("[Pasted text #1 +1 lines]");
  }
  if (!prompt.includes("\r")) return;
  clearTimeout(timer);
  timer = setTimeout(writeTranscript, Number.isFinite(responseDelayMs) ? responseDelayMs : 30);
});
process.stdin.resume();
setInterval(() => {}, 1_000);
