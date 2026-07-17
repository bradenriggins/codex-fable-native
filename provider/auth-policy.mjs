import os from "node:os";
import { execFile } from "node:child_process";
import { AuthFailureError, BridgeAbortError, CompatibilityError } from "./provider-errors.mjs";

const safeEnvironmentKeys = [
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "LOGNAME",
  "PATH",
  "SHELL",
  "TERM",
  "TMPDIR",
  "USER",
];

export function subscriptionOnlyEnv(source = process.env) {
  const env = {};
  for (const key of safeEnvironmentKeys) {
    if (typeof source[key] === "string" && source[key]) env[key] = source[key];
  }
  env.HOME = os.homedir();
  env.PATH ||= `${env.HOME}/.local/bin:/opt/homebrew/bin:/usr/bin:/bin`;
  env.NO_COLOR = "1";
  env.CLAUDE_CODE_SAFE_MODE = "1";
  return env;
}
export function validateSubscriptionStatus(status) {
  const plainStatus = status !== null && typeof status === "object" && !Array.isArray(status)
    && [Object.prototype, null].includes(Object.getPrototypeOf(status));
  if (
    !plainStatus ||
    status?.loggedIn !== true ||
    status?.authMethod !== "claude.ai" ||
    status?.subscriptionType !== "max" ||
    status?.apiProvider !== "firstParty" ||
    status?.apiKey
  ) {
    throw new Error(
      "Subscription preflight failed: the bridge requires the regular signed-in Claude Max account with no API key",
    );
  }
  return {
    authMethod: status.authMethod,
    subscriptionType: status.subscriptionType,
    apiProvider: status.apiProvider,
  };
}

function execFileP(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    execFile(command, args, options, (error, stdout, stderr) => {
      if (error) {
        error.stdout = stdout;
        error.stderr = stderr;
        reject(error);
        return;
      }
      resolve({ stdout, stderr });
    });
  });
}

function interrupted(error, signal) {
  return signal?.aborted || error?.name === "AbortError" || error?.code === "ABORT_ERR";
}

export function createProviderPreflight({ claudeBinary, expectedClaudeVersion, authTimeoutMs }) {
  async function assertSubscriptionAuth(signal) {
    try {
      const { stdout } = await execFileP(claudeBinary, ["auth", "status"], {
        env: subscriptionOnlyEnv(),
        timeout: authTimeoutMs,
        signal,
        maxBuffer: 64 * 1024,
      });
      return validateSubscriptionStatus(JSON.parse(stdout));
    } catch (error) {
      if (interrupted(error, signal)) {
        throw new BridgeAbortError("The native Fable request was interrupted during authentication", {
          invalidateLane: false,
        });
      }
      throw new AuthFailureError(`Claude subscription preflight failed: ${error.message}`);
    }
  }

  async function assertClaudeVersion(signal) {
    if (!expectedClaudeVersion) return null;
    let stdout;
    try {
      ({ stdout } = await execFileP(claudeBinary, ["--version"], {
        env: subscriptionOnlyEnv(),
        timeout: authTimeoutMs,
        signal,
        maxBuffer: 16 * 1024,
      }));
    } catch (error) {
      if (interrupted(error, signal)) {
        throw new BridgeAbortError("The native Fable request was interrupted during version verification", {
          invalidateLane: false,
        });
      }
      throw error;
    }
    const actual = stdout.trim();
    if (actual !== expectedClaudeVersion) {
      throw new CompatibilityError(`Claude CLI changed: expected ${expectedClaudeVersion}, observed ${actual}`);
    }
    return actual;
  }

  return { assertClaudeVersion, assertSubscriptionAuth };
}
