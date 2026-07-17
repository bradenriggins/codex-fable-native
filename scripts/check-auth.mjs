let input = "";
for await (const chunk of process.stdin) input += chunk;

let status;
try {
  status = JSON.parse(input);
} catch {
  console.error("Claude auth status did not return JSON");
  process.exit(1);
}

if (
  status.loggedIn !== true ||
  status.authMethod !== "claude.ai" ||
  status.apiProvider !== "firstParty" ||
  status.subscriptionType !== "max" ||
  status.apiKey
) {
  console.error("Requires the regular signed-in Claude Max account with no API key");
  process.exit(1);
}

console.log("Claude auth: claude.ai / firstParty / Max / no API key");
