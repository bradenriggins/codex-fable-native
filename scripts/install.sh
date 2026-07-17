#!/bin/sh

set -eu

kit_dir=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
. "$kit_dir/release.env"

version="$CODEX_VERSION"
artifact=${1:-"$kit_dir/dist/codex-fable-runtime-$version"}
app=${CHATGPT_APP:-/Applications/ChatGPT.app}
codex_home=${CODEX_HOME:-"$HOME/.codex"}
config_path="$codex_home/config.toml"
claude_binary=${CLAUDE_BINARY:-"$HOME/.local/bin/claude"}
node_binary="$app/Contents/Resources/cua_node/bin/node"
bundled="$app/Contents/Resources/codex"
launch_agents="$HOME/Library/LaunchAgents"
provider_root="$codex_home/fable-native-provider"
custom_runtime="$codex_home/bin/codex-fable-runtime-$version"
guard="$codex_home/bin/codex-fable-runtime"
provider_label="com.local.codex.fable-native-provider"
runtime_label="com.local.codex.fable-native-runtime-env"
provider_plist="$launch_agents/$provider_label.plist"
runtime_plist="$launch_agents/$runtime_label.plist"
install_binding="$provider_root/install-binding.json"
uid=$(/usr/bin/id -u)
provider_files="
artifact-state.mjs
auth-policy.mjs
collaboration-state.mjs
fable-responses-provider.mjs
http-boundary.mjs
interactive-pty.exp
prompt-protocol.mjs
provider-errors.mjs
request-capacity.mjs
response-replay.mjs
responses-wire.mjs
thread-lane-state.mjs
transcript-reader.mjs
"

if [ "$(uname -s)" != "Darwin" ] || [ "$(uname -m)" != "arm64" ]; then
    printf '%s\n' "This release lane supports arm64 macOS only." >&2
    exit 1
fi

signed_release_manifest=
if [ "${FABLE_SIGNED_UPDATE_INTERNAL:-0}" = "1" ]; then
    signed_root="$codex_home/fable-native"
    signed_current="$signed_root/current"
    if [ ! -L "$signed_current" ]; then
        printf '%s\n' "Signed update install requires the atomic current release pointer." >&2
        exit 78
    fi
    signed_release=$(CDPATH= cd -- "$signed_current" 2>/dev/null && pwd -P) || {
        printf '%s\n' "Signed update current release does not resolve." >&2
        exit 78
    }
    if [ "$signed_release" != "$kit_dir" ]; then
        printf '%s\n' "Signed update installer does not match the atomic current release." >&2
        exit 78
    fi
    signed_release_manifest="$kit_dir/release/compatibility-manifest.json"
    if [ ! -f "$signed_release_manifest" ]; then
        printf '%s\n' "Signed update release manifest is missing." >&2
        exit 78
    fi
fi

for executable in "$artifact" "$bundled" "$claude_binary" "$node_binary" /usr/bin/expect /usr/bin/openssl; do
    if [ ! -x "$executable" ]; then
        printf '%s\n' "Missing executable: $executable" >&2
        exit 1
    fi
done
"$node_binary" "$kit_dir/scripts/check-vendor-signature.mjs" \
    "$app" com.openai.codex 2DC432GLL2 >/dev/null
"$node_binary" "$kit_dir/scripts/check-vendor-signature.mjs" \
    "$claude_binary" com.anthropic.claude-code Q6L2SF6YDW >/dev/null
if [ "$(/usr/bin/plutil -extract CFBundleShortVersionString raw -o - "$app/Contents/Info.plist")" != "$CHATGPT_VERSION" ] || \
    [ "$(/usr/bin/plutil -extract CFBundleVersion raw -o - "$app/Contents/Info.plist")" != "$CHATGPT_BUILD" ]; then
    printf '%s\n' "ChatGPT version/build changed; use only an exact reviewed compatibility kit." >&2
    exit 1
fi
if [ "$(/usr/bin/shasum -a 256 "$bundled" | /usr/bin/awk '{print $1}')" != "$BUNDLED_CODEX_SHA256" ]; then
    printf '%s\n' "Bundled Codex checksum changed; use only an exact reviewed compatibility kit." >&2
    exit 1
fi
config_target=$("$node_binary" "$kit_dir/scripts/resolve-config-target.mjs" "$config_path")
if [ "$("$artifact" --version)" != "codex-cli $version" ]; then
    printf '%s\n' "Patched artifact version mismatch." >&2
    exit 1
fi
if [ "$("$artifact" debug fable-native-attestation 2>/dev/null || true)" != \
    "codex-fable-native protocol=$FABLE_PROTOCOL_VERSION codex=$version upstream=$CODEX_COMMIT" ]; then
    printf '%s\n' "The supplied runtime does not carry the exact native Fable build attestation." >&2
    exit 1
fi
if [ "$("$bundled" --version)" != "codex-cli $version" ]; then
    printf '%s\n' "Bundled Codex version changed; port and test a new patch instead of forcing this build." >&2
    exit 1
fi
if [ "$("$claude_binary" --version)" != "$CLAUDE_VERSION" ]; then
    printf '%s\n' "Claude CLI changed; expected '$CLAUDE_VERSION'. Revalidate the bridge before installing." >&2
    exit 1
fi

/usr/bin/env -i HOME="$HOME" PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/bin:/bin" \
    "$claude_binary" auth status | "$node_binary" "$kit_dir/scripts/check-auth.mjs"
if [ -f "$config_target" ]; then
    CODEX_HOME="$codex_home" "$artifact" features list >/dev/null
fi

previous_cli=$(/bin/launchctl getenv CODEX_CLI_PATH 2>/dev/null || true)
previous_token=$(/bin/launchctl getenv CODEX_FABLE_NATIVE_TOKEN 2>/dev/null || true)
previous_control_url=$(/bin/launchctl getenv CODEX_FABLE_NATIVE_CONTROL_URL 2>/dev/null || true)
if [ -n "$previous_cli" ] && [ "$previous_cli" != "$guard" ]; then
    printf '%s\n' "Refusing to replace existing CODEX_CLI_PATH=$previous_cli" >&2
    exit 1
fi

stage=$(/usr/bin/mktemp -d /private/tmp/codex-fable-install.XXXXXX)
backup="$stage/backup"
stage_home="$stage/codex-home"
stage_provider="$stage/provider"
stage_launch="$stage/launchd"
/bin/mkdir -p "$backup" "$stage_home/agents" "$stage_provider/provider" "$stage_provider/bin" "$stage_launch"

provider_was_loaded=0
runtime_was_loaded=0
if /bin/launchctl print "gui/$uid/$provider_label" >/dev/null 2>&1; then provider_was_loaded=1; fi
if /bin/launchctl print "gui/$uid/$runtime_label" >/dev/null 2>&1; then runtime_was_loaded=1; fi

backup_item() {
    source=$1
    key=$2
    if [ -e "$source" ]; then
        /bin/cp -p "$source" "$backup/$key"
        : > "$backup/$key.present"
    fi
}

restore_item() {
    destination=$1
    key=$2
    if [ -f "$backup/$key.present" ]; then
        /usr/bin/install -m "$3" "$backup/$key" "$destination"
    else
        /bin/rm -f "$destination"
    fi
}

rollback_failure_count=0
rollback_failures=

bootstrap_job() {
    domain=$1
    plist=$2
    attempt=0
    while ! /bin/launchctl bootstrap "$domain" "$plist" >/dev/null 2>&1; do
        attempt=$((attempt + 1))
        if [ "$attempt" -ge 150 ]; then
            /bin/launchctl bootstrap "$domain" "$plist"
            return $?
        fi
        /bin/sleep 0.1
    done
}

bootout_job() {
    label=$1
    if ! /bin/launchctl print "gui/$uid/$label" >/dev/null 2>&1; then return 0; fi
    /bin/launchctl bootout "gui/$uid/$label"
    attempt=0
    while /bin/launchctl print "gui/$uid/$label" >/dev/null 2>&1; do
        attempt=$((attempt + 1))
        if [ "$attempt" -ge 150 ]; then return 1; fi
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

rollback_bootout_if_loaded() {
    label=$1
    bootout_job "$label"
}

rollback_restore_job() {
    was_loaded=$1
    plist=$2
    if [ "$was_loaded" -eq 0 ]; then
        return 0
    fi
    if [ ! -f "$plist" ]; then
        return 1
    fi
    bootstrap_job "gui/$uid" "$plist"
}

rollback_restore_env() {
    name=$1
    value=$2
    if [ -n "$value" ]; then
        /bin/launchctl setenv "$name" "$value"
    else
        /bin/launchctl unsetenv "$name" >/dev/null 2>&1
    fi
}

rollback_restore_provider_files() {
    restore_status=0
    for provider_file in $provider_files; do
        provider_mode=0644
        if [ "$provider_file" = "interactive-pty.exp" ]; then provider_mode=0755; fi
        restore_item "$provider_root/provider/$provider_file" "provider-$provider_file" "$provider_mode" || restore_status=1
    done
    return "$restore_status"
}

committed=0
rollback() {
    status=$?
    set +e
    if [ "$committed" -eq 0 ]; then
        rollback_attempt "stop provider LaunchAgent" rollback_bootout_if_loaded "$provider_label"
        rollback_attempt "stop runtime LaunchAgent" rollback_bootout_if_loaded "$runtime_label"
        rollback_attempt "restore config.toml" restore_item "$config_target" config.toml 0600
        rollback_attempt "restore patched runtime" restore_item "$custom_runtime" custom-runtime 0755
        rollback_attempt "restore runtime guard" restore_item "$guard" runtime-guard 0755
        rollback_attempt "restore fable.toml" restore_item "$codex_home/agents/fable.toml" fable.toml 0644
        rollback_attempt "restore Fable model catalog" restore_item "$codex_home/agents/fable-model-catalog.json" fable-model-catalog.json 0644
        rollback_attempt "restore provider modules" rollback_restore_provider_files
        rollback_attempt "restore runtime environment activator" restore_item "$provider_root/bin/activate-runtime-env.sh" activate-runtime-env.sh 0755
        rollback_attempt "restore asset manifest" restore_item "$provider_root/assets.sha256" assets.sha256 0600
        rollback_attempt "restore install binding" restore_item "$provider_root/install-binding.json" install-binding.json 0600
        rollback_attempt "restore control token" restore_item "$provider_root/token" token 0600
        rollback_attempt "restore instance ID" restore_item "$provider_root/instance-id" instance-id 0600
        rollback_attempt "restore runtime manifest" restore_item "$provider_root/runtime-manifest.plist" runtime-manifest.plist 0600
        rollback_attempt "restore provider plist" restore_item "$provider_plist" provider.plist 0644
        rollback_attempt "restore runtime plist" restore_item "$runtime_plist" runtime.plist 0644
        rollback_attempt "restore provider LaunchAgent" rollback_restore_job "$provider_was_loaded" "$provider_plist"
        rollback_attempt "restore runtime LaunchAgent" rollback_restore_job "$runtime_was_loaded" "$runtime_plist"
        rollback_attempt "restore CODEX_CLI_PATH" rollback_restore_env CODEX_CLI_PATH "$previous_cli"
        rollback_attempt "restore CODEX_FABLE_NATIVE_TOKEN" rollback_restore_env CODEX_FABLE_NATIVE_TOKEN "$previous_token"
        rollback_attempt "restore CODEX_FABLE_NATIVE_CONTROL_URL" rollback_restore_env CODEX_FABLE_NATIVE_CONTROL_URL "$previous_control_url"
    fi
    rollback_attempt "remove installation staging directory" /bin/rm -rf "$stage"
    if [ "${install_lock_owned:-0}" -eq 1 ] && [ -n "${install_lock:-}" ]; then
        rollback_attempt "release installation lock" /bin/rm -rf "$install_lock"
    fi
    if [ "$committed" -eq 0 ]; then
        if [ "$rollback_failure_count" -eq 0 ]; then
            printf '%s\n' "Installation failed with status $status; prior Codex files, LaunchAgents, and environment were restored." >&2
        else
            printf 'Installation failed with status %s. Rollback encountered %s failure(s):\n%s\n' \
                "$status" "$rollback_failure_count" "$rollback_failures" >&2
        fi
    fi
    exit "$status"
}
trap rollback EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

install_state="$codex_home/fable-native/state"
/bin/mkdir -p "$install_state"
install_lock="$install_state/install.lock"
install_lock_owned=0
if ! /bin/mkdir "$install_lock" 2>/dev/null; then
    printf '%s\n' "Another native Fable installation is already active." >&2
    exit 75
fi
install_lock_owned=1
printf '%s\n' "$$" > "$install_lock/pid"

backup_item "$config_target" config.toml
backup_item "$custom_runtime" custom-runtime
backup_item "$guard" runtime-guard
backup_item "$codex_home/agents/fable.toml" fable.toml
backup_item "$codex_home/agents/fable-model-catalog.json" fable-model-catalog.json
for provider_file in $provider_files; do
    backup_item "$provider_root/provider/$provider_file" "provider-$provider_file"
done
backup_item "$provider_root/bin/activate-runtime-env.sh" activate-runtime-env.sh
backup_item "$provider_root/assets.sha256" assets.sha256
backup_item "$install_binding" install-binding.json
backup_item "$provider_root/token" token
backup_item "$provider_root/instance-id" instance-id
backup_item "$provider_root/runtime-manifest.plist" runtime-manifest.plist
backup_item "$provider_plist" provider.plist
backup_item "$runtime_plist" runtime.plist

if [ -f "$provider_root/token" ]; then
    /bin/cp "$provider_root/token" "$stage_provider/token"
else
    /usr/bin/openssl rand -hex 32 > "$stage_provider/token"
fi
/bin/chmod 0600 "$stage_provider/token"
/usr/bin/uuidgen | /usr/bin/tr '[:upper:]' '[:lower:]' > "$stage_provider/instance-id"
/bin/chmod 0600 "$stage_provider/instance-id"

staged_token=$(/bin/cat "$stage_provider/token")
if [ -n "$previous_token" ] && [ "$previous_token" != "$staged_token" ]; then
    printf '%s\n' "Refusing to replace an unrelated CODEX_FABLE_NATIVE_TOKEN environment value." >&2
    exit 1
fi

/usr/bin/install -m 0644 "$kit_dir/config/fable.toml" "$stage_home/agents/fable.toml"
/usr/bin/install -m 0644 "$kit_dir/config/fable-model-catalog.json" "$stage_home/agents/fable-model-catalog.json"
if [ -f "$config_target" ]; then
    /bin/cp "$config_target" "$stage_home/config.toml"
fi
"$node_binary" "$kit_dir/scripts/configure.mjs" "$stage_home/config.toml"
"$node_binary" "$kit_dir/scripts/check-config.mjs" "$stage_home/config.toml"
config_changed=0
if [ -f "$stage_home/config.toml" ]; then
    if [ ! -f "$config_target" ] || ! /usr/bin/cmp -s "$config_target" "$stage_home/config.toml"; then
        config_changed=1
    fi
fi
CODEX_HOME="$stage_home" "$artifact" features list >/dev/null

for provider_file in $provider_files; do
    provider_mode=0644
    if [ "$provider_file" = "interactive-pty.exp" ]; then provider_mode=0755; fi
    /usr/bin/install -m "$provider_mode" "$kit_dir/provider/$provider_file" "$stage_provider/provider/$provider_file"
done
/usr/bin/install -m 0755 "$kit_dir/scripts/activate-runtime-env.sh" "$stage_provider/bin/activate-runtime-env.sh"

asset_count=0
: > "$stage_provider/assets.sha256"
record_asset() {
    source=$1
    expected_mode=$2
    relative_path=$3
    source_sha256=$(/usr/bin/shasum -a 256 "$source" | /usr/bin/awk '{print $1}')
    printf '%s %s %s\n' "$source_sha256" "$expected_mode" "$relative_path" >> "$stage_provider/assets.sha256"
    asset_count=$((asset_count + 1))
}
record_asset "$stage_home/agents/fable.toml" 0644 agents/fable.toml
record_asset "$stage_home/agents/fable-model-catalog.json" 0644 agents/fable-model-catalog.json
for provider_file in $provider_files; do
    provider_mode=0644
    if [ "$provider_file" = "interactive-pty.exp" ]; then provider_mode=0755; fi
    record_asset "$stage_provider/provider/$provider_file" "$provider_mode" "fable-native-provider/provider/$provider_file"
done
record_asset "$stage_provider/bin/activate-runtime-env.sh" 0755 fable-native-provider/bin/activate-runtime-env.sh
/bin/chmod 0600 "$stage_provider/assets.sha256"
if [ -n "$signed_release_manifest" ]; then
    "$node_binary" "$kit_dir/scripts/verify-live-install.mjs" write-binding \
        --manifest "$signed_release_manifest" --release-root "$kit_dir" \
        --destination "$stage_provider/install-binding.json"
fi

custom_sha256=$(/usr/bin/shasum -a 256 "$artifact" | /usr/bin/awk '{print $1}')
bundled_sha256=$(/usr/bin/shasum -a 256 "$bundled" | /usr/bin/awk '{print $1}')
if [ "$custom_sha256" = "$bundled_sha256" ]; then
    printf '%s\n' "Refusing to install the untouched bundled Codex binary as the native Fable runtime." >&2
    exit 1
fi
asset_manifest_sha256=$(/usr/bin/shasum -a 256 "$stage_provider/assets.sha256" | /usr/bin/awk '{print $1}')
"$node_binary" "$kit_dir/scripts/render-install.mjs" manifest \
    "$stage_provider/runtime-manifest.plist" "$custom_runtime" "$bundled" "codex-cli $version" \
    "$custom_sha256" "$bundled_sha256" "$provider_root/assets.sha256" "$asset_manifest_sha256" "$asset_count" \
    "$codex_home/agents/fable.toml"

"$node_binary" "$kit_dir/scripts/render-install.mjs" template \
    "$kit_dir/launchd/com.local.codex.fable-native-provider.plist.in" "$stage_launch/provider.plist" \
    @HOME@ "$HOME" @CODEX_HOME@ "$codex_home" @NODE_BINARY@ "$node_binary" \
    @CLAUDE_BINARY@ "$claude_binary" @CLAUDE_VERSION@ "$CLAUDE_VERSION"
"$node_binary" "$kit_dir/scripts/render-install.mjs" template \
    "$kit_dir/launchd/com.local.codex.fable-native-runtime-env.plist.in" "$stage_launch/runtime.plist" \
    @HOME@ "$HOME" @CODEX_HOME@ "$codex_home"
/usr/bin/plutil -lint "$stage_provider/runtime-manifest.plist" "$stage_launch/provider.plist" "$stage_launch/runtime.plist"

/bin/mkdir -p "$codex_home/bin" "$codex_home/agents"
/usr/bin/install -d -m 0700 "$provider_root" "$provider_root/provider" "$provider_root/bin" \
    "$provider_root/logs" "$provider_root/control"
/usr/bin/install -d -m 0755 "$launch_agents"
/usr/bin/install -m 0755 "$artifact" "$custom_runtime"
/usr/bin/install -m 0755 "$kit_dir/scripts/runtime-guard.sh" "$guard"
for provider_file in $provider_files; do
    provider_mode=0644
    if [ "$provider_file" = "interactive-pty.exp" ]; then provider_mode=0755; fi
    /usr/bin/install -m "$provider_mode" "$stage_provider/provider/$provider_file" "$provider_root/provider/$provider_file"
done
/usr/bin/install -m 0755 "$stage_provider/bin/activate-runtime-env.sh" "$provider_root/bin/activate-runtime-env.sh"
/usr/bin/install -m 0600 "$stage_provider/assets.sha256" "$provider_root/assets.sha256"
if [ -f "$stage_provider/install-binding.json" ]; then
    /usr/bin/install -m 0600 "$stage_provider/install-binding.json" "$install_binding"
fi
/usr/bin/install -m 0600 "$stage_provider/token" "$provider_root/token"
/usr/bin/install -m 0600 "$stage_provider/instance-id" "$provider_root/instance-id"
/usr/bin/install -m 0600 "$stage_provider/runtime-manifest.plist" "$provider_root/runtime-manifest.plist"
/usr/bin/install -m 0644 "$kit_dir/config/fable.toml" "$codex_home/agents/fable.toml"
/usr/bin/install -m 0644 "$kit_dir/config/fable-model-catalog.json" "$codex_home/agents/fable-model-catalog.json"
/usr/bin/install -m 0644 "$stage_launch/provider.plist" "$provider_plist"
/usr/bin/install -m 0644 "$stage_launch/runtime.plist" "$runtime_plist"

bootout_job "$provider_label"
bootstrap_job "gui/$uid" "$provider_plist"

attempt=0
until "$node_binary" "$kit_dir/scripts/check-health.mjs" \
    "$provider_root/token" "$provider_root/instance-id" "$CLAUDE_VERSION" >/dev/null 2>&1; do
    attempt=$((attempt + 1))
    if [ "$attempt" -ge 20 ]; then
        printf '%s\n' "Fable provider failed its authenticated identity check." >&2
        exit 1
    fi
    /bin/sleep 1
done

if [ "$config_changed" -eq 1 ]; then
    /usr/bin/install -m 0600 "$stage_home/config.toml" "$config_target"
fi
bootout_job "$runtime_label"
if [ -z "$signed_release_manifest" ]; then
    bootstrap_job "gui/$uid" "$runtime_plist"
    "$provider_root/bin/activate-runtime-env.sh"
fi

"$guard" --version
"$guard" features list >/dev/null
committed=1
printf '%s\n' "Installed transactionally. Fully quit and reopen ChatGPT, then run scripts/verify.sh."
