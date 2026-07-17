import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  buildLiveInstallExpectations,
  fingerprintLiveInstall,
  liveProviderFiles,
  verifyLiveInstall,
} from "../scripts/verify-live-install.mjs";

const liveVerifier = path.resolve("scripts/verify-live-install.mjs");

function sha256(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function writeSource(root, relative, contents, mode) {
  const destination = path.join(root, ...relative.split("/"));
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.writeFileSync(destination, contents, { mode: Number.parseInt(mode, 8) });
  fs.chmodSync(destination, Number.parseInt(mode, 8));
  return destination;
}

function setup(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "fable-live-install-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const codexHome = path.join(home, ".codex");
  const releaseRoot = path.join(codexHome, "fable-native/releases/7-test");
  const app = path.join(home, "ChatGPT.app");
  const nodeBinary = path.join(app, "Contents/Resources/cua_node/bin/node");
  const claudeBinary = path.join(home, ".local/bin/claude");
  const sources = [
    ["dist/runtime", "runtime\n", "0555"],
    ["patches/runtime.patch", "patch\n", "0444"],
    ["config/fable.toml", "model = \"fable-native\"\n", "0444"],
    ["config/fable-model-catalog.json", "{}\n", "0444"],
    ["scripts/runtime-guard.sh", "#!/bin/sh\nexit 0\n", "0555"],
    ["scripts/activate-runtime-env.sh", "#!/bin/sh\nexit 0\n", "0555"],
    [
      "launchd/com.local.codex.fable-native-provider.plist.in",
      fs.readFileSync("launchd/com.local.codex.fable-native-provider.plist.in"),
      "0444",
    ],
    [
      "launchd/com.local.codex.fable-native-runtime-env.plist.in",
      fs.readFileSync("launchd/com.local.codex.fable-native-runtime-env.plist.in"),
      "0444",
    ],
    ...liveProviderFiles.map(({ name, sourceMode }) => [
      `provider/${name}`,
      name === "interactive-pty.exp" ? "#!/usr/bin/expect -f\nexit 0\n" : `export const name = ${JSON.stringify(name)};\n`,
      sourceMode,
    ]),
  ];
  const assets = sources.map(([relative, contents, mode]) => {
    const file = writeSource(releaseRoot, relative, contents, mode);
    return { path: relative, sha256: sha256(file), mode };
  });
  const manifest = {
    schema_version: 1,
    release_serial: 7,
    package_version: "0.2.0",
    status: "active",
    issued_at: "2026-01-01T00:00:00.000Z",
    expires_at: "2030-01-01T00:00:00.000Z",
    chatgpt: { version: "26.715.21425", build: "5488", identifier: "com.openai.codex", team_id: "2DC432GLL2" },
    bundled_codex: { version: "codex-cli 0.145.0-alpha.18", sha256: "1".repeat(64), path: "Contents/Resources/codex" },
    claude: { version: "2.1.212 (Claude Code)", identifier: "com.anthropic.claude-code", team_id: "Q6L2SF6YDW" },
    upstream: { tag: "rust-v0.145.0-alpha.18", commit: "f84f9a6406cc55b210395f71b4c6aed236fc7ebb" },
    fable_protocol_version: "2",
    artifacts: {
      runtime: { path: "dist/runtime", sha256: assets.find((asset) => asset.path === "dist/runtime").sha256 },
      patch: { path: "patches/runtime.patch", sha256: assets.find((asset) => asset.path === "patches/runtime.patch").sha256 },
    },
    assets,
  };
  const manifestPath = writeSource(
    releaseRoot,
    "release/compatibility-manifest.json",
    `${JSON.stringify(manifest)}\n`,
    "0444",
  );
  const verifiedManifestPath = path.join(home, "verified.json");
  fs.writeFileSync(verifiedManifestPath, `${JSON.stringify(manifest)}\n`);
  const context = { verifiedManifestPath, releaseRoot, home, codexHome, app, nodeBinary, claudeBinary };
  for (const expected of buildLiveInstallExpectations(context)) {
    fs.mkdirSync(path.dirname(expected.path), { recursive: true });
    fs.writeFileSync(expected.path, expected.contents, { mode: expected.mode });
    fs.chmodSync(expected.path, expected.mode);
  }
  return { context, manifestPath };
}

test("live verifier inventory matches every provider module installed in production", () => {
  const actual = fs.readdirSync("provider").sort();
  const verified = liveProviderFiles.map(({ name }) => name).sort();
  const installer = fs.readFileSync("scripts/install.sh", "utf8")
    .match(/provider_files="\n([\s\S]*?)\n"/)?.[1]
    .split("\n")
    .filter(Boolean)
    .sort();
  assert.deepEqual(verified, actual);
  assert.deepEqual(verified, installer);
});

test("binding writer records the canonical current release and exact raw manifest", (t) => {
  const { context, manifestPath } = setup(t);
  const destination = path.join(context.home, "binding.json");
  const result = spawnSync(process.execPath, [
    liveVerifier,
    "write-binding",
    "--manifest", manifestPath,
    "--release-root", context.releaseRoot,
    "--destination", destination,
  ], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  const expected = buildLiveInstallExpectations(context)
    .find((asset) => asset.path.endsWith("/install-binding.json"));
  assert.equal(fs.readFileSync(destination, "utf8"), expected.contents);
  assert.equal(fs.statSync(destination).mode & 0o777, 0o600);
});

test("full live-install verification binds every activated asset to the signed release", (t) => {
  const { context } = setup(t);
  assert.doesNotThrow(() => verifyLiveInstall(context));
  const paths = buildLiveInstallExpectations(context).map((asset) => asset.path);
  assert.ok(paths.includes(path.join(context.codexHome, "bin/codex-fable-runtime-0.145.0-alpha.18")));
  assert.ok(paths.includes(path.join(context.codexHome, "bin/codex-fable-runtime")));
  assert.ok(paths.includes(path.join(context.codexHome, "fable-native-provider/assets.sha256")));
  assert.ok(paths.includes(path.join(context.codexHome, "fable-native-provider/runtime-manifest.plist")));
  assert.ok(paths.includes(path.join(context.home, "Library/LaunchAgents/com.local.codex.fable-native-provider.plist")));
  assert.ok(paths.includes(path.join(context.home, "Library/LaunchAgents/com.local.codex.fable-native-runtime-env.plist")));
});

test("metadata fingerprint changes when a live file drifts and full verification rejects it", (t) => {
  const { context } = setup(t);
  const before = fingerprintLiveInstall(context);
  const provider = path.join(context.codexHome, "fable-native-provider/provider/fable-responses-provider.mjs");
  fs.appendFileSync(provider, "// tampered\n");
  const after = fingerprintLiveInstall(context);
  assert.notEqual(after, before);
  assert.throws(() => verifyLiveInstall(context), /live asset checksum mismatch.*fable-responses-provider\.mjs/);
});

test("release binding rejects an old live installation after the current release changes", (t) => {
  const { context, manifestPath } = setup(t);
  const nextRelease = path.join(path.dirname(context.releaseRoot), "8-test");
  fs.cpSync(context.releaseRoot, nextRelease, { recursive: true });
  const nextManifestPath = path.join(nextRelease, "release/compatibility-manifest.json");
  const nextManifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  nextManifest.release_serial = 8;
  fs.chmodSync(nextManifestPath, 0o644);
  fs.writeFileSync(nextManifestPath, `${JSON.stringify(nextManifest)}\n`);
  fs.chmodSync(nextManifestPath, 0o444);
  const nextVerified = path.join(path.dirname(context.verifiedManifestPath), "next-verified.json");
  fs.writeFileSync(nextVerified, `${JSON.stringify(nextManifest)}\n`);
  assert.throws(
    () => verifyLiveInstall({ ...context, verifiedManifestPath: nextVerified, releaseRoot: nextRelease }),
    /live install release binding does not match/,
  );
});
