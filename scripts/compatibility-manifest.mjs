import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const SHA256 = /^[a-f0-9]{64}$/;
const SAFE_ID = /^[A-Za-z0-9._+-]{1,160}$/;
const MODES = new Set(["0444", "0555"]);

export function isSafeRelativePath(value) {
  if (typeof value !== "string" || value.length === 0 || value.length > 512) return false;
  if (value.includes("\0") || value.includes("\\") || path.posix.isAbsolute(value)) return false;
  const normalized = path.posix.normalize(value);
  return normalized === value && !normalized.startsWith("../") && normalized !== ".." && !value.includes("//");
}

function readRegularFileOnce(file, label, { maximumSize, exactSize } = {}) {
  if (!file) throw new Error(`${label} file is missing`);
  let descriptor;
  try {
    descriptor = fs.openSync(file, "r");
  } catch {
    throw new Error(`${label} file is missing`);
  }
  try {
    const stat = fs.fstatSync(descriptor);
    if (!stat.isFile()) throw new Error(`${label} file is missing`);
    if (maximumSize != null && stat.size > maximumSize) throw new Error(`${label} is too large`);
    if (exactSize != null && stat.size !== exactSize) throw new Error("compatibility manifest signature is invalid");
    return fs.readFileSync(descriptor);
  } finally {
    fs.closeSync(descriptor);
  }
}

export function verifyDetachedSignature(manifestPath, signaturePath, publicKeyPath) {
  const manifestBytes = readRegularFileOnce(manifestPath, "compatibility manifest", { maximumSize: 2 * 1024 * 1024 });
  const signatureBytes = readRegularFileOnce(signaturePath, "signature", { exactSize: 64 });
  const publicKeyBytes = readRegularFileOnce(publicKeyPath, "compatibility public key", { maximumSize: 16 * 1024 });
  let valid = false;
  try {
    valid = crypto.verify(null, manifestBytes, publicKeyBytes, signatureBytes);
  } catch {
    valid = false;
  }
  if (!valid) throw new Error("compatibility manifest signature is invalid");
  return manifestBytes;
}

function requireString(value, label, pattern = SAFE_ID) {
  if (typeof value !== "string" || !pattern.test(value)) throw new Error(`${label} is invalid`);
}

function requireObjectKeys(value, label, allowed, required = allowed) {
  if (!value || Array.isArray(value) || typeof value !== "object") throw new Error(`${label} is invalid`);
  for (const key of Object.keys(value)) if (!allowed.includes(key)) throw new Error(`unknown ${label} field: ${key}`);
  for (const key of required) if (!Object.hasOwn(value, key)) throw new Error(`${label}.${key} is missing`);
}

export function validateManifest(manifest, options = {}) {
  if (!manifest || Array.isArray(manifest) || typeof manifest !== "object") throw new Error("manifest root must be an object");
  const allowedRoot = new Set([
    "schema_version", "release_serial", "package_version", "status", "issued_at", "expires_at",
    "chatgpt", "bundled_codex", "claude", "upstream", "fable_protocol_version", "artifacts", "assets",
  ]);
  for (const key of Object.keys(manifest)) if (!allowedRoot.has(key)) throw new Error(`unknown manifest field: ${key}`);
  if (manifest.schema_version !== 1) throw new Error("unsupported manifest schema_version");
  if (!Number.isSafeInteger(manifest.release_serial) || manifest.release_serial < 1) throw new Error("release_serial is invalid");
  if (manifest.status !== "active") {
    if (manifest.status === "revoked") throw new Error("compatibility manifest is revoked");
    throw new Error("compatibility manifest status is invalid");
  }
  requireString(manifest.package_version, "package_version", /^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][A-Za-z0-9.-]+)?$/);
  const issued = Date.parse(manifest.issued_at);
  const expires = Date.parse(manifest.expires_at);
  const now = options.now ?? Date.now();
  if (!Number.isFinite(issued) || !Number.isFinite(expires) || expires <= issued) throw new Error("manifest validity interval is invalid");
  if (issued > now + 5 * 60_000) throw new Error("compatibility manifest is not yet valid");
  if (expires <= now) throw new Error("compatibility manifest is expired");
  if (options.minimumSerial != null && (!Number.isSafeInteger(options.minimumSerial) || options.minimumSerial < 0)) {
    throw new Error("minimum release serial is invalid");
  }
  if (options.minimumSerial != null && manifest.release_serial < options.minimumSerial) {
    throw new Error(`compatibility manifest rollback rejected: serial ${manifest.release_serial} is below ${options.minimumSerial}`);
  }
  if (options.minimumSerialManifestSha256 != null) {
    requireString(options.minimumSerialManifestSha256, "minimum serial manifest sha256", SHA256);
    if (options.minimumSerial == null) throw new Error("minimum serial manifest sha256 requires minimum release serial");
    if (manifest.release_serial === options.minimumSerial) {
      requireString(options.manifestSha256, "manifest sha256", SHA256);
      if (options.manifestSha256 !== options.minimumSerialManifestSha256) {
        throw new Error(`release serial ${manifest.release_serial} is already bound to a different manifest`);
      }
    }
  }

  const { chatgpt, bundled_codex: bundled, claude, upstream, artifacts } = manifest;
  requireObjectKeys(chatgpt, "chatgpt", ["version", "build", "identifier", "team_id"]);
  requireObjectKeys(bundled, "bundled_codex", ["version", "sha256", "path"]);
  requireObjectKeys(claude, "claude", ["version", "identifier", "team_id"]);
  requireObjectKeys(upstream, "upstream", ["tag", "commit"]);
  requireObjectKeys(artifacts, "artifacts", ["runtime", "patch"]);
  requireString(chatgpt?.version, "chatgpt.version");
  requireString(chatgpt?.build, "chatgpt.build", /^[0-9]{1,20}$/);
  requireString(chatgpt?.identifier, "chatgpt.identifier");
  requireString(chatgpt?.team_id, "chatgpt.team_id", /^[A-Z0-9]{10}$/);
  if (chatgpt.identifier !== "com.openai.codex" || chatgpt.team_id !== "2DC432GLL2") {
    throw new Error("ChatGPT vendor identity is not the pinned OpenAI identity");
  }
  requireString(bundled?.version, "bundled_codex.version", /^codex-cli [A-Za-z0-9.+-]{1,120}$/);
  requireString(bundled?.sha256, "bundled_codex.sha256", SHA256);
  if (bundled.path !== "Contents/Resources/codex") throw new Error("bundled_codex.path is invalid");
  requireString(claude?.version, "claude.version", /^.{1,160}$/);
  requireString(claude?.identifier, "claude.identifier");
  requireString(claude?.team_id, "claude.team_id", /^[A-Z0-9]{10}$/);
  if (claude.identifier !== "com.anthropic.claude-code" || claude.team_id !== "Q6L2SF6YDW") {
    throw new Error("Claude vendor identity is not the pinned Anthropic identity");
  }
  requireString(upstream?.tag, "upstream.tag");
  requireString(upstream?.commit, "upstream.commit", /^[a-f0-9]{40}$/);
  requireString(String(manifest.fable_protocol_version), "fable_protocol_version", /^[1-9][0-9]*$/);
  for (const name of ["runtime", "patch"]) {
    const artifact = artifacts?.[name];
    requireObjectKeys(artifact, `artifacts.${name}`, ["path", "sha256"]);
    if (!isSafeRelativePath(artifact?.path)) throw new Error(`artifacts.${name}.path is unsafe`);
    requireString(artifact?.sha256, `artifacts.${name}.sha256`, SHA256);
  }
  if (!Array.isArray(manifest.assets) || manifest.assets.length < 1 || manifest.assets.length > 512) {
    throw new Error("assets must contain between 1 and 512 entries");
  }
  const seen = new Set();
  for (const [index, asset] of manifest.assets.entries()) {
    requireObjectKeys(asset, `asset ${index}`, ["path", "sha256", "mode"]);
    if (!isSafeRelativePath(asset.path)) throw new Error(`asset ${index} path is unsafe`);
    if (seen.has(asset.path)) throw new Error(`duplicate asset path: ${asset.path}`);
    seen.add(asset.path);
    requireString(asset.sha256, `asset ${asset.path} sha256`, SHA256);
    if (!MODES.has(asset.mode)) throw new Error(`asset ${asset.path} mode is invalid`);
  }
  for (const artifact of Object.values(artifacts)) {
    const asset = manifest.assets.find((entry) => entry.path === artifact.path);
    if (!asset || asset.sha256 !== artifact.sha256) throw new Error(`artifact ${artifact.path} is not exactly covered by assets`);
  }

  const tuple = options.tuple;
  if (tuple) {
    const expected = {
      appVersion: chatgpt.version,
      appBuild: chatgpt.build,
      bundledVersion: bundled.version,
      bundledSha256: bundled.sha256,
      claudeVersion: claude.version,
    };
    for (const [key, value] of Object.entries(expected)) {
      if (tuple[key] !== value) throw new Error(`compatibility tuple mismatch for ${key}`);
    }
  }
  return manifest;
}

function sha256(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

export function verifyAssets(manifest, releaseRoot, { checkMode = true } = {}) {
  const canonicalRoot = fs.realpathSync(releaseRoot);
  for (const asset of manifest.assets) {
    const candidate = path.join(canonicalRoot, ...asset.path.split("/"));
    const parent = fs.realpathSync(path.dirname(candidate));
    if (parent !== canonicalRoot && !parent.startsWith(`${canonicalRoot}${path.sep}`)) {
      throw new Error(`asset escapes release root: ${asset.path}`);
    }
    const stat = fs.lstatSync(candidate, { throwIfNoEntry: false });
    if (!stat?.isFile() || stat.isSymbolicLink()) throw new Error(`asset is missing or not a regular file: ${asset.path}`);
    const mode = `0${(stat.mode & 0o777).toString(8)}`;
    if (checkMode && mode !== asset.mode) throw new Error(`asset mode mismatch for ${asset.path}: ${mode} != ${asset.mode}`);
    if (sha256(candidate) !== asset.sha256) throw new Error(`asset checksum mismatch for ${asset.path}`);
  }
}

export function loadVerifiedManifest({
  manifestPath,
  signaturePath,
  publicKeyPath,
  now,
  minimumSerial,
  minimumSerialManifestSha256,
  tuple,
  releaseRoot,
  sourceRoot,
}) {
  const manifestBytes = verifyDetachedSignature(manifestPath, signaturePath, publicKeyPath);
  let manifest;
  try {
    manifest = JSON.parse(manifestBytes.toString("utf8"));
  } catch {
    throw new Error("signed compatibility manifest is not valid JSON");
  }
  validateManifest(manifest, {
    now,
    minimumSerial,
    minimumSerialManifestSha256,
    manifestSha256: crypto.createHash("sha256").update(manifestBytes).digest("hex"),
    tuple,
  });
  if (releaseRoot) verifyAssets(manifest, releaseRoot);
  if (sourceRoot) verifyAssets(manifest, sourceRoot, { checkMode: false });
  return manifest;
}

function parseArgs(args) {
  const values = {};
  for (let index = 0; index < args.length; index += 2) {
    const key = args[index];
    if (!key?.startsWith("--") || args[index + 1] == null) throw new Error(`invalid argument: ${key ?? "<missing>"}`);
    values[key.slice(2)] = args[index + 1];
  }
  return values;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    const [command, ...rest] = process.argv.slice(2);
    const args = parseArgs(rest);
    const minimumSerial = args["minimum-serial"] == null ? undefined : Number(args["minimum-serial"]);
    const tuple = args["app-version"] == null ? undefined : {
      appVersion: args["app-version"],
      appBuild: args["app-build"],
      bundledVersion: args["bundled-version"],
      bundledSha256: args["bundled-sha256"],
      claudeVersion: args["claude-version"],
    };
    let manifest;
    if (command === "verify") {
      manifest = loadVerifiedManifest({
        manifestPath: args.manifest,
        signaturePath: args.signature,
        publicKeyPath: args["public-key"],
        now: args.now == null ? undefined : Date.parse(args.now),
        minimumSerial,
        minimumSerialManifestSha256: args["minimum-serial-manifest-sha256"],
        tuple,
        releaseRoot: args["release-root"],
        sourceRoot: args["source-root"],
      });
    } else if (command === "cache-check") {
      manifest = JSON.parse(fs.readFileSync(args.verified, "utf8"));
      validateManifest(manifest, {
        now: args.now == null ? undefined : Date.parse(args.now),
        minimumSerial,
        minimumSerialManifestSha256: args["minimum-serial-manifest-sha256"],
        manifestSha256: args["manifest-sha256"],
        tuple,
      });
    } else {
      throw new Error("usage: compatibility-manifest.mjs verify|cache-check [arguments]");
    }
    process.stdout.write(`${JSON.stringify(manifest)}\n`);
  } catch (error) {
    process.stderr.write(`compatibility_manifest_invalid: ${error.message}\n`);
    process.exitCode = 78;
  }
}
