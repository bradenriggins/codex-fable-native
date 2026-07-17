import { validateSubscriptionStatus } from "../provider/auth-policy.mjs";

let input = "";
for await (const chunk of process.stdin) input += chunk;

let status;
try {
  status = JSON.parse(input);
} catch {
  console.error("Claude auth status did not return JSON");
  process.exit(1);
}

try {
  validateSubscriptionStatus(status);
} catch (error) {
  console.error(error.message);
  process.exit(1);
}

console.log("Claude auth: claude.ai / firstParty / Max / no API key");
