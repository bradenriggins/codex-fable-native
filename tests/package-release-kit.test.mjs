import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";

const tool = path.resolve("scripts/package-release-kit.mjs");
const fakeCargoAboutSource = path.resolve("tests/fixtures/fake-cargo-about.mjs");
const archiveName = "codex-fable-native-0.2.0-macos-arm64.tar.gz";

function sha256(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function write(file, contents, mode = 0o644) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, contents, { mode });
}

function command(commandPath, args, options = {}) {
  const result = spawnSync(commandPath, args, { cwd: options.cwd, env: options.env, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  return result.stdout;
}

function machOArm64() {
  const binary = Buffer.alloc(64, 0);
  binary.set([0xcf, 0xfa, 0xed, 0xfe], 0);
  binary.writeUInt32LE(0x0100000c, 4);
  binary.writeUInt32LE(0, 8);
  binary.writeUInt32LE(2, 12);
  binary.write("fixture-runtime", 32, "utf8");
  return binary;
}

function setup(t, options = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fable-release-kit-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const kit = path.join(root, "kit");
  const source = path.join(root, "codex");
  const cargoHome = path.join(root, "cargo-home");
  const dependency = path.join(cargoHome, "registry/src/example/tiny-dep-1.2.3");
  const output = path.join(root, "output");
  const fakeCargoAbout = path.join(root, "cargo-about");

  write(path.join(source, "codex-rs/cli/Cargo.toml"), "[package]\nname = \"codex-cli\"\nversion = \"0.2.0\"\nlicense = \"Apache-2.0\"\n");
  write(path.join(source, "codex-rs/cli/src/main.rs"), "fn main() {}\n");
  write(path.join(source, "codex-rs/Cargo.lock"), "version = 4\n");
  command("/usr/bin/git", ["init", "-q"], { cwd: source });
  command("/usr/bin/git", ["config", "user.email", "fixture@example.invalid"], { cwd: source });
  command("/usr/bin/git", ["config", "user.name", "Fixture"], { cwd: source });
  command("/usr/bin/git", ["add", "."], { cwd: source });
  command("/usr/bin/git", ["commit", "-q", "-m", "fixture"], { cwd: source });
  const commit = command("/usr/bin/git", ["rev-parse", "HEAD"], { cwd: source }).trim();
  command("/usr/bin/git", ["tag", "rust-v0.145.0-alpha.18"], { cwd: source });
  write(path.join(source, "codex-rs/cli/src/main.rs"), "fn main() { println!(\"patched\"); }\n");
  write(path.join(source, "codex-rs/cli/src/fable.rs"), "pub const ENABLED: bool = true;\n");
  command("/usr/bin/git", ["add", "-N", "codex-rs/cli/src/fable.rs"], { cwd: source });
  const patch = spawnSync("/usr/bin/git", ["diff", "--binary", "--no-ext-diff", "HEAD", "--"], { cwd: source }).stdout;

  write(path.join(kit, "LICENSE"), "fixture project license\n");
  write(path.join(kit, "NOTICE"), "fixture project notice\n");
  write(path.join(kit, "README.md"), "# Fixture kit\n\nRun `./scripts/update.sh` after extraction.\n");
  fs.mkdirSync(path.join(kit, "release"), { recursive: true });
  fs.copyFileSync(path.resolve("release/cargo-about-0.9.1.toml"), path.join(kit, "release/cargo-about-0.9.1.toml"));
  fs.copyFileSync(path.resolve("release/cargo-about-0.9.1.hbs"), path.join(kit, "release/cargo-about-0.9.1.hbs"));
  write(path.join(kit, "scripts/update.sh"), "#!/bin/sh\nexit 0\n", 0o755);
  const runtime = path.join(kit, "dist/codex-fable-runtime-0.2.0");
  write(runtime, machOArm64(), 0o755);
  const patchFile = path.join(kit, "patches/runtime.patch");
  write(patchFile, patch);

  const keys = crypto.generateKeyPairSync("ed25519");
  const publicKey = path.join(kit, "trust/compatibility-release.pub.pem");
  write(publicKey, keys.publicKey.export({ type: "spki", format: "pem" }));
  const assets = [
    { path: "dist/codex-fable-runtime-0.2.0", sha256: sha256(runtime), mode: "0555" },
    { path: "patches/runtime.patch", sha256: sha256(patchFile), mode: "0444" },
    { path: "scripts/update.sh", sha256: sha256(path.join(kit, "scripts/update.sh")), mode: "0555" },
  ];
  const manifest = {
    schema_version: 1,
    release_serial: 1,
    package_version: "0.2.0",
    status: "active",
    issued_at: "2026-07-16T00:00:00.000Z",
    expires_at: "2027-07-16T00:00:00.000Z",
    chatgpt: { version: "26.715.21425", build: "5488", identifier: "com.openai.codex", team_id: "2DC432GLL2" },
    bundled_codex: { version: "codex-cli 0.145.0-alpha.18", sha256: "a".repeat(64), path: "Contents/Resources/codex" },
    claude: { version: "2.1.212 (Claude Code)", identifier: "com.anthropic.claude-code", team_id: "Q6L2SF6YDW" },
    upstream: { tag: "rust-v0.145.0-alpha.18", commit },
    fable_protocol_version: "2",
    artifacts: {
      runtime: { path: assets[0].path, sha256: assets[0].sha256 },
      patch: { path: assets[1].path, sha256: assets[1].sha256 },
    },
    assets,
  };
  const manifestPath = path.join(kit, "release/compatibility-manifest.json");
  const signature = path.join(kit, "release/compatibility-manifest.sig");
  write(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  write(signature, crypto.sign(null, fs.readFileSync(manifestPath), keys.privateKey));

  write(path.join(dependency, "Cargo.toml"), "[package]\nname = \"tiny-dep\"\nversion = \"1.2.3\"\nlicense = \"MIT\"\n");
  write(path.join(dependency, "NOTICE"), "Copyright Tiny Dependency Authors\n");
  const codexPackage = {
    id: "path+file:///fixture/codex-cli#0.2.0",
    name: "codex-cli",
    version: "0.2.0",
    source: null,
    repository: "https://github.com/openai/codex",
    license: "Apache-2.0",
    manifest_path: path.join(source, "codex-rs/cli/Cargo.toml"),
  };
  const dependencyPackage = {
    id: "registry+https://github.com/rust-lang/crates.io-index#tiny-dep@1.2.3",
    name: "tiny-dep",
    version: "1.2.3",
    source: "registry+https://github.com/rust-lang/crates.io-index",
    repository: "https://example.invalid/tiny-dep",
    license: "MIT",
    manifest_path: path.join(dependency, "Cargo.toml"),
  };
  const report = {
    overview: [],
    crates: [
      { package: codexPackage, license: "Apache-2.0" },
      { package: dependencyPackage, license: "MIT" },
    ],
    licenses: [
      { id: "Apache-2.0", name: "Apache License 2.0", text: "Apache fixture license\n", used_by: [{ crate: codexPackage, path: null }] },
      { id: "MIT", name: "MIT License", text: "MIT fixture license\n", used_by: [{ crate: dependencyPackage, path: null }] },
    ],
  };
  if (options.omitDependencyLicense) report.licenses[1].used_by = [{ crate: codexPackage, path: null }];
  const reportFile = path.join(root, "cargo-about-report.json");
  write(reportFile, `${JSON.stringify(report)}\n`);
  fs.copyFileSync(fakeCargoAboutSource, fakeCargoAbout);
  fs.chmodSync(fakeCargoAbout, 0o755);

  return { root, kit, source, cargoHome, output, fakeCargoAbout, reportFile, runtime, manifestPath, signature };
}

function packageArgs(fixture, output = fixture.output) {
  return [
    tool,
    "--kit-root", fixture.kit,
    "--source-tree", fixture.source,
    "--runtime", fixture.runtime,
    "--manifest", fixture.manifestPath,
    "--signature", fixture.signature,
    "--output-dir", output,
    "--cargo-about", fixture.fakeCargoAbout,
  ];
}

function packageEnv(fixture, extra = {}) {
  return {
    ...process.env,
    CARGO_HOME: fixture.cargoHome,
    FABLE_FAKE_CARGO_ABOUT_REPORT: fixture.reportFile,
    FABLE_FAKE_CARGO_ABOUT_KIT_ROOT: fixture.kit,
    ...extra,
  };
}

test("packages a deterministic signed arm64 release kit with audited license materials", (t) => {
  const fixture = setup(t);
  const first = spawnSync(process.execPath, packageArgs(fixture), { env: packageEnv(fixture), encoding: "utf8" });
  assert.equal(first.status, 0, first.stderr);
  const archive = path.join(fixture.output, archiveName);
  const checksum = `${archive}.sha256`;
  assert.equal(fs.existsSync(archive), true);
  assert.equal(fs.readFileSync(checksum, "utf8"), `${sha256(archive)}  ${archiveName}\n`);

  const extractedRoot = path.join(fixture.root, "extracted");
  fs.mkdirSync(extractedRoot);
  command("/usr/bin/tar", ["-xzf", archive, "-C", extractedRoot]);
  const extracted = path.join(extractedRoot, "codex-fable-native-0.2.0-macos-arm64");
  for (const required of [
    "LICENSE", "NOTICE", "README.md", "THIRD-PARTY-INVENTORY.md", "SHA256SUMS",
    "release/compatibility-manifest.json", "release/compatibility-manifest.sig",
    "trust/compatibility-release.pub.pem", "scripts/update.sh", "dist/codex-fable-runtime-0.2.0",
  ]) assert.equal(fs.existsSync(path.join(extracted, required)), true, required);
  const inventory = fs.readFileSync(path.join(extracted, "THIRD-PARTY-INVENTORY.md"), "utf8");
  assert.match(inventory, /tiny-dep \| 1\.2\.3/);
  assert.match(inventory, /licenses\/MIT-[a-f0-9]{16}\.txt/);
  assert.match(inventory, /NOTICE-[a-f0-9]{16}\.txt/);
  assert.equal(inventory.includes(fixture.root), false);
  assert.equal(fs.existsSync(path.join(extracted, "release/cargo-about-0.9.1.toml")), false);
  assert.equal(fs.existsSync(path.join(extracted, "cargo-about-report.json")), false);
  assert.equal(fs.statSync(path.join(extracted, "scripts/update.sh")).mode & 0o777, 0o555);
  assert.equal(fs.statSync(path.join(extracted, "README.md")).mode & 0o777, 0o444);

  const secondOutput = path.join(fixture.root, "output-two");
  const second = spawnSync(process.execPath, packageArgs(fixture, secondOutput), { env: packageEnv(fixture), encoding: "utf8" });
  assert.equal(second.status, 0, second.stderr);
  assert.equal(sha256(path.join(secondOutput, archiveName)), sha256(archive));
});

test("takes the pinned cargo-about inputs only from the selected kit root", (t) => {
  const fixture = setup(t);
  fs.appendFileSync(path.join(fixture.kit, "release/cargo-about-0.9.1.toml"), "\n# fixture-owned config\n");
  fs.writeFileSync(path.join(fixture.kit, "release/cargo-about-0.9.1.hbs"), "{{json this}}\n");
  const result = spawnSync(process.execPath, packageArgs(fixture), { env: packageEnv(fixture), encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.existsSync(path.join(fixture.output, archiveName)), true);
});

test("rejects the wrong cargo-about version before creating an archive", (t) => {
  const fixture = setup(t);
  const result = spawnSync(process.execPath, packageArgs(fixture), {
    env: packageEnv(fixture, { FABLE_FAKE_CARGO_ABOUT_VERSION: "cargo-about 0.9.0" }),
    encoding: "utf8",
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /cargo-about 0\.9\.1 is required/);
  assert.equal(fs.existsSync(path.join(fixture.output, archiveName)), false);
});

test("rejects a tampered manifest before invoking the license tool", (t) => {
  const fixture = setup(t);
  fs.appendFileSync(fixture.manifestPath, " ");
  const invocation = path.join(fixture.root, "cargo-about-must-not-run");
  fs.renameSync(fixture.fakeCargoAbout, invocation);
  const args = packageArgs({ ...fixture, fakeCargoAbout: invocation });
  const result = spawnSync(process.execPath, args, { env: packageEnv(fixture), encoding: "utf8" });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /signature is invalid/);
  assert.equal(fs.existsSync(path.join(fixture.output, archiveName)), false);
});

test("rejects an incomplete cargo-about license-to-package mapping", (t) => {
  const fixture = setup(t, { omitDependencyLicense: true });
  const result = spawnSync(process.execPath, packageArgs(fixture), { env: packageEnv(fixture), encoding: "utf8" });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /omitted license text for tiny-dep 1\.2\.3/);
  assert.equal(fs.existsSync(path.join(fixture.output, archiveName)), false);
});

test("rejects source changes that differ from the signed public patch", (t) => {
  const fixture = setup(t);
  fs.appendFileSync(path.join(fixture.source, "codex-rs/cli/src/main.rs"), "// extra\n");
  const result = spawnSync(process.execPath, packageArgs(fixture), { env: packageEnv(fixture), encoding: "utf8" });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /do not exactly match the signed public patch/);
  assert.equal(fs.existsSync(path.join(fixture.output, archiveName)), false);
});
