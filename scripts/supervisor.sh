#!/bin/sh

set -eu

codex_home=${CODEX_HOME:-"$HOME/.codex"}
root=${FABLE_SUPERVISOR_ROOT:-"$codex_home/fable-native"}
state="$root/state"
releases="$root/releases"
current="$root/current"
supervisor_home="$root/supervisor"
node=${FABLE_NODE_BINARY:-/Applications/ChatGPT.app/Contents/Resources/cua_node/bin/node}
manifest_tool=${FABLE_MANIFEST_TOOL:-"$supervisor_home/compatibility-manifest.mjs"}
vendor_tool=${FABLE_VENDOR_TOOL:-"$supervisor_home/check-vendor-signature.mjs"}
status_tool=${FABLE_STATUS_TOOL:-"$supervisor_home/write-supervisor-status.mjs"}
fingerprint_tool=${FABLE_FINGERPRINT_TOOL:-"$supervisor_home/release-fingerprint.mjs"}
public_key=${FABLE_TRUST_KEY:-"$supervisor_home/compatibility-release.pub.pem"}
launchctl=${FABLE_SUPERVISOR_LAUNCHCTL:-/bin/launchctl}
app=${CHATGPT_APP:-/Applications/ChatGPT.app}
claude=${CLAUDE_BINARY:-"$HOME/.local/bin/claude"}
uid=$(/usr/bin/id -u)
provider_label=com.local.codex.fable-native-provider
runtime_label=com.local.codex.fable-native-runtime-env
supervisor_label=com.local.codex.fable-native-supervisor
lock="$state/supervisor.lock"
status_file="$state/status.json"

/bin/mkdir -p "$state"
if ! /bin/mkdir "$lock" 2>/dev/null; then
    "$node" "$status_tool" "$status_file" lock_busy "another supervisor pass is active"
    exit 0
fi
trap '/bin/rmdir "$lock" >/dev/null 2>&1 || true' EXIT HUP INT TERM

write_status() {
    "$node" "$status_tool" "$status_file" "$1" "${2:-}"
}

bootstrap_job() {
    domain=$1
    plist=$2
    attempt=0
    while ! "$launchctl" bootstrap "$domain" "$plist" >/dev/null 2>&1; do
        attempt=$((attempt + 1))
        if [ "$attempt" -ge 150 ]; then return 1; fi
        /bin/sleep 0.1
    done
}

deactivate() {
    reason=$1
    detail=${2:-}
    "$launchctl" unsetenv CODEX_CLI_PATH >/dev/null 2>&1 || true
    "$launchctl" unsetenv CODEX_FABLE_NATIVE_TOKEN >/dev/null 2>&1 || true
    "$launchctl" unsetenv CODEX_FABLE_NATIVE_CONTROL_URL >/dev/null 2>&1 || true
    "$launchctl" bootout "gui/$uid/$provider_label" >/dev/null 2>&1 || true
    "$launchctl" bootout "gui/$uid/$runtime_label" >/dev/null 2>&1 || true
    # Deliberately never boot out $supervisor_label. It owns recovery after a compatible kit appears.
    write_status "$reason" "$detail"
    exit 0
}

if [ ! -L "$current" ]; then
    deactivate no_current_release "the atomic current pointer is absent"
fi
release=$(/usr/bin/readlink "$current")
case "$release" in
    /*) release_dir=$release ;;
    *) release_dir="$root/$release" ;;
esac
release_dir=$(CDPATH= cd -- "$release_dir" 2>/dev/null && pwd -P) || deactivate current_pointer_invalid "current does not resolve"
releases_dir=$(CDPATH= cd -- "$releases" 2>/dev/null && pwd -P) || deactivate current_pointer_invalid "releases directory is absent"
case "$release_dir" in
    "$releases_dir"/*) ;;
    *) deactivate current_pointer_invalid "current resolves outside the immutable releases directory" ;;
esac

manifest="$release_dir/release/compatibility-manifest.json"
signature="$release_dir/release/compatibility-manifest.sig"
live_tool="$release_dir/scripts/verify-live-install.mjs"
highest_serial=0
if [ -f "$state/highest-release-serial" ]; then
    highest_serial=$(/bin/cat "$state/highest-release-serial")
fi
case "$highest_serial" in *[!0-9]*|'') deactivate state_invalid "highest release serial is invalid" ;; esac
highest_manifest_sha256=
if [ "$highest_serial" -gt 0 ]; then
    if [ ! -f "$state/highest-release-manifest-sha256" ]; then
        deactivate state_invalid "activated release manifest checksum state is missing"
    fi
    highest_manifest_sha256=$(/bin/cat "$state/highest-release-manifest-sha256")
    case "$highest_manifest_sha256" in
        *[!0-9a-f]*|'') deactivate state_invalid "activated release manifest checksum state is invalid" ;;
    esac
    if [ "${#highest_manifest_sha256}" -ne 64 ]; then
        deactivate state_invalid "activated release manifest checksum state is invalid"
    fi
fi

for executable in "$node" "$manifest_tool" "$vendor_tool" "$status_tool" "$fingerprint_tool" "$live_tool" "$app/Contents/Resources/codex" "$claude"; do
    if [ ! -x "$executable" ] && [ ! -r "$executable" ]; then
        deactivate bootstrap_missing "required path is unavailable: $executable"
    fi
done

app_version=$(/usr/bin/plutil -extract CFBundleShortVersionString raw -o - "$app/Contents/Info.plist" 2>/dev/null || true)
app_build=$(/usr/bin/plutil -extract CFBundleVersion raw -o - "$app/Contents/Info.plist" 2>/dev/null || true)
bundled="$app/Contents/Resources/codex"
bundled_version=
claude_version=

live_fingerprint() {
    "$node" "$live_tool" fingerprint \
        --verified "$verified" --release-root "$release_dir" --home "$HOME" --codex-home "$codex_home" \
        --app "$app" --node-binary "$app/Contents/Resources/cua_node/bin/node" --claude-binary "$claude"
}

verify_live_install() {
    "$node" "$live_tool" verify \
        --verified "$verified" --release-root "$release_dir" --home "$HOME" --codex-home "$codex_home" \
        --app "$app" --node-binary "$app/Contents/Resources/cua_node/bin/node" --claude-binary "$claude"
}

cache_check_manifest() {
    if [ "$highest_serial" -gt 0 ]; then
        "$node" "$manifest_tool" cache-check --verified "$verified" --minimum-serial "$highest_serial" \
            --minimum-serial-manifest-sha256 "$highest_manifest_sha256" --manifest-sha256 "$manifest_sha256" \
            --app-version "$app_version" --app-build "$app_build" \
            --bundled-version "$bundled_version" --bundled-sha256 "$expected_bundled_sha256" \
            --claude-version "$claude_version"
    else
        "$node" "$manifest_tool" cache-check --verified "$verified" --minimum-serial "$highest_serial" \
            --app-version "$app_version" --app-build "$app_build" \
            --bundled-version "$bundled_version" --bundled-sha256 "$expected_bundled_sha256" \
            --claude-version "$claude_version"
    fi
}

verify_manifest() {
    if [ "$highest_serial" -gt 0 ]; then
        "$node" "$manifest_tool" verify \
            --manifest "$manifest" --signature "$signature" --public-key "$public_key" \
            --release-root "$release_dir" --minimum-serial "$highest_serial" \
            --minimum-serial-manifest-sha256 "$highest_manifest_sha256" \
            --app-version "$app_version" --app-build "$app_build" \
            --bundled-version "$bundled_version" --bundled-sha256 "$bundled_sha256" \
            --claude-version "$claude_version"
    else
        "$node" "$manifest_tool" verify \
            --manifest "$manifest" --signature "$signature" --public-key "$public_key" \
            --release-root "$release_dir" --minimum-serial "$highest_serial" \
            --app-version "$app_version" --app-build "$app_build" \
            --bundled-version "$bundled_version" --bundled-sha256 "$bundled_sha256" \
            --claude-version "$claude_version"
    fi
}

verified="$state/last-verified-manifest.json"
cache_key_file="$state/verification-cache-key"
cache_hit=0
if [ -f "$manifest" ] && [ -f "$signature" ] && [ -f "$public_key" ] && [ -f "$verified" ]; then
    cached_versions=$("$node" -e \
        'const fs=require("fs"); const m=JSON.parse(fs.readFileSync(process.argv[1])); process.stdout.write(`${m.bundled_codex.version}\n${m.claude.version}\n`)' \
        "$verified" 2>/dev/null || true)
    bundled_version=$(printf '%s\n' "$cached_versions" | /usr/bin/sed -n '1p')
    claude_version=$(printf '%s\n' "$cached_versions" | /usr/bin/sed -n '2p')
    quick_fingerprint=$("$node" "$fingerprint_tool" "$verified" "$release_dir" \
        "$bundled" "$claude" "$app/Contents/MacOS/ChatGPT" 2>/dev/null || true)
    quick_live_fingerprint=$(live_fingerprint 2>/dev/null || true)
    manifest_sha256=$(/usr/bin/shasum -a 256 "$manifest" | /usr/bin/awk '{print $1}')
    signature_sha256=$(/usr/bin/shasum -a 256 "$signature" | /usr/bin/awk '{print $1}')
    public_key_sha256=$(/usr/bin/shasum -a 256 "$public_key" | /usr/bin/awk '{print $1}')
    verified_sha256=$(/usr/bin/shasum -a 256 "$verified" | /usr/bin/awk '{print $1}')
    candidate_cache_key=$(printf '%s\n' "$release_dir" "$manifest_sha256" "$signature_sha256" \
        "$public_key_sha256" "$verified_sha256" "$app_version" "$app_build" "$bundled_version" \
        "$claude_version" "$quick_fingerprint" "$quick_live_fingerprint" | /usr/bin/shasum -a 256 | /usr/bin/awk '{print $1}')
    if [ -n "$quick_fingerprint" ] && [ -n "$quick_live_fingerprint" ] && [ -f "$cache_key_file" ] && \
        [ "$(/bin/cat "$cache_key_file")" = "$candidate_cache_key" ]; then
        expected_bundled_sha256=$("$node" -e \
            'const fs=require("fs"); process.stdout.write(JSON.parse(fs.readFileSync(process.argv[1])).bundled_codex.sha256)' \
            "$verified" 2>/dev/null || true)
        if cache_check_manifest >/dev/null 2> "$state/last-error.log"; then
            cache_hit=1
        fi
    fi
fi

if [ "$cache_hit" -eq 0 ]; then
    bundled_version=$("$bundled" --version 2>/dev/null || true)
    claude_version=$("$claude" --version 2>/dev/null || true)
    if ! "$node" "$vendor_tool" "$app" com.openai.codex 2DC432GLL2 >/dev/null 2>&1; then
        deactivate vendor_signature_invalid "ChatGPT is not signed by the pinned OpenAI identity"
    fi
    if ! "$node" "$vendor_tool" "$claude" com.anthropic.claude-code Q6L2SF6YDW >/dev/null 2>&1; then
        deactivate vendor_signature_invalid "Claude is not signed by the pinned Anthropic identity"
    fi
    bundled_sha256=$(/usr/bin/shasum -a 256 "$bundled" 2>/dev/null | /usr/bin/awk '{print $1}')
    if ! verify_manifest > "$verified.new" 2> "$state/last-error.log"; then
        /bin/rm -f "$verified.new"
        deactivate compatibility_mismatch "signed release does not match the installed vendor tuple or assets"
    fi
    /bin/mv -f "$verified.new" "$verified"
    if ! verify_live_install >/dev/null 2> "$state/last-error.log"; then
        deactivate live_install_mismatch "live native Fable assets do not belong to the atomic current release"
    fi
    quick_fingerprint=$("$node" "$fingerprint_tool" "$verified" "$release_dir" \
        "$bundled" "$claude" "$app/Contents/MacOS/ChatGPT")
    quick_live_fingerprint=$(live_fingerprint)
    manifest_sha256=$(/usr/bin/shasum -a 256 "$manifest" | /usr/bin/awk '{print $1}')
    signature_sha256=$(/usr/bin/shasum -a 256 "$signature" | /usr/bin/awk '{print $1}')
    public_key_sha256=$(/usr/bin/shasum -a 256 "$public_key" | /usr/bin/awk '{print $1}')
    verified_sha256=$(/usr/bin/shasum -a 256 "$verified" | /usr/bin/awk '{print $1}')
    candidate_cache_key=$(printf '%s\n' "$release_dir" "$manifest_sha256" "$signature_sha256" \
        "$public_key_sha256" "$verified_sha256" "$app_version" "$app_build" "$bundled_version" \
        "$claude_version" "$quick_fingerprint" "$quick_live_fingerprint" | /usr/bin/shasum -a 256 | /usr/bin/awk '{print $1}')
    printf '%s\n' "$candidate_cache_key" > "$cache_key_file.new"
    /bin/chmod 0600 "$cache_key_file.new"
    /bin/mv -f "$cache_key_file.new" "$cache_key_file"
fi

activation_release=$(CDPATH= cd -- "$current" 2>/dev/null && pwd -P) || \
    deactivate current_pointer_invalid "current stopped resolving before activation"
if [ "$activation_release" != "$release_dir" ]; then
    deactivate current_pointer_changed "current changed during supervisor verification"
fi
activation_live_fingerprint=$(live_fingerprint 2>/dev/null || true)
if [ -z "$activation_live_fingerprint" ] || [ "$activation_live_fingerprint" != "$quick_live_fingerprint" ]; then
    deactivate live_install_mismatch "live native Fable assets changed during supervisor verification"
fi

provider_plist="$HOME/Library/LaunchAgents/$provider_label.plist"
runtime_plist="$HOME/Library/LaunchAgents/$runtime_label.plist"
if [ ! -f "$provider_plist" ] || [ ! -f "$runtime_plist" ]; then
    deactivate activation_assets_missing "rendered provider/runtime LaunchAgents are missing"
fi
if ! "$launchctl" print "gui/$uid/$provider_label" >/dev/null 2>&1; then
    bootstrap_job "gui/$uid" "$provider_plist" || deactivate activation_failed "provider bootstrap failed"
fi
if ! "$launchctl" print "gui/$uid/$runtime_label" >/dev/null 2>&1; then
    bootstrap_job "gui/$uid" "$runtime_plist" || deactivate activation_failed "runtime environment bootstrap failed"
fi

activator="$codex_home/fable-native-provider/bin/activate-runtime-env.sh"
if [ ! -x "$activator" ] || ! FABLE_SUPERVISOR_ACTIVATION=1 "$activator"; then
    deactivate activation_failed "runtime environment activation failed"
fi
if [ "$cache_hit" -eq 1 ]; then
    write_status compatible_active "cached exact tuple, immutable release, and live-asset metadata are unchanged"
else
    write_status compatible_active "exact signed compatibility kit passed full verification"
fi
