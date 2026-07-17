import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { pathToFileURL } from "node:url";

export function escapeXml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

export function renderTemplateText(source, pairs) {
  let text = source;
  for (let index = 0; index < pairs.length; index += 2) {
    text = text.replaceAll(pairs[index], escapeXml(pairs[index + 1]));
  }
  if (/@[A-Z0-9_]+@/.test(text)) throw new Error("unresolved launchd template placeholder");
  return text;
}

export function renderRuntimeManifestText({
  customRuntime,
  bundledRuntime,
  expectedVersion,
  customSha256,
  bundledSha256,
  assetManifest,
  assetManifestSha256,
  assetCount,
  fableRolePath,
}) {
  if (
    !assetManifest ||
    !fableRolePath ||
    !path.isAbsolute(fableRolePath) ||
    !/^[a-f0-9]{64}$/.test(customSha256) ||
    !/^[a-f0-9]{64}$/.test(bundledSha256) ||
    !/^[a-f0-9]{64}$/.test(assetManifestSha256) ||
    !/^[1-9][0-9]*$/.test(String(assetCount))
  ) {
    throw new Error(
      "usage: render-install.mjs manifest destination custom bundled version custom_sha bundled_sha asset_manifest asset_manifest_sha asset_count fable_role_path",
    );
  }
  const providerOverride =
    'model_providers.fable_subscription={ name = "Fable subscription bridge", base_url = "http://127.0.0.1:42117/v1", wire_api = "responses", requires_openai_auth = false, env_http_headers = { "X-Codex-Fable-Native-Token" = "CODEX_FABLE_NATIVE_TOKEN" } }';
  const roleOverride =
    `agents.fable={ description = "Fable 5 through the signed-in Claude Max binary; read-only and Codex-tool mediated.", config_file = ${JSON.stringify(fableRolePath)}, nickname_candidates = [ "Fable" ] }`;
  const overridesSha256 = crypto
    .createHash("sha256")
    .update(`${providerOverride}\n${roleOverride}\n`)
    .digest("hex");
  const values = {
    custom_runtime: customRuntime,
    bundled_runtime: bundledRuntime,
    expected_version: expectedVersion,
    custom_sha256: customSha256,
    bundled_sha256: bundledSha256,
    asset_manifest: assetManifest,
    asset_manifest_sha256: assetManifestSha256,
    asset_count: String(assetCount),
    fable_role_path: fableRolePath,
    fable_provider_override: providerOverride,
    fable_role_override: roleOverride,
    fable_overrides_sha256: overridesSha256,
  };
  const entries = Object.entries(values)
    .map(([key, value]) => `    <key>${escapeXml(key)}</key>\n    <string>${escapeXml(value)}</string>`)
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n<dict>\n${entries}\n</dict>\n</plist>\n`;
}

function privateWrite(destination, text, mode) {
  fs.mkdirSync(path.dirname(destination), { recursive: true, mode: 0o700 });
  const temporary = `${destination}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, text, { mode });
  fs.renameSync(temporary, destination);
}

function main(argv) {
  const [mode, ...args] = argv;
  if (mode === "template") {
    const [source, destination, ...pairs] = args;
    if (!source || !destination || pairs.length % 2 !== 0) {
      throw new Error("usage: render-install.mjs template source destination token value ...");
    }
    const text = renderTemplateText(fs.readFileSync(source, "utf8"), pairs);
    privateWrite(destination, text, 0o644);
  } else if (mode === "manifest") {
    const [
      destination,
      customRuntime,
      bundledRuntime,
      expectedVersion,
      customSha256,
      bundledSha256,
      assetManifest,
      assetManifestSha256,
      assetCount,
      fableRolePath,
    ] = args;
    privateWrite(
      destination,
      renderRuntimeManifestText({
        customRuntime,
        bundledRuntime,
        expectedVersion,
        customSha256,
        bundledSha256,
        assetManifest,
        assetManifestSha256,
        assetCount,
        fableRolePath,
      }),
      0o600,
    );
  } else {
    throw new Error("render-install.mjs mode must be template or manifest");
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2));
}
