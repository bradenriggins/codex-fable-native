import crypto from "node:crypto";
import { InputTooLargeError, ProviderError } from "./provider-errors.mjs";

function isPlainObject(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export function createHttpBoundary({ providerToken, maximumRequestBytes }) {
  function tokenMatches(candidate) {
    if (typeof candidate !== "string") return false;
    const left = Buffer.from(candidate);
    const right = Buffer.from(providerToken);
    return left.length === right.length && crypto.timingSafeEqual(left, right);
  }

  function requestAuthorized(req) {
    const host = req.headers.host || "";
    const origin = req.headers.origin;
    if (!/^127\.0\.0\.1(?::\d+)?$/.test(host) && !/^localhost(?::\d+)?$/.test(host)) return false;
    if (origin && origin !== "null") return false;
    return tokenMatches(req.headers["x-codex-fable-native-token"]);
  }

  async function readJsonBody(req, limit = maximumRequestBytes) {
    const chunks = [];
    let length = 0;
    for await (const chunk of req) {
      length += chunk.length;
      if (length > limit) throw new InputTooLargeError(`Request body exceeds ${limit} bytes`);
      chunks.push(chunk);
    }
    const raw = Buffer.concat(chunks).toString("utf8");
    try {
      const body = JSON.parse(raw);
      if (!isPlainObject(body)) {
        throw new ProviderError("request body must be a JSON object", { code: "invalid_request_shape", status: 400 });
      }
      return { body, raw };
    } catch (error) {
      if (error instanceof ProviderError) throw error;
      throw new ProviderError(`invalid JSON: ${error}`, { code: "invalid_json", status: 400 });
    }
  }

  return { readJsonBody, requestAuthorized };
}

export function responseReplayIdentity(body, attestation, requestSha256) {
  const requestId = body?.client_metadata?.operation_id ?? body?.client_metadata?.request_id ?? null;
  if (requestId !== null && (typeof requestId !== "string" || !/^[A-Za-z0-9._-]{1,128}$/.test(requestId))) {
    throw new ProviderError("client response operation identity is invalid", {
      code: "response_identity_invalid",
      status: 422,
    });
  }
  const secondRequestId = body?.client_metadata?.operation_id && body?.client_metadata?.request_id;
  if (secondRequestId && body.client_metadata.operation_id !== body.client_metadata.request_id) {
    throw new ProviderError("client response operation identities disagree", {
      code: "response_identity_invalid",
      status: 422,
    });
  }
  return requestId
    ? `${attestation.operationIdentity}:operation:${requestId}`
    : `${attestation.operationIdentity}:request:${requestSha256}`;
}
