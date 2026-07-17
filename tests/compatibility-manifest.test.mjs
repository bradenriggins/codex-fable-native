import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { productionAssetPaths } from "../scripts/render-compatibility-manifest.mjs";

const tool = path.resolve("scripts/compatibility-manifest.mjs");
const productionPublicKey = path.resolve("trust/compatibility-release.pub.pem");
const productionPublicKeySha256 = "e93fa7e96b205bad8832b6adf444c2567ca1f73caee882b159b1634ed2001c70";

function sha256(file) {
  return spawnSync("/usr/bin/shasum", ["-a", "256", file], { encoding: "utf8" }).stdout.split(/\s+/)[0];
}

function fixture(t, mutate = () => {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fable-signed-manifest-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const signingKeys = crypto.generateKeyPairSync("ed25519");
  const publicKey = path.join(root, "ephemeral-public.pem");
  fs.writeFileSync(publicKey, signingKeys.publicKey.export({ type: "spki", format: "pem" }));
  fs.mkdirSync(path.join(root, "dist"));
  fs.mkdirSync(path.join(root, "patches"));
  const runtime = path.join(root, "dist/runtime");
  const patch = path.join(root, "patches/runtime.patch");
  fs.writeFileSync(runtime, "runtime\n", { mode: 0o555 });
  fs.writeFileSync(patch, "patch\n", { mode: 0o444 });
  const manifest = {
    schema_version: 1,
    release_serial: 9,
    package_version: "0.2.0",
    status: "active",
    issued_at: "2026-01-01T00:00:00.000Z",
    expires_at: "2030-01-01T00:00:00.000Z",
    chatgpt: { version: "26.715.21425", build: "5488", identifier: "com.openai.codex", team_id: "2DC432GLL2" },
    bundled_codex: { version: "codex-cli 0.145.0-alpha.18", sha256: "a".repeat(64), path: "Contents/Resources/codex" },
    claude: { version: "2.1.212 (Claude Code)", identifier: "com.anthropic.claude-code", team_id: "Q6L2SF6YDW" },
    upstream: { tag: "rust-v0.145.0-alpha.18", commit: "f84f9a6406cc55b210395f71b4c6aed236fc7ebb" },
    fable_protocol_version: "2",
    artifacts: {
      runtime: { path: "dist/runtime", sha256: sha256(runtime) },
      patch: { path: "patches/runtime.patch", sha256: sha256(patch) },
    },
    assets: [
      { path: "dist/runtime", sha256: sha256(runtime), mode: "0555" },
      { path: "patches/runtime.patch", sha256: sha256(patch), mode: "0444" },
    ],
  };
  mutate(manifest, root);
  const manifestPath = path.join(root, "manifest.json");
  const signature = path.join(root, "manifest.sig");
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest)}\n`);
  fs.writeFileSync(signature, crypto.sign(null, fs.readFileSync(manifestPath), signingKeys.privateKey));
  return { root, manifestPath, signature, manifest, publicKey };
}

function verify(f, extra = []) {
  return spawnSync(process.execPath, [tool, "verify", "--manifest", f.manifestPath, "--signature", f.signature,
    "--public-key", f.publicKey, "--release-root", f.root, ...extra], { encoding: "utf8" });
}

function verifySource(f, extra = []) {
  return spawnSync(process.execPath, [tool, "verify", "--manifest", f.manifestPath, "--signature", f.signature,
    "--public-key", f.publicKey, "--source-root", f.root, ...extra], { encoding: "utf8" });
}

function cacheCheck(f, verified, extra = []) {
  const verifiedPath = path.join(f.root, "verified.json");
  fs.writeFileSync(verifiedPath, verified);
  return spawnSync(process.execPath, [tool, "cache-check", "--verified", verifiedPath, ...extra], { encoding: "utf8" });
}

test("accepts a valid raw-byte Ed25519 signed compatibility release", (t) => {
  const result = verify(fixture(t), ["--minimum-serial", "9"]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).release_serial, 9);
});

test("source verification accepts checkout modes while release verification enforces immutable modes", (t) => {
  const f = fixture(t);
  fs.chmodSync(path.join(f.root, "dist/runtime"), 0o755);
  fs.chmodSync(path.join(f.root, "patches/runtime.patch"), 0o644);
  const sourceResult = verifySource(f);
  assert.equal(sourceResult.status, 0, sourceResult.stderr);
  assert.match(verify(f).stderr, /asset mode mismatch/);
});

test("an activated serial is bound to the exact signed raw manifest hash", (t) => {
  const f = fixture(t);
  const manifestSha = sha256(f.manifestPath);
  const accepted = verify(f, ["--minimum-serial", "9", "--minimum-serial-manifest-sha256", manifestSha]);
  assert.equal(accepted.status, 0, accepted.stderr);

  const rejected = verify(f, ["--minimum-serial", "9", "--minimum-serial-manifest-sha256", "f".repeat(64)]);
  assert.equal(rejected.status, 78);
  assert.match(rejected.stderr, /release serial 9 is already bound to a different manifest/i);

  const cached = cacheCheck(f, accepted.stdout, [
    "--minimum-serial", "9",
    "--minimum-serial-manifest-sha256", manifestSha,
    "--manifest-sha256", manifestSha,
  ]);
  assert.equal(cached.status, 0, cached.stderr);

  const rejectedCache = cacheCheck(f, accepted.stdout, [
    "--minimum-serial", "9",
    "--minimum-serial-manifest-sha256", manifestSha,
    "--manifest-sha256", "e".repeat(64),
  ]);
  assert.equal(rejectedCache.status, 78);
  assert.match(rejectedCache.stderr, /release serial 9 is already bound to a different manifest/i);
});

test("production trust root is the pinned Ed25519 SubjectPublicKeyInfo PEM", () => {
  const pem = fs.readFileSync(productionPublicKey);
  const key = crypto.createPublicKey(pem);
  assert.equal(key.asymmetricKeyType, "ed25519");
  assert.deepEqual(Buffer.from(key.export({ type: "spki", format: "pem" })), pem);
  assert.equal(crypto.createHash("sha256").update(pem).digest("hex"), productionPublicKeySha256);
  assert.equal(fs.existsSync(path.resolve("tests/fixtures/manifest-signing-test-only/test-only-private.pem")), false);
});

test("rejects unsigned, invalidly signed, and tampered manifests before use", (t) => {
  const f = fixture(t);
  fs.writeFileSync(f.signature, Buffer.alloc(64));
  assert.match(verify(f).stderr, /signature is invalid/);

  const tampered = fixture(t);
  fs.appendFileSync(tampered.manifestPath, " ");
  assert.match(verify(tampered).stderr, /signature is invalid/);

  const untrustedPath = fixture(t);
  const body = JSON.parse(fs.readFileSync(untrustedPath.manifestPath, "utf8"));
  body.assets[0].path = "../../must-never-be-read";
  fs.writeFileSync(untrustedPath.manifestPath, `${JSON.stringify(body)}\n`);
  assert.match(verify(untrustedPath).stderr, /signature is invalid/);
});

test("rejects rollback, expiry, revocation, and future issuance", (t) => {
  assert.match(verify(fixture(t), ["--minimum-serial", "10"]).stderr, /rollback rejected/);
  assert.match(verify(fixture(t, (m) => { m.expires_at = "2026-02-01T00:00:00.000Z"; }), ["--now", "2027-01-01T00:00:00.000Z"]).stderr, /expired/);
  assert.match(verify(fixture(t, (m) => { m.status = "revoked"; })).stderr, /revoked/);
  assert.match(verify(fixture(t, (m) => { m.issued_at = "2029-01-01T00:00:00.000Z"; }), ["--now", "2028-01-01T00:00:00.000Z"]).stderr, /not yet valid/);
});

test("rejects exact compatibility tuple mismatches", (t) => {
  const f = fixture(t);
  const result = verify(f, [
    "--app-version", "26.715.99999", "--app-build", "5488",
    "--bundled-version", "codex-cli 0.145.0-alpha.18", "--bundled-sha256", "a".repeat(64),
    "--claude-version", "2.1.212 (Claude Code)",
  ]);
  assert.match(result.stderr, /tuple mismatch for appVersion/);
});

test("rejects signed traversal and symlink escape paths", (t) => {
  const traversal = fixture(t, (m) => {
    m.artifacts.patch.path = "../outside.patch";
    m.assets[1].path = "../outside.patch";
  });
  assert.match(verify(traversal).stderr, /path is unsafe/);

  const symlink = fixture(t, (m, root) => {
    fs.rmSync(path.join(root, "patches/runtime.patch"));
    fs.symlinkSync("/etc/hosts", path.join(root, "patches/runtime.patch"));
    m.artifacts.patch.sha256 = m.assets[1].sha256 = sha256("/etc/hosts");
  });
  assert.match(verify(symlink).stderr, /not a regular file|escapes release root/);
});

test("manifest renderer inventory covers every production bootstrap and plist", () => {
  const required = [
    "scripts/install.sh", "scripts/update.sh", "scripts/runtime-guard.sh", "scripts/supervisor.sh",
    "scripts/activate-runtime-env.sh", "scripts/compatibility-manifest.mjs", "scripts/check-vendor-signature.mjs",
    "scripts/check-supervisor-status.mjs",
    "release.env",
    "launchd/com.local.codex.fable-native-provider.plist.in",
    "launchd/com.local.codex.fable-native-runtime-env.plist.in",
    "launchd/com.local.codex.fable-native-supervisor.plist.in",
  ];
  for (const asset of required) assert.ok(productionAssetPaths.includes(asset), asset);
  const productionScripts = fs.readdirSync("scripts").filter((name) => name.endsWith(".sh") || name.endsWith(".mjs"));
  for (const script of productionScripts) {
    if (["build.sh", "package-release-kit.mjs", "render-compatibility-manifest.mjs"].includes(script)) continue;
    assert.ok(productionAssetPaths.includes(`scripts/${script}`), `missing scripts/${script}`);
  }
});

test("every production script installed as executable is executable in the signed source", () => {
  const requiredExecutables = [
    "provider/interactive-pty.exp",
    "scripts/activate-runtime-env.sh",
    "scripts/doctor.sh",
    "scripts/install.sh",
    "scripts/runtime-guard.sh",
    "scripts/supervisor.sh",
    "scripts/update.sh",
    "scripts/verify.sh",
  ];
  for (const relative of requiredExecutables) {
    assert.ok(productionAssetPaths.includes(relative), relative);
    assert.notEqual(fs.statSync(relative).mode & 0o111, 0, relative);
  }
});
