import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

test("signed activation health cannot require an in-place Desktop process restart", () => {
  const update = fs.readFileSync("scripts/update.sh", "utf8");
  const verify = fs.readFileSync("scripts/verify.sh", "utf8");

  assert.match(update, /FABLE_VERIFY_PHASE=activation "\$health"/);
  assert.match(verify, /verification_phase=\$\{FABLE_VERIFY_PHASE:-post_restart\}/);
  assert.match(verify, /activation\)[\s\S]*state\/update\.lock/);
  assert.match(verify, /post_restart\)[\s\S]*check-process\.mjs/);
  assert.doesNotMatch(verify.match(/activation\)([\s\S]*?)\n\s*;;/)?.[1] ?? "", /check-process\.mjs/);
});

test("signed installation leaves runtime activation to the stable supervisor", () => {
  const install = fs.readFileSync("scripts/install.sh", "utf8");
  assert.match(install, /if \[ -z "\$signed_release_manifest" \]; then[\s\S]*bootstrap_job "gui\/\$uid" "\$runtime_plist"[\s\S]*activate-runtime-env\.sh[\s\S]*fi/);
});

test("launchd replacement paths retry bootstrap after asynchronous bootout", () => {
  for (const relative of ["scripts/install.sh", "scripts/update.sh", "scripts/supervisor.sh"]) {
    const script = fs.readFileSync(relative, "utf8");
    assert.match(script, /bootstrap_job\(\)[\s\S]*attempt=0[\s\S]*attempt=\$\(\(attempt \+ 1\)\)[\s\S]*sleep 0\.1/, relative);
  }
});

test("signed updates stop the old supervisor before changing the current release", () => {
  const update = fs.readFileSync("scripts/update.sh", "utf8");
  const stop = update.indexOf('stop_job_if_loaded "$supervisor_label"');
  const switchCurrent = update.indexOf('/bin/ln -s "releases/$release_id"');
  assert.ok(stop > 0 && switchCurrent > stop);
  assert.match(update, /stop_job_if_loaded\(\)[\s\S]*while "\$launchctl" print[\s\S]*sleep 0\.1/);
});

test("signed verification waits for the supervisor before requiring its runtime job", () => {
  const verify = fs.readFileSync("scripts/verify.sh", "utf8");
  const wait = verify.indexOf("check-supervisor-status.mjs");
  const runtime = verify.indexOf("com.local.codex.fable-native-runtime-env", wait);
  assert.ok(wait > 0 && runtime > wait);
  assert.doesNotMatch(verify.slice(0, wait), /com\.local\.codex\.fable-native-runtime-env/);
});
