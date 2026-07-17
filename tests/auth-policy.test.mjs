import assert from "node:assert/strict";
import test from "node:test";
import { subscriptionOnlyEnv, validateSubscriptionStatus } from "../provider/auth-policy.mjs";

test("subscription environment is allowlisted and strips billable transport overrides", () => {
  const env = subscriptionOnlyEnv({
    HOME: "/attacker/home",
    PATH: "/safe/bin",
    LANG: "en_US.UTF-8",
    ANTHROPIC_API_KEY: "secret",
    ANTHROPIC_BASE_URL: "https://example.invalid",
    ANTHROPIC_CUSTOM_HEADERS: "x-secret: value",
    HTTPS_PROXY: "http://proxy.invalid",
    NODE_EXTRA_CA_CERTS: "/tmp/ca.pem",
  });

  assert.equal(env.PATH, "/safe/bin");
  assert.equal(env.LANG, "en_US.UTF-8");
  assert.equal(env.NO_COLOR, "1");
  assert.equal(env.CLAUDE_CODE_SAFE_MODE, "1");
  assert.equal(env.ANTHROPIC_API_KEY, undefined);
  assert.equal(env.ANTHROPIC_BASE_URL, undefined);
  assert.equal(env.ANTHROPIC_CUSTOM_HEADERS, undefined);
  assert.equal(env.HTTPS_PROXY, undefined);
  assert.equal(env.NODE_EXTRA_CA_CERTS, undefined);
});

test("only first-party signed-in Claude Max status is accepted", () => {
  const valid = {
    loggedIn: true,
    authMethod: "claude.ai",
    subscriptionType: "max",
    apiProvider: "firstParty",
    apiKey: null,
  };
  assert.deepEqual(validateSubscriptionStatus(valid), {
    authMethod: "claude.ai",
    subscriptionType: "max",
    apiProvider: "firstParty",
  });

  for (const invalid of [
    null,
    [],
    "signed-in",
    { ...valid, loggedIn: false },
    { ...valid, authMethod: "api_key" },
    { ...valid, subscriptionType: "pro" },
    { ...valid, apiProvider: "thirdParty" },
    { ...valid, apiKey: "sk-ant-test" },
  ]) {
    assert.throws(() => validateSubscriptionStatus(invalid), /requires the regular signed-in Claude Max account/);
  }
});
