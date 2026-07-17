import fs from "node:fs";
import http from "node:http";

const [tokenFile, instanceFile, expectedClaudeVersion] = process.argv.slice(2);
if (!tokenFile || !instanceFile || !expectedClaudeVersion) {
  console.error("usage: check-health.mjs token-file instance-file expected-claude-version");
  process.exit(64);
}

const token = fs.readFileSync(tokenFile, "utf8").trim();
const instanceId = fs.readFileSync(instanceFile, "utf8").trim();

const payload = await new Promise((resolve, reject) => {
  const request = http.get(
    "http://127.0.0.1:42117/healthz",
    {
      headers: {
        Host: "127.0.0.1:42117",
        "X-Codex-Fable-Native-Token": token,
      },
      timeout: 2_000,
    },
    (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk) => {
        body += chunk;
        if (body.length > 64 * 1024) request.destroy(new Error("health response is too large"));
      });
      response.on("end", () => {
        if (response.statusCode !== 200) return reject(new Error(`health status ${response.statusCode}`));
        try {
          resolve(JSON.parse(body));
        } catch (error) {
          reject(error);
        }
      });
    },
  );
  request.on("timeout", () => request.destroy(new Error("health request timed out")));
  request.on("error", reject);
});

if (
  payload.ok !== true ||
  payload.provider !== "fable-native" ||
  payload.protocol_version !== 1 ||
  payload.instance_id !== instanceId ||
  payload.model !== "claude-fable-5" ||
  payload.effort !== "max" ||
  payload.claude_version !== expectedClaudeVersion
) {
  throw new Error(`unexpected native Fable health identity: ${JSON.stringify(payload)}`);
}

console.log(`Fable provider: ${payload.instance_id} / ${payload.model} / ${payload.effort}`);
