import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const render = path.resolve("scripts/render-install.mjs");

test("escapes hostile launchd substitution values as XML data", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fable-render-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, "template.plist.in");
  const destination = path.join(root, "rendered.plist");
  fs.writeFileSync(source, "<?xml version=\"1.0\"?><plist><dict><key>Path</key><string>@PATH@</string></dict></plist>\n");
  const hostile = "/tmp/a'\"&<script>$(touch /tmp/never)</script>";
  const result = spawnSync(process.execPath, [render, "template", source, destination, "@PATH@", hostile], {
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  const lint = spawnSync("/usr/bin/plutil", ["-lint", destination], { encoding: "utf8" });
  assert.equal(lint.status, 0, lint.stdout + lint.stderr);
  const value = spawnSync("/usr/bin/plutil", ["-extract", "Path", "raw", "-o", "-", destination], {
    encoding: "utf8",
  });
  assert.equal(value.status, 0, value.stderr);
  assert.equal(value.stdout.trim(), hostile);
});
