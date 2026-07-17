#!/usr/bin/env node

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { loadVerifiedManifest } from "./compatibility-manifest.mjs";

const PACKAGE_VERSION = "0.2.0";
const TARGET = "aarch64-apple-darwin";
const CARGO_ABOUT_VERSION = "0.9.1";
const KIT_NAME = `codex-fable-native-${PACKAGE_VERSION}-macos-arm64`;
const MAX_TEXT_BYTES = 2 * 1024 * 1024;
const MAX_REPORT_BYTES = 128 * 1024 * 1024;
const SCRIPT_ROOT = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_KIT_ROOT = path.resolve(SCRIPT_ROOT, "..");
const REQUIRED_UNSIGNED_FILES = ["LICENSE", "NOTICE", "README.md"];
const NOTICE_NAME = /^(?:NOTICE|COPYRIGHT|AUTHORS)(?:[._-].*)?$/i;
const FORBIDDEN_ARCHIVE_PATH = /(?:^|\/)(?:\.git|\.ssh|\.claude|credentials(?:\.[^/]*)?|id_(?:rsa|dsa|ecdsa|ed25519)|[^/]*\.(?:jsonl|key|p12|pfx))(?:\/|$)/i;
const PRIVATE_KEY_MARKER = /-----BEGIN (?:ENCRYPTED |OPENSSH |RSA |EC |DSA )?PRIVATE KEY-----/;
const CREDENTIAL_MARKER = /\b(?:AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}|sk-(?:ant|proj)-[A-Za-z0-9_-]{20,})\b/;
const RESERVED_ASSET_PATHS = new Set([
  "LICENSE", "NOTICE", "README.md", "THIRD-PARTY-INVENTORY.md", "SHA256SUMS",
  "release/compatibility-manifest.json", "release/compatibility-manifest.sig",
  "trust/compatibility-release.pub.pem",
]);

function fail(message) {
  throw new Error(message);
}

function parseArgs(argv) {
  const allowed = new Set(["kit-root", "source-tree", "runtime", "manifest", "signature", "output-dir", "cargo-about"]);
  const values = {};
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index];
    const value = argv[index + 1];
    if (!key?.startsWith("--") || value == null) fail(`invalid argument: ${key ?? "<missing>"}`);
    const name = key.slice(2);
    if (!allowed.has(name)) fail(`unknown argument: ${key}`);
    if (Object.hasOwn(values, name)) fail(`duplicate argument: ${key}`);
    values[name] = value;
  }
  for (const required of ["source-tree", "runtime", "manifest", "signature", "output-dir"]) {
    if (!values[required]) fail(`--${required} is required`);
  }
  return values;
}

function assertDirectory(candidate, label) {
  const stat = fs.lstatSync(candidate, { throwIfNoEntry: false });
  if (!stat?.isDirectory() || stat.isSymbolicLink()) fail(`${label} must be a real directory`);
  return fs.realpathSync(candidate);
}

function assertRegularFile(candidate, label, maximumSize = undefined) {
  const stat = fs.lstatSync(candidate, { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.isSymbolicLink()) fail(`${label} must be a regular, non-symlink file`);
  if (maximumSize != null && stat.size > maximumSize) fail(`${label} is too large`);
  return stat;
}

function sha256Bytes(bytes) {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

function sha256File(file) {
  return sha256Bytes(fs.readFileSync(file));
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    env: options.env ?? process.env,
    encoding: options.encoding ?? "utf8",
    maxBuffer: options.maxBuffer ?? 64 * 1024 * 1024,
    stdio: options.stdio,
  });
  if (result.error) fail(`${path.basename(command)} failed: ${result.error.message}`);
  if (result.status !== 0) {
    const stderr = typeof result.stderr === "string" ? result.stderr.trim() : "";
    fail(`${path.basename(command)} failed with status ${result.status}${stderr ? `: ${stderr}` : ""}`);
  }
  return result;
}

function ensureWithin(candidate, root, label) {
  const relative = path.relative(root, candidate);
  if (relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative))) return;
  fail(`${label} is outside an allowed source root`);
}

function validateRuntime(runtime, expectedSha256) {
  const stat = assertRegularFile(runtime, "runtime");
  if ((stat.mode & 0o111) === 0) fail("runtime is not executable");
  const descriptor = fs.openSync(runtime, "r");
  const header = Buffer.alloc(8);
  try {
    if (fs.readSync(descriptor, header, 0, header.length, 0) !== header.length) fail("runtime is not a Mach-O arm64 executable");
  } finally {
    fs.closeSync(descriptor);
  }
  if (!header.subarray(0, 4).equals(Buffer.from([0xcf, 0xfa, 0xed, 0xfe])) || header.readUInt32LE(4) !== 0x0100000c) {
    fail("runtime is not a thin arm64 Mach-O executable");
  }
  if (sha256File(runtime) !== expectedSha256) fail("runtime checksum does not match the signed manifest");
}

function validateSourceTree(sourceTree, manifest, patchFile) {
  const cargoManifest = path.join(sourceTree, "codex-rs/cli/Cargo.toml");
  const cargoLock = path.join(sourceTree, "codex-rs/Cargo.lock");
  assertRegularFile(cargoManifest, "Codex CLI Cargo.toml", MAX_TEXT_BYTES);
  assertRegularFile(cargoLock, "Codex Cargo.lock", 32 * 1024 * 1024);

  const head = run("/usr/bin/git", ["-C", sourceTree, "rev-parse", "HEAD"]).stdout.trim();
  if (head !== manifest.upstream.commit) fail(`Codex source HEAD ${head} does not match signed upstream commit ${manifest.upstream.commit}`);
  const taggedCommit = run("/usr/bin/git", ["-C", sourceTree, "rev-parse", "--verify", `refs/tags/${manifest.upstream.tag}^{commit}`]).stdout.trim();
  if (taggedCommit !== manifest.upstream.commit) fail(`Codex source tag ${manifest.upstream.tag} does not resolve to the signed upstream commit`);
  const indexRoot = fs.mkdtempSync(path.join(os.tmpdir(), "fable-release-index-"));
  try {
    const objectsPath = run("/usr/bin/git", ["-C", sourceTree, "rev-parse", "--git-path", "objects"]).stdout.trim();
    const sourceObjects = fs.realpathSync(path.isAbsolute(objectsPath) ? objectsPath : path.resolve(sourceTree, objectsPath));
    const temporaryObjects = path.join(indexRoot, "objects");
    fs.mkdirSync(temporaryObjects, { mode: 0o700 });
    const env = {
      ...process.env,
      GIT_INDEX_FILE: path.join(indexRoot, "index"),
      GIT_OBJECT_DIRECTORY: temporaryObjects,
      GIT_ALTERNATE_OBJECT_DIRECTORIES: sourceObjects,
    };
    run("/usr/bin/git", ["-C", sourceTree, "read-tree", "HEAD"], { env });
    run("/usr/bin/git", ["-C", sourceTree, "apply", "--cached", patchFile], { env });
    run("/usr/bin/git", ["-C", sourceTree, "diff", "--cached", "--check", "HEAD", "--"], { env });
    spawnSync("/usr/bin/git", ["-C", sourceTree, "update-index", "--really-refresh"], { env, encoding: "utf8" });
    const worktreeDifferences = run("/usr/bin/git", ["-C", sourceTree, "diff-files", "--name-only", "--"], { env }).stdout.trim();
    const status = run("/usr/bin/git", ["-C", sourceTree, "status", "--porcelain=v1", "--untracked-files=all"], { env }).stdout;
    const unexpected = status.split(/\r?\n/).filter(Boolean).filter((line) => line.startsWith("?? ") || line[1] !== " ");
    if (worktreeDifferences || unexpected.length > 0) fail("Codex source changes do not exactly match the signed public patch");
  } finally {
    fs.rmSync(indexRoot, { recursive: true, force: true });
  }
  return cargoManifest;
}

function copyFile(source, destination, mode) {
  assertRegularFile(source, source);
  fs.mkdirSync(path.dirname(destination), { recursive: true, mode: 0o755 });
  fs.copyFileSync(source, destination, fs.constants.COPYFILE_EXCL);
  fs.chmodSync(destination, mode);
}

function safeSegment(value) {
  const normalized = String(value).normalize("NFKD").replace(/[^A-Za-z0-9._+-]+/g, "-").replace(/^-+|-+$/g, "");
  if (!normalized || normalized.length > 120) fail(`unsafe inventory identifier: ${value}`);
  return normalized.slice(0, 60);
}

function packageKey(pkg) {
  if (typeof pkg?.id === "string" && pkg.id) return pkg.id;
  return `${pkg?.name ?? ""}\0${pkg?.version ?? ""}\0${pkg?.source ?? ""}`;
}

function publicUrl(value, label) {
  if (value == null || value === "") return null;
  if (typeof value !== "string") fail(`${label} is invalid`);
  let url;
  try {
    url = new URL(value.replace(/^(?:registry|git)\+/, ""));
  } catch {
    fail(`${label} is not a public URL`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") fail(`${label} is not a public URL`);
  if (url.username || url.password) fail(`${label} contains credentials`);
  return value;
}

function packageSource(pkg, manifest) {
  const repository = publicUrl(pkg.repository, `${pkg.name} repository`);
  if (repository) return repository;
  if (pkg.source == null) return `https://github.com/openai/codex/tree/${manifest.upstream.commit}`;
  const source = publicUrl(pkg.source, `${pkg.name} source`);
  if (source.startsWith("registry+")) return `https://crates.io/crates/${encodeURIComponent(pkg.name)}/${encodeURIComponent(pkg.version)}`;
  return source.replace(/^git\+/, "");
}

function markdownCell(value) {
  return String(value).replace(/\|/g, "\\|").replace(/[\r\n]+/g, " ").trim();
}

function sourceRoots(sourceTree) {
  const roots = [sourceTree];
  const cargoHome = process.env.CARGO_HOME || path.join(os.homedir(), ".cargo");
  const cargoStat = fs.lstatSync(cargoHome, { throwIfNoEntry: false });
  if (cargoStat?.isDirectory() && !cargoStat.isSymbolicLink()) roots.push(fs.realpathSync(cargoHome));
  return roots;
}

function validatePackageManifest(pkg, allowedRoots) {
  if (typeof pkg.manifest_path !== "string" || !path.isAbsolute(pkg.manifest_path)) fail(`${pkg.name} manifest_path is invalid`);
  assertRegularFile(pkg.manifest_path, `${pkg.name} Cargo.toml`, MAX_TEXT_BYTES);
  const canonical = fs.realpathSync(pkg.manifest_path);
  if (!allowedRoots.some((root) => {
    const relative = path.relative(root, canonical);
    return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
  })) fail(`${pkg.name} Cargo.toml is outside the patched source tree or Cargo home`);
  return path.dirname(canonical);
}

function collectNotices(pkg, packageDir, destination, inventoryFiles) {
  const notices = [];
  const entries = fs.readdirSync(packageDir, { withFileTypes: true }).filter((entry) => NOTICE_NAME.test(entry.name)).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (!entry.isFile() || entry.isSymbolicLink()) fail(`${pkg.name} notice material must be a regular file: ${entry.name}`);
    const source = path.join(packageDir, entry.name);
    assertRegularFile(source, `${pkg.name} ${entry.name}`, MAX_TEXT_BYTES);
    const bytes = fs.readFileSync(source);
    const relative = `licenses/${safeSegment(entry.name)}-${sha256Bytes(bytes).slice(0, 16)}.txt`;
    if (!inventoryFiles.has(relative)) {
      const target = path.join(destination, ...relative.split("/"));
      fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o755 });
      fs.writeFileSync(target, bytes, { mode: 0o444, flag: "wx" });
      inventoryFiles.add(relative);
    }
    notices.push(relative);
  }
  return notices;
}

function generateInventory(report, manifest, sourceTree, destination) {
  if (!report || !Array.isArray(report.crates) || !Array.isArray(report.licenses)) fail("cargo-about report is invalid");
  if (report.crates.length === 0 || report.licenses.length === 0) fail("cargo-about report is empty");
  const licensePaths = new Map();
  const inventoryFiles = new Set();
  for (const license of report.licenses) {
    if (typeof license?.id !== "string" || !/^[A-Za-z0-9.+-]{1,100}$/.test(license.id)) fail("cargo-about license id is invalid");
    if (typeof license.text !== "string" || license.text.trim() === "" || Buffer.byteLength(license.text) > MAX_TEXT_BYTES) {
      fail(`cargo-about license text is missing or invalid for ${license.id}`);
    }
    if (!Array.isArray(license.used_by) || license.used_by.length === 0) fail(`cargo-about license ${license.id} has no package mapping`);
    const bytes = Buffer.from(license.text.endsWith("\n") ? license.text : `${license.text}\n`);
    const relative = `licenses/${safeSegment(license.id)}-${sha256Bytes(bytes).slice(0, 16)}.txt`;
    if (!inventoryFiles.has(relative)) {
      const target = path.join(destination, ...relative.split("/"));
      fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o755 });
      fs.writeFileSync(target, bytes, { mode: 0o444, flag: "wx" });
      inventoryFiles.add(relative);
    }
    for (const used of license.used_by) {
      const key = packageKey(used?.crate);
      if (!licensePaths.has(key)) licensePaths.set(key, new Set());
      licensePaths.get(key).add(relative);
    }
  }

  const roots = sourceRoots(sourceTree);
  const rows = [];
  const packages = [...report.crates].sort((left, right) => {
    const a = `${left?.package?.name ?? ""}\0${left?.package?.version ?? ""}\0${left?.package?.source ?? ""}`;
    const b = `${right?.package?.name ?? ""}\0${right?.package?.version ?? ""}\0${right?.package?.source ?? ""}`;
    return a.localeCompare(b);
  });
  const seen = new Set();
  for (const entry of packages) {
    const pkg = entry?.package;
    if (!pkg || typeof pkg.name !== "string" || typeof pkg.version !== "string") fail("cargo-about package metadata is invalid");
    const key = packageKey(pkg);
    if (seen.has(key)) fail(`duplicate cargo-about package: ${pkg.name} ${pkg.version}`);
    seen.add(key);
    const resolved = typeof entry.license === "string" ? entry.license.trim() : "";
    if (!resolved || resolved === "Unknown" || resolved === "Ignore") fail(`cargo-about did not resolve ${pkg.name} ${pkg.version}`);
    const licenses = [...(licensePaths.get(key) ?? [])].sort();
    if (licenses.length === 0) fail(`cargo-about omitted license text for ${pkg.name} ${pkg.version}`);
    const packageDir = validatePackageManifest(pkg, roots);
    const notices = collectNotices(pkg, packageDir, destination, inventoryFiles);
    const declared = typeof pkg.license === "string" && pkg.license.trim() ? pkg.license.trim() : "not declared; resolved from audited license files";
    rows.push({
      name: pkg.name,
      version: pkg.version,
      source: packageSource(pkg, manifest),
      declared,
      resolved,
      materials: [...licenses, ...notices].sort(),
    });
  }

  const lines = [
    "# Third-party dependency inventory",
    "",
    `This inventory covers the locked dependency graph used by the modified Codex runtime in codex-fable-native ${PACKAGE_VERSION} for ${TARGET}.`,
    `It was generated with cargo-about ${CARGO_ABOUT_VERSION} from OpenAI Codex ${manifest.upstream.tag} at commit ${manifest.upstream.commit}.`,
    `The runtime is modified by this project using \`${manifest.artifacts.patch.path}\`; it is not the unmodified upstream Codex executable.`,
    "The included texts are redistribution materials for this binary build and are not legal advice.",
    "",
    "| Component | Version | Public source | Declared license expression | Resolved license | Included license and notice text |",
    "| --- | --- | --- | --- | --- | --- |",
    ...rows.map((row) => `| ${markdownCell(row.name)} | ${markdownCell(row.version)} | ${markdownCell(row.source)} | ${markdownCell(row.declared)} | ${markdownCell(row.resolved)} | ${row.materials.map((item) => `\`${item}\``).join("<br>")} |`),
    "",
  ];
  fs.writeFileSync(path.join(destination, "THIRD-PARTY-INVENTORY.md"), `${lines.join("\n")}\n`, { mode: 0o444, flag: "wx" });
}

function walkEntries(root) {
  const entries = [];
  function visit(directory, relativeDirectory = "") {
    for (const name of fs.readdirSync(directory).sort()) {
      const absolute = path.join(directory, name);
      const relative = relativeDirectory ? `${relativeDirectory}/${name}` : name;
      const stat = fs.lstatSync(absolute);
      if (stat.isSymbolicLink()) fail(`archive input contains a symlink: ${relative}`);
      if (stat.isDirectory()) {
        entries.push({ relative, directory: true });
        visit(absolute, relative);
      } else if (stat.isFile()) {
        entries.push({ relative, directory: false });
      } else {
        fail(`archive input is not a regular file or directory: ${relative}`);
      }
    }
  }
  visit(root);
  return entries;
}

function validateArchiveInputs(root, localPaths) {
  for (const entry of walkEntries(root).filter((item) => !item.directory)) {
    if (FORBIDDEN_ARCHIVE_PATH.test(entry.relative)) fail(`forbidden release-kit path: ${entry.relative}`);
    const file = path.join(root, ...entry.relative.split("/"));
    const bytes = fs.readFileSync(file);
    const text = bytes.toString("utf8");
    if (PRIVATE_KEY_MARKER.test(text)) fail(`private key material detected in ${entry.relative}`);
    if (CREDENTIAL_MARKER.test(text)) fail(`credential material detected in ${entry.relative}`);
    if (!entry.relative.startsWith("dist/")) {
      for (const local of localPaths) if (local && text.includes(local)) fail(`local filesystem path detected in ${entry.relative}`);
    }
  }
}

function writeChecksums(root) {
  const lines = walkEntries(root)
    .filter((entry) => !entry.directory && entry.relative !== "SHA256SUMS")
    .map((entry) => `${sha256File(path.join(root, ...entry.relative.split("/")))}  ${entry.relative}`);
  fs.writeFileSync(path.join(root, "SHA256SUMS"), `${lines.join("\n")}\n`, { mode: 0o444, flag: "wx" });
}

function normalizeTree(root, epochSeconds) {
  const date = new Date(epochSeconds * 1000);
  const entries = walkEntries(root).sort((a, b) => b.relative.length - a.relative.length);
  for (const entry of entries) {
    const absolute = path.join(root, ...entry.relative.split("/"));
    if (entry.directory) fs.chmodSync(absolute, 0o755);
    fs.utimesSync(absolute, date, date);
  }
  fs.chmodSync(root, 0o755);
  fs.utimesSync(root, date, date);
}

function makeArchive(workRoot, stageRoot, archive, epochSeconds) {
  normalizeTree(stageRoot, epochSeconds);
  const list = [KIT_NAME, ...walkEntries(stageRoot).map((entry) => `${KIT_NAME}/${entry.relative}`)].join("\n") + "\n";
  const listFile = path.join(workRoot, "archive-files.txt");
  const tarFile = path.join(workRoot, `${KIT_NAME}.tar`);
  fs.writeFileSync(listFile, list, { mode: 0o600 });
  run("/usr/bin/tar", [
    "--format", "ustar", "--no-xattrs", "--uid", "0", "--gid", "0", "--uname", "root", "--gname", "wheel",
    "--no-recursion", "-cf", tarFile, "-C", workRoot, "-T", listFile,
  ]);
  const descriptor = fs.openSync(archive, "wx", 0o444);
  try {
    run("/usr/bin/gzip", ["-n", "-9", "-c", tarFile], { stdio: ["ignore", descriptor, "pipe"] });
  } finally {
    fs.closeSync(descriptor);
  }
}

function verifyChecksums(root) {
  const checksumFile = path.join(root, "SHA256SUMS");
  assertRegularFile(checksumFile, "SHA256SUMS", MAX_REPORT_BYTES);
  const expected = walkEntries(root).filter((entry) => !entry.directory && entry.relative !== "SHA256SUMS").map((entry) => entry.relative).sort();
  const actual = [];
  for (const line of fs.readFileSync(checksumFile, "utf8").trim().split("\n")) {
    const match = line.match(/^([a-f0-9]{64})  ([^\n]+)$/);
    if (!match) fail("SHA256SUMS is invalid");
    const relative = match[2];
    actual.push(relative);
    const file = path.join(root, ...relative.split("/"));
    ensureWithin(path.resolve(file), root, `checksum path ${relative}`);
    if (sha256File(file) !== match[1]) fail(`checksum verification failed for ${relative}`);
  }
  if (actual.sort().join("\0") !== expected.join("\0")) fail("SHA256SUMS inventory is incomplete");
}

function publishFile(source, destination, mode = 0o444) {
  const temporary = `${destination}.${process.pid}.tmp`;
  if (fs.existsSync(temporary)) fail(`temporary output already exists: ${temporary}`);
  fs.copyFileSync(source, temporary, fs.constants.COPYFILE_EXCL);
  fs.chmodSync(temporary, mode);
  try {
    if (fs.existsSync(destination)) {
      if (sha256File(destination) !== sha256File(source)) fail(`refusing to replace different existing output: ${destination}`);
      fs.rmSync(temporary);
    } else {
      fs.renameSync(temporary, destination);
    }
  } catch (error) {
    fs.rmSync(temporary, { force: true });
    throw error;
  }
}

function assertPublishable(source, destination) {
  if (fs.existsSync(destination) && sha256File(destination) !== sha256File(source)) {
    fail(`refusing to replace different existing output: ${destination}`);
  }
}

export function packageReleaseKit(options) {
  const kitRoot = assertDirectory(options.kitRoot ?? DEFAULT_KIT_ROOT, "kit root");
  const sourceTree = assertDirectory(options.sourceTree, "patched Codex source tree");
  const outputDir = path.resolve(options.outputDir);
  fs.mkdirSync(outputDir, { recursive: true, mode: 0o755 });
  const canonicalOutput = assertDirectory(outputDir, "output directory");
  const runtime = path.resolve(options.runtime);
  const manifestPath = path.resolve(options.manifest);
  const signaturePath = path.resolve(options.signature);
  const publicKey = path.join(kitRoot, "trust/compatibility-release.pub.pem");
  const aboutConfig = path.join(kitRoot, `release/cargo-about-${CARGO_ABOUT_VERSION}.toml`);
  const aboutTemplate = path.join(kitRoot, `release/cargo-about-${CARGO_ABOUT_VERSION}.hbs`);
  for (const [file, label, maximum] of [
    [manifestPath, "compatibility manifest", MAX_TEXT_BYTES],
    [signaturePath, "compatibility manifest signature", 1024],
    [publicKey, "compatibility trust public key", 16 * 1024],
    ...REQUIRED_UNSIGNED_FILES.map((name) => [path.join(kitRoot, name), name, MAX_TEXT_BYTES]),
    [aboutConfig, "cargo-about configuration", MAX_TEXT_BYTES],
    [aboutTemplate, "cargo-about template", MAX_TEXT_BYTES],
  ]) assertRegularFile(file, label, maximum);
  for (const name of REQUIRED_UNSIGNED_FILES) {
    if (fs.readFileSync(path.join(kitRoot, name), "utf8").trim() === "") fail(`${name} must not be empty`);
  }
  const key = crypto.createPublicKey(fs.readFileSync(publicKey));
  if (key.asymmetricKeyType !== "ed25519") fail("compatibility trust public key is not Ed25519");

  const manifest = loadVerifiedManifest({ manifestPath, signaturePath, publicKeyPath: publicKey, sourceRoot: kitRoot });
  if (manifest.package_version !== PACKAGE_VERSION) fail(`signed package version must be ${PACKAGE_VERSION}`);
  for (const asset of manifest.assets) {
    if (RESERVED_ASSET_PATHS.has(asset.path) || asset.path.startsWith("licenses/")) fail(`signed asset collides with release-kit metadata: ${asset.path}`);
  }
  const updateAsset = manifest.assets.find((asset) => asset.path === "scripts/update.sh");
  if (!updateAsset || updateAsset.mode !== "0555") fail("signed manifest does not contain executable scripts/update.sh");
  validateRuntime(runtime, manifest.artifacts.runtime.sha256);
  const signedRuntime = path.join(kitRoot, ...manifest.artifacts.runtime.path.split("/"));
  if (sha256File(signedRuntime) !== sha256File(runtime)) fail("explicit runtime differs from the signed runtime asset");
  const patchFile = path.join(kitRoot, ...manifest.artifacts.patch.path.split("/"));
  const cargoManifest = validateSourceTree(sourceTree, manifest, patchFile);

  const cargoAbout = options.cargoAbout ?? "cargo-about";
  const version = run(cargoAbout, ["--version"]).stdout.trim();
  if (version !== `cargo-about ${CARGO_ABOUT_VERSION}`) fail(`cargo-about ${CARGO_ABOUT_VERSION} is required; got ${version || "no version"}`);

  const issuedAt = Date.parse(manifest.issued_at);
  if (!Number.isFinite(issuedAt)) fail("signed manifest issued_at is invalid");
  const epochSeconds = Math.floor(issuedAt / 1000);
  const workRoot = fs.mkdtempSync(path.join(canonicalOutput, `.${KIT_NAME}.`));
  const stageRoot = path.join(workRoot, KIT_NAME);
  const archiveWork = path.join(workRoot, `${KIT_NAME}.tar.gz`);
  try {
    fs.mkdirSync(stageRoot, { mode: 0o755 });
    for (const asset of [...manifest.assets].sort((a, b) => a.path.localeCompare(b.path))) {
      const source = asset.path === manifest.artifacts.runtime.path ? runtime : path.join(kitRoot, ...asset.path.split("/"));
      if (sha256File(source) !== asset.sha256) fail(`signed asset changed during packaging: ${asset.path}`);
      copyFile(source, path.join(stageRoot, ...asset.path.split("/")), Number.parseInt(asset.mode, 8));
    }
    copyFile(manifestPath, path.join(stageRoot, "release/compatibility-manifest.json"), 0o444);
    copyFile(signaturePath, path.join(stageRoot, "release/compatibility-manifest.sig"), 0o444);
    copyFile(publicKey, path.join(stageRoot, "trust/compatibility-release.pub.pem"), 0o444);
    for (const name of REQUIRED_UNSIGNED_FILES) copyFile(path.join(kitRoot, name), path.join(stageRoot, name), 0o444);

    const reportFile = path.join(workRoot, "cargo-about.json");
    run(cargoAbout, [
      "generate", "--config", aboutConfig, "--manifest-path", cargoManifest, "--target", TARGET,
      "--locked", "--offline", "--fail", "--format", "handlebars", "--output-file", reportFile, aboutTemplate,
    ], { cwd: path.join(sourceTree, "codex-rs") });
    assertRegularFile(reportFile, "cargo-about report", MAX_REPORT_BYTES);
    let report;
    try {
      report = JSON.parse(fs.readFileSync(reportFile, "utf8"));
    } catch {
      fail("cargo-about report is not valid JSON");
    }
    generateInventory(report, manifest, sourceTree, stageRoot);
    writeChecksums(stageRoot);
    validateArchiveInputs(stageRoot, [kitRoot, sourceTree, canonicalOutput, os.homedir()]);
    makeArchive(workRoot, stageRoot, archiveWork, epochSeconds);

    const verifyRoot = path.join(workRoot, "verify");
    fs.mkdirSync(verifyRoot, { mode: 0o700 });
    run("/usr/bin/tar", ["-xzf", archiveWork, "-C", verifyRoot]);
    const extracted = path.join(verifyRoot, KIT_NAME);
    assertDirectory(extracted, "extracted release kit");
    loadVerifiedManifest({
      manifestPath: path.join(extracted, "release/compatibility-manifest.json"),
      signaturePath: path.join(extracted, "release/compatibility-manifest.sig"),
      publicKeyPath: path.join(extracted, "trust/compatibility-release.pub.pem"),
      releaseRoot: extracted,
    });
    verifyChecksums(extracted);

    const archive = path.join(canonicalOutput, `${KIT_NAME}.tar.gz`);
    const checksum = `${archive}.sha256`;
    const checksumWork = path.join(workRoot, `${KIT_NAME}.tar.gz.sha256`);
    fs.writeFileSync(checksumWork, `${sha256File(archiveWork)}  ${path.basename(archive)}\n`, { mode: 0o444 });
    assertPublishable(archiveWork, archive);
    assertPublishable(checksumWork, checksum);
    publishFile(archiveWork, archive);
    publishFile(checksumWork, checksum);
    return {
      archive,
      archiveSha256: sha256File(archive),
      checksum,
      manifestSha256: sha256File(manifestPath),
      publicKeySha256: sha256File(publicKey),
    };
  } finally {
    fs.rmSync(workRoot, { recursive: true, force: true });
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    const args = parseArgs(process.argv.slice(2));
    const result = packageReleaseKit({
      kitRoot: args["kit-root"],
      sourceTree: args["source-tree"],
      runtime: args.runtime,
      manifest: args.manifest,
      signature: args.signature,
      outputDir: args["output-dir"],
      cargoAbout: args["cargo-about"],
    });
    process.stdout.write(`archive=${result.archive}\narchive_sha256=${result.archiveSha256}\nchecksum=${result.checksum}\nmanifest_sha256=${result.manifestSha256}\npublic_key_sha256=${result.publicKeySha256}\n`);
  } catch (error) {
    process.stderr.write(`release_kit_invalid: ${error.message}\n`);
    process.exitCode = 1;
  }
}
