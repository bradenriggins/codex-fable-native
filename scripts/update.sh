#!/bin/sh

set -eu

kit_dir=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
app=${CHATGPT_APP:-/Applications/ChatGPT.app}
codex_home=${CODEX_HOME:-"$HOME/.codex"}
node=${FABLE_NODE_BINARY:-"$app/Contents/Resources/cua_node/bin/node"}
claude=${CLAUDE_BINARY:-"$HOME/.local/bin/claude"}
manifest_tool=${FABLE_MANIFEST_TOOL:-"$kit_dir/scripts/compatibility-manifest.mjs"}
vendor_tool=${FABLE_VENDOR_TOOL:-"$kit_dir/scripts/check-vendor-signature.mjs"}
stage_tool=${FABLE_STAGE_TOOL:-"$kit_dir/scripts/stage-release.mjs"}
launchctl=${FABLE_UPDATE_LAUNCHCTL:-/bin/launchctl}
manifest=${1:-"$kit_dir/release/compatibility-manifest.json"}
signature=${2:-"$kit_dir/release/compatibility-manifest.sig"}
candidate_public_key=${FABLE_TRUST_KEY:-"$kit_dir/trust/compatibility-release.pub.pem"}
root="$codex_home/fable-native"
releases="$root/releases"
state="$root/state"
supervisor="$root/supervisor"
current="$root/current"
lock="$state/update.lock"
uid=$(/usr/bin/id -u)
provider_label=com.local.codex.fable-native-provider
runtime_label=com.local.codex.fable-native-runtime-env
supervisor_label=com.local.codex.fable-native-supervisor
launch_agents="$HOME/Library/LaunchAgents"
provider_plist="$launch_agents/$provider_label.plist"
runtime_plist="$launch_agents/$runtime_label.plist"
supervisor_plist="$launch_agents/$supervisor_label.plist"

public_key="$candidate_public_key"
if [ -f "$supervisor/compatibility-release.pub.pem" ]; then
    /usr/bin/cmp -s "$candidate_public_key" "$supervisor/compatibility-release.pub.pem" || {
        printf '%s\n' "Refusing an unannounced compatibility trust-key rotation." >&2
        exit 78
    }
    public_key="$supervisor/compatibility-release.pub.pem"
fi

if [ ! -x "$node" ]; then
    printf '%s\n' "Missing ChatGPT Node runtime: $node" >&2
    exit 1
fi
/bin/mkdir -p "$releases" "$state"
if ! /bin/mkdir "$lock" 2>/dev/null; then
    printf '%s\n' "Another native Fable update is already active." >&2
    exit 75
fi

transaction="$state/update-transaction.$$"
inputs="$transaction/inputs"
backup="$transaction/backup"
stage=
verified=
rendered=
release_dir=
activation_started=0
committed=0
rollback_failure_count=0
rollback_failures=

bootstrap_job() {
    domain=$1
    plist=$2
    attempt=0
    while ! "$launchctl" bootstrap "$domain" "$plist" >/dev/null 2>&1; do
        attempt=$((attempt + 1))
        if [ "$attempt" -ge 150 ]; then
            "$launchctl" bootstrap "$domain" "$plist"
            return $?
        fi
        /bin/sleep 0.1
    done
}

rollback_attempt() {
    description=$1
    shift
    "$@"
    attempt_status=$?
    if [ "$attempt_status" -ne 0 ]; then
        rollback_failure_count=$((rollback_failure_count + 1))
        if [ -n "$rollback_failures" ]; then
            rollback_failures="$rollback_failures
$description (exit $attempt_status)"
        else
            rollback_failures="$description (exit $attempt_status)"
        fi
    fi
    return 0
}

snapshot_item() {
    source=$1
    key=$2
    if [ -e "$source" ] || [ -L "$source" ]; then
        /bin/cp -pR "$source" "$backup/$key"
        : > "$backup/$key.present"
    fi
}

restore_item() {
    destination=$1
    key=$2
    /bin/rm -rf "$destination"
    if [ -f "$backup/$key.present" ]; then
        /bin/mkdir -p "$(dirname "$destination")"
        /bin/cp -pR "$backup/$key" "$destination"
    fi
}

job_is_loaded() {
    if "$launchctl" print "gui/$uid/$1" >/dev/null 2>&1; then
        printf '%s\n' 1
    else
        printf '%s\n' 0
    fi
}

job_is_disabled() {
    "$launchctl" print-disabled "gui/$uid" 2>/dev/null | /usr/bin/awk -v key="\"$1\"" '
        $1 == key && $2 == "=>" && $3 == "disabled" { found = 1 }
        END { exit !found }
    '
}

stop_job_if_loaded() {
    label=$1
    if ! "$launchctl" print "gui/$uid/$label" >/dev/null 2>&1; then return 0; fi
    "$launchctl" bootout "gui/$uid/$label" >/dev/null 2>&1
    attempt=0
    while "$launchctl" print "gui/$uid/$label" >/dev/null 2>&1; do
        attempt=$((attempt + 1))
        if [ "$attempt" -ge 150 ]; then return 1; fi
        /bin/sleep 0.1
    done
}

restore_job() {
    was_loaded=$1
    plist=$2
    if [ "$was_loaded" -eq 0 ]; then return 0; fi
    if [ ! -f "$plist" ]; then return 1; fi
    bootstrap_job "gui/$uid" "$plist"
}

restore_job_disabled_state() {
    label=$1
    was_disabled=$2
    if [ "$was_disabled" -eq 1 ]; then
        "$launchctl" disable "gui/$uid/$label" >/dev/null
    else
        "$launchctl" enable "gui/$uid/$label" >/dev/null
    fi
}

restore_env() {
    name=$1
    was_set=$2
    value=$3
    if [ "$was_set" -eq 1 ]; then
        "$launchctl" setenv "$name" "$value" >/dev/null
    else
        "$launchctl" unsetenv "$name" >/dev/null 2>&1
    fi
}

rollback_live_state() {
    rollback_attempt "stop supervisor LaunchAgent" stop_job_if_loaded "$supervisor_label"
    rollback_attempt "stop runtime LaunchAgent" stop_job_if_loaded "$runtime_label"
    rollback_attempt "stop provider LaunchAgent" stop_job_if_loaded "$provider_label"
    rollback_attempt "restore config.toml" restore_item "$config_target" config-target
    rollback_attempt "restore patched runtime" restore_item "$custom_runtime" custom-runtime
    rollback_attempt "restore runtime guard" restore_item "$guard" runtime-guard
    rollback_attempt "restore fable.toml" restore_item "$codex_home/agents/fable.toml" fable-toml
    rollback_attempt "restore Fable model catalog" restore_item "$codex_home/agents/fable-model-catalog.json" fable-model-catalog
    rollback_attempt "restore provider state" restore_item "$provider_root" provider-root
    rollback_attempt "restore provider plist" restore_item "$provider_plist" provider-plist
    rollback_attempt "restore runtime plist" restore_item "$runtime_plist" runtime-plist
    rollback_attempt "restore supervisor state" restore_item "$supervisor" supervisor-root
    rollback_attempt "restore supervisor plist" restore_item "$supervisor_plist" supervisor-plist
    rollback_attempt "restore highest release serial" restore_item "$state/highest-release-serial" highest-release-serial
    rollback_attempt "restore highest release manifest hash" restore_item "$state/highest-release-manifest-sha256" highest-release-manifest-sha256
    rollback_attempt "restore current release pointer" restore_item "$current" current
    rollback_attempt "restore supervisor launchd disabled state" restore_job_disabled_state "$supervisor_label" "$supervisor_was_disabled"
    rollback_attempt "restore provider LaunchAgent" restore_job "$provider_was_loaded" "$provider_plist"
    rollback_attempt "restore runtime LaunchAgent" restore_job "$runtime_was_loaded" "$runtime_plist"
    rollback_attempt "restore supervisor LaunchAgent" restore_job "$supervisor_was_loaded" "$supervisor_plist"
    rollback_attempt "restore supervisor status" restore_item "$state/status.json" supervisor-status
    rollback_attempt "restore supervisor verification cache" restore_item "$state/last-verified-manifest.json" supervisor-verified-manifest
    rollback_attempt "restore supervisor cache key" restore_item "$state/verification-cache-key" supervisor-cache-key
    rollback_attempt "restore supervisor last error" restore_item "$state/last-error.log" supervisor-last-error
    rollback_attempt "restore supervisor stdout log" restore_item "$state/supervisor.stdout.log" supervisor-stdout
    rollback_attempt "restore supervisor stderr log" restore_item "$state/supervisor.stderr.log" supervisor-stderr
    rollback_attempt "restore CODEX_CLI_PATH" restore_env CODEX_CLI_PATH "$previous_cli_set" "$previous_cli"
    rollback_attempt "restore CODEX_FABLE_NATIVE_TOKEN" restore_env CODEX_FABLE_NATIVE_TOKEN "$previous_token_set" "$previous_token"
    rollback_attempt "restore CODEX_FABLE_NATIVE_CONTROL_URL" restore_env CODEX_FABLE_NATIVE_CONTROL_URL "$previous_control_url_set" "$previous_control_url"
}

cleanup() {
    status=$?
    set +e
    if [ "$committed" -eq 0 ] && [ "$activation_started" -eq 1 ]; then
        rollback_live_state
        if [ "$rollback_failure_count" -eq 0 ]; then
            printf '%s\n' "Update failed with status $status; restored the exact prior live state." >&2
        else
            printf 'Update failed with status %s. Rollback encountered %s failure(s):\n%s\n' \
                "$status" "$rollback_failure_count" "$rollback_failures" >&2
        fi
    fi
    if [ -n "$rendered" ]; then /bin/rm -f "$rendered"; fi
    /bin/rm -f "$current.new.$$" "$state/highest-release-serial.new.$$" \
        "$state/highest-release-manifest-sha256.new.$$"
    if [ -n "$verified" ]; then /bin/rm -f "$verified"; fi
    if [ -n "$stage" ] && [ -d "$stage" ]; then /bin/rm -rf "$stage"; fi
    /bin/rm -rf "$transaction"
    /bin/rmdir "$lock" >/dev/null 2>&1 || true
    exit "$status"
}
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

/bin/mkdir -m 0700 "$transaction" "$inputs" "$backup"

manifest_dir=$(CDPATH= cd -- "$(dirname "$manifest")" && pwd -P)
signature_dir=$(CDPATH= cd -- "$(dirname "$signature")" && pwd -P)
manifest="$manifest_dir/$(basename "$manifest")"
signature="$signature_dir/$(basename "$signature")"
source_root=$(CDPATH= cd -- "$manifest_dir/.." && pwd -P)
case "$manifest" in "$source_root"/*) ;; *) printf '%s\n' "Manifest must be inside its release source root." >&2; exit 1 ;; esac

manifest_snapshot="$inputs/compatibility-manifest.json"
signature_snapshot="$inputs/compatibility-manifest.sig"
public_key_snapshot="$inputs/compatibility-release.pub.pem"
/bin/cp "$manifest" "$manifest_snapshot"
/bin/cp "$signature" "$signature_snapshot"
/bin/cp "$public_key" "$public_key_snapshot"
/bin/chmod 0400 "$manifest_snapshot" "$signature_snapshot" "$public_key_snapshot"

app_version=$(/usr/bin/plutil -extract CFBundleShortVersionString raw -o - "$app/Contents/Info.plist")
app_build=$(/usr/bin/plutil -extract CFBundleVersion raw -o - "$app/Contents/Info.plist")
bundled="$app/Contents/Resources/codex"
bundled_version=$("$bundled" --version)
bundled_sha256=$(/usr/bin/shasum -a 256 "$bundled" | /usr/bin/awk '{print $1}')
claude_version=$("$claude" --version)
highest_serial=0
if [ -f "$state/highest-release-serial" ]; then highest_serial=$(/bin/cat "$state/highest-release-serial"); fi
case "$highest_serial" in *[!0-9]*|'') printf '%s\n' "Installed release serial state is invalid." >&2; exit 78 ;; esac
highest_manifest_sha=
if [ "$highest_serial" -gt 0 ]; then
    if [ ! -f "$state/highest-release-manifest-sha256" ]; then
        printf '%s\n' "Installed release manifest hash state is missing." >&2
        exit 78
    fi
    highest_manifest_sha=$(/bin/cat "$state/highest-release-manifest-sha256")
    case "$highest_manifest_sha" in *[!a-f0-9]*|'') printf '%s\n' "Installed release manifest hash state is invalid." >&2; exit 78 ;; esac
    if [ "${#highest_manifest_sha}" -ne 64 ]; then
        printf '%s\n' "Installed release manifest hash state is invalid." >&2
        exit 78
    fi
fi

verified="$transaction/verified.json"
"$node" "$vendor_tool" "$app" com.openai.codex 2DC432GLL2 >/dev/null
"$node" "$vendor_tool" "$claude" com.anthropic.claude-code Q6L2SF6YDW >/dev/null
if [ "$highest_serial" -gt 0 ]; then
    "$node" "$manifest_tool" verify \
        --manifest "$manifest_snapshot" --signature "$signature_snapshot" --public-key "$public_key_snapshot" \
        --source-root "$source_root" --minimum-serial "$highest_serial" \
        --minimum-serial-manifest-sha256 "$highest_manifest_sha" \
        --app-version "$app_version" --app-build "$app_build" \
        --bundled-version "$bundled_version" --bundled-sha256 "$bundled_sha256" \
        --claude-version "$claude_version" > "$verified"
else
    "$node" "$manifest_tool" verify \
        --manifest "$manifest_snapshot" --signature "$signature_snapshot" --public-key "$public_key_snapshot" \
        --source-root "$source_root" --minimum-serial "$highest_serial" \
        --app-version "$app_version" --app-build "$app_build" \
        --bundled-version "$bundled_version" --bundled-sha256 "$bundled_sha256" \
        --claude-version "$claude_version" > "$verified"
fi

manifest_sha=$(/usr/bin/shasum -a 256 "$manifest_snapshot" | /usr/bin/awk '{print $1}')
serial=$("$node" -e 'const m=require(process.argv[1]); process.stdout.write(String(m.release_serial))' "$verified")
stage="$releases/.incoming-$manifest_sha-$$"
staged_serial=$("$node" "$stage_tool" "$verified" "$source_root" "$stage")
if [ "$staged_serial" != "$serial" ]; then
    printf '%s\n' "Staged release serial changed unexpectedly." >&2
    exit 78
fi
/bin/mkdir -p "$stage/release"
/usr/bin/install -m 0444 "$manifest_snapshot" "$stage/release/compatibility-manifest.json"
/usr/bin/install -m 0444 "$signature_snapshot" "$stage/release/compatibility-manifest.sig"
release_id="$serial-${manifest_sha%${manifest_sha#????????????}}"
release_dir="$releases/$release_id"
if [ -e "$release_dir" ] || [ -L "$release_dir" ]; then
    if [ ! -d "$release_dir" ] || [ -L "$release_dir" ] || \
        ! /usr/bin/cmp -s "$manifest_snapshot" "$release_dir/release/compatibility-manifest.json" || \
        ! /usr/bin/cmp -s "$signature_snapshot" "$release_dir/release/compatibility-manifest.sig"; then
        printf '%s\n' "The immutable release path already exists with different content: $release_dir" >&2
        exit 78
    fi
    if [ "$highest_serial" -gt 0 ]; then
        "$node" "$manifest_tool" verify \
            --manifest "$release_dir/release/compatibility-manifest.json" \
            --signature "$release_dir/release/compatibility-manifest.sig" \
            --public-key "$public_key_snapshot" --release-root "$release_dir" \
            --minimum-serial "$highest_serial" --minimum-serial-manifest-sha256 "$highest_manifest_sha" \
            --app-version "$app_version" --app-build "$app_build" \
            --bundled-version "$bundled_version" --bundled-sha256 "$bundled_sha256" \
            --claude-version "$claude_version" >/dev/null
    else
        "$node" "$manifest_tool" verify \
            --manifest "$release_dir/release/compatibility-manifest.json" \
            --signature "$release_dir/release/compatibility-manifest.sig" \
            --public-key "$public_key_snapshot" --release-root "$release_dir" \
            --minimum-serial "$highest_serial" \
            --app-version "$app_version" --app-build "$app_build" \
            --bundled-version "$bundled_version" --bundled-sha256 "$bundled_sha256" \
            --claude-version "$claude_version" >/dev/null
    fi
    /bin/rm -rf "$stage"
    stage=
else
    /bin/mv "$stage" "$release_dir"
    stage=
fi

config_path="$codex_home/config.toml"
config_target=$("$node" "$release_dir/scripts/resolve-config-target.mjs" "$config_path")
version=$("$node" -e 'const m=require(process.argv[1]); process.stdout.write(m.bundled_codex.version.slice("codex-cli ".length))' "$verified")
custom_runtime="$codex_home/bin/codex-fable-runtime-$version"
guard="$codex_home/bin/codex-fable-runtime"
provider_root="$codex_home/fable-native-provider"

provider_was_loaded=$(job_is_loaded "$provider_label")
runtime_was_loaded=$(job_is_loaded "$runtime_label")
supervisor_was_loaded=$(job_is_loaded "$supervisor_label")
supervisor_was_disabled=0
if job_is_disabled "$supervisor_label"; then supervisor_was_disabled=1; fi
previous_cli=
previous_cli_set=0
if previous_cli=$("$launchctl" getenv CODEX_CLI_PATH 2>/dev/null); then previous_cli_set=1; fi
previous_token=
previous_token_set=0
if previous_token=$("$launchctl" getenv CODEX_FABLE_NATIVE_TOKEN 2>/dev/null); then previous_token_set=1; fi
previous_control_url=
previous_control_url_set=0
if previous_control_url=$("$launchctl" getenv CODEX_FABLE_NATIVE_CONTROL_URL 2>/dev/null); then previous_control_url_set=1; fi

snapshot_item "$config_target" config-target
snapshot_item "$custom_runtime" custom-runtime
snapshot_item "$guard" runtime-guard
snapshot_item "$codex_home/agents/fable.toml" fable-toml
snapshot_item "$codex_home/agents/fable-model-catalog.json" fable-model-catalog
snapshot_item "$provider_root" provider-root
snapshot_item "$provider_plist" provider-plist
snapshot_item "$runtime_plist" runtime-plist
snapshot_item "$supervisor" supervisor-root
snapshot_item "$supervisor_plist" supervisor-plist
snapshot_item "$state/status.json" supervisor-status
snapshot_item "$state/last-verified-manifest.json" supervisor-verified-manifest
snapshot_item "$state/verification-cache-key" supervisor-cache-key
snapshot_item "$state/last-error.log" supervisor-last-error
snapshot_item "$state/supervisor.stdout.log" supervisor-stdout
snapshot_item "$state/supervisor.stderr.log" supervisor-stderr
snapshot_item "$state/highest-release-serial" highest-release-serial
snapshot_item "$state/highest-release-manifest-sha256" highest-release-manifest-sha256
snapshot_item "$current" current

activation_started=1
stop_job_if_loaded "$supervisor_label"
/bin/ln -s "releases/$release_id" "$current.new.$$"
/bin/mv -f -h "$current.new.$$" "$current"

artifact_path=$("$node" -e 'const m=require(process.argv[1]); process.stdout.write(m.artifacts.runtime.path)' "$verified")
installer=${FABLE_UPDATE_INSTALL_COMMAND:-"$release_dir/scripts/install.sh"}
FABLE_SIGNED_UPDATE_INTERNAL=1 "$installer" "$release_dir/$artifact_path"

/bin/mkdir -p "$supervisor"
for asset in compatibility-manifest.mjs check-vendor-signature.mjs write-supervisor-status.mjs release-fingerprint.mjs; do
    /usr/bin/install -m 0555 "$release_dir/scripts/$asset" "$supervisor/$asset.new.$$"
    /bin/mv -f "$supervisor/$asset.new.$$" "$supervisor/$asset"
done
/usr/bin/install -m 0555 "$release_dir/scripts/supervisor.sh" "$supervisor/supervisor.sh.new.$$"
/bin/mv -f "$supervisor/supervisor.sh.new.$$" "$supervisor/supervisor.sh"
if [ -f "$supervisor/compatibility-release.pub.pem" ]; then
    /usr/bin/cmp -s "$public_key_snapshot" "$supervisor/compatibility-release.pub.pem"
else
    /usr/bin/install -m 0444 "$public_key_snapshot" "$supervisor/compatibility-release.pub.pem.new.$$"
    /bin/mv -f "$supervisor/compatibility-release.pub.pem.new.$$" "$supervisor/compatibility-release.pub.pem"
fi

rendered="$state/supervisor.plist.new.$$"
"$node" "$release_dir/scripts/render-install.mjs" template \
    "$release_dir/launchd/com.local.codex.fable-native-supervisor.plist.in" "$rendered" \
    @HOME@ "$HOME" @CODEX_HOME@ "$codex_home" @CLAUDE_BINARY@ "$claude"
/usr/bin/plutil -lint "$rendered" >/dev/null
/usr/bin/install -d -m 0755 "$launch_agents"
/bin/chmod 0644 "$rendered"
/bin/mv -f "$rendered" "$supervisor_plist"
rendered=
/bin/rm -f "$state/status.json"
"$launchctl" enable "gui/$uid/$supervisor_label" >/dev/null
bootstrap_job "gui/$uid" "$supervisor_plist"

health=${FABLE_UPDATE_HEALTH_COMMAND:-"$release_dir/scripts/verify.sh"}
if ! FABLE_VERIFY_PHASE=activation "$health"; then
    printf '%s\n' "Post-activation health failed; restoring the exact prior live state." >&2
    exit 1
fi
printf '%s\n' "$manifest_sha" > "$state/highest-release-manifest-sha256.new.$$"
/bin/chmod 0600 "$state/highest-release-manifest-sha256.new.$$"
printf '%s\n' "$serial" > "$state/highest-release-serial.new.$$"
/bin/chmod 0600 "$state/highest-release-serial.new.$$"
/bin/mv -f "$state/highest-release-manifest-sha256.new.$$" "$state/highest-release-manifest-sha256"
/bin/mv -f "$state/highest-release-serial.new.$$" "$state/highest-release-serial"
committed=1
printf '%s\n' "Activated signed compatibility release $release_id."
