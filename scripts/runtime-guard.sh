#!/bin/sh

set -eu

guard_dir=$(CDPATH= cd -- "$(dirname "$0")" && pwd)
codex_home=$(dirname "$guard_dir")
manifest="$codex_home/fable-native-provider/runtime-manifest.plist"
bundled_runtime=${CHATGPT_APP:-/Applications/ChatGPT.app}/Contents/Resources/codex
launchctl_command=${FABLE_RUNTIME_GUARD_LAUNCHCTL:-/bin/launchctl}

read_manifest() {
    /usr/bin/plutil -extract "$1" raw -o - "$manifest"
}

fallback_to_bundled() {
    reason="$1"
    shift
    if [ -z "${bundled_runtime:-}" ] || [ ! -x "$bundled_runtime" ]; then
        printf '%s\n' "Fable native runtime guard failed: $reason; bundled Codex runtime is unavailable." >&2
        exit 78
    fi
    printf '%s\n' "Fable native runtime disabled: $reason. Using the bundled Codex runtime." >&2
    status_root="$codex_home/fable-native/state"
    /bin/mkdir -p "$status_root" >/dev/null 2>&1 || true
    printf '%s\n' '{"code":"runtime_guard_fallback","detail":"see runtime guard stderr; stable supervisor remains loaded"}' > \
        "$status_root/runtime-guard-status.json.new" 2>/dev/null || true
    /bin/mv -f "$status_root/runtime-guard-status.json.new" "$status_root/runtime-guard-status.json" 2>/dev/null || true
    "$launchctl_command" unsetenv CODEX_CLI_PATH >/dev/null 2>&1 || true
    "$launchctl_command" unsetenv CODEX_FABLE_NATIVE_TOKEN >/dev/null 2>&1 || true
    "$launchctl_command" unsetenv CODEX_FABLE_NATIVE_CONTROL_URL >/dev/null 2>&1 || true
    uid=$(/usr/bin/id -u)
    "$launchctl_command" bootout "gui/$uid/com.local.codex.fable-native-provider" >/dev/null 2>&1 || true
    "$launchctl_command" bootout "gui/$uid/com.local.codex.fable-native-runtime-env" >/dev/null 2>&1 || true
    # com.local.codex.fable-native-supervisor is intentionally never unloaded here.
    unset CODEX_CLI_PATH CODEX_FABLE_NATIVE_TOKEN CODEX_FABLE_NATIVE_CONTROL_URL
    exec "$bundled_runtime" "$@"
}

if [ ! -f "$manifest" ]; then
    fallback_to_bundled "the runtime manifest is missing" "$@"
fi

custom_runtime=$(read_manifest custom_runtime 2>/dev/null || true)
manifest_bundled_runtime=$(read_manifest bundled_runtime 2>/dev/null || true)
expected_version=$(read_manifest expected_version 2>/dev/null || true)
expected_custom_sha256=$(read_manifest custom_sha256 2>/dev/null || true)
expected_bundled_sha256=$(read_manifest bundled_sha256 2>/dev/null || true)
asset_manifest=$(read_manifest asset_manifest 2>/dev/null || true)
expected_asset_manifest_sha256=$(read_manifest asset_manifest_sha256 2>/dev/null || true)
expected_asset_count=$(read_manifest asset_count 2>/dev/null || true)
fable_role_path=$(read_manifest fable_role_path 2>/dev/null || true)
fable_provider_override=$(read_manifest fable_provider_override 2>/dev/null || true)
fable_role_override=$(read_manifest fable_role_override 2>/dev/null || true)
expected_fable_overrides_sha256=$(read_manifest fable_overrides_sha256 2>/dev/null || true)

if [ -z "$custom_runtime" ] || [ -z "$manifest_bundled_runtime" ] || [ -z "$expected_version" ] || \
    [ -z "$expected_custom_sha256" ] || [ -z "$expected_bundled_sha256" ] || \
    [ -z "$asset_manifest" ] || [ -z "$expected_asset_manifest_sha256" ] || [ -z "$expected_asset_count" ] || \
    [ -z "$fable_role_path" ] || [ -z "$fable_provider_override" ] || [ -z "$fable_role_override" ] || \
    [ -z "$expected_fable_overrides_sha256" ]; then
    fallback_to_bundled "the runtime manifest is invalid" "$@"
fi
bundled_runtime="$manifest_bundled_runtime"

expected_provider_override='model_providers.fable_subscription={ name = "Fable subscription bridge", base_url = "http://127.0.0.1:42117/v1", wire_api = "responses", requires_openai_auth = false, env_http_headers = { "X-Codex-Fable-Native-Token" = "CODEX_FABLE_NATIVE_TOKEN" } }'
if [ "$fable_role_path" != "$codex_home/agents/fable.toml" ] || \
    [ "$fable_provider_override" != "$expected_provider_override" ]; then
    fallback_to_bundled "the runtime-only Fable overlay identity is invalid" "$@"
fi
if printf '%s' "$fable_role_path" | LC_ALL=C /usr/bin/grep -q '[[:cntrl:]]'; then
    fallback_to_bundled "the runtime-only Fable role path contains a control character" "$@"
fi
fable_role_path_toml=$(printf '%s' "$fable_role_path" | \
    /usr/bin/sed -e 's/\\/\\\\/g' -e 's/"/\\"/g')
expected_role_override="agents.fable={ description = \"Fable 5 through the signed-in Claude Max binary; read-only and Codex-tool mediated.\", config_file = \"$fable_role_path_toml\", nickname_candidates = [ \"Fable\" ] }"
if [ "$fable_role_override" != "$expected_role_override" ]; then
    fallback_to_bundled "the runtime-only Fable role overlay is invalid" "$@"
fi
fable_overrides_sha256=$(printf '%s\n%s\n' "$fable_provider_override" "$fable_role_override" | \
    /usr/bin/shasum -a 256 | /usr/bin/awk '{print $1}')
if [ "$fable_overrides_sha256" != "$expected_fable_overrides_sha256" ]; then
    fallback_to_bundled "the runtime-only Fable overlay checksum does not match" "$@"
fi

if [ "$asset_manifest" != "$codex_home/fable-native-provider/assets.sha256" ] || [ ! -f "$asset_manifest" ]; then
    fallback_to_bundled "the installed asset manifest is missing or has an unexpected path" "$@"
fi
asset_manifest_sha256=$(/usr/bin/shasum -a 256 "$asset_manifest" | /usr/bin/awk '{print $1}')
if [ "$asset_manifest_sha256" != "$expected_asset_manifest_sha256" ]; then
    fallback_to_bundled "the installed asset manifest checksum does not match" "$@"
fi

asset_count=0
asset_error=
while IFS=' ' read -r expected_asset_sha256 expected_asset_mode relative_asset_path extra; do
    if [ -z "$expected_asset_sha256" ] && [ -z "$expected_asset_mode" ] && [ -z "$relative_asset_path" ] && [ -z "$extra" ]; then
        continue
    fi
    case "$expected_asset_sha256" in
        *[!0-9a-f]*|'') asset_error="an asset checksum is invalid"; break ;;
    esac
    if [ "${#expected_asset_sha256}" -ne 64 ] || [ -z "$relative_asset_path" ] || [ -n "$extra" ]; then
        asset_error="an asset manifest entry is malformed"
        break
    fi
    case "$expected_asset_mode" in
        0644|0755) ;;
        *) asset_error="an asset mode is invalid"; break ;;
    esac
    case "$relative_asset_path" in
        agents/fable.toml|agents/fable-model-catalog.json|fable-native-provider/bin/activate-runtime-env.sh|fable-native-provider/provider/*) ;;
        *) asset_error="an asset manifest path is outside the native Fable installation"; break ;;
    esac
    case "$relative_asset_path" in
        /*|*'..'*|*'//'*) asset_error="an asset manifest path is unsafe"; break ;;
    esac
    installed_asset="$codex_home/$relative_asset_path"
    if [ ! -f "$installed_asset" ]; then
        asset_error="the installed asset '$relative_asset_path' is missing"
        break
    fi
    installed_asset_mode=$(/usr/bin/stat -f '%Lp' "$installed_asset")
    if [ "0$installed_asset_mode" != "$expected_asset_mode" ]; then
        asset_error="the installed asset '$relative_asset_path' mode is $installed_asset_mode, expected $expected_asset_mode"
        break
    fi
    installed_asset_sha256=$(/usr/bin/shasum -a 256 "$installed_asset" | /usr/bin/awk '{print $1}')
    if [ "$installed_asset_sha256" != "$expected_asset_sha256" ]; then
        asset_error="the installed asset '$relative_asset_path' checksum does not match"
        break
    fi
    asset_count=$((asset_count + 1))
done < "$asset_manifest"

if [ -n "$asset_error" ] || [ "$asset_count" != "$expected_asset_count" ]; then
    if [ -z "$asset_error" ]; then
        asset_error="the installed asset count is $asset_count, expected $expected_asset_count"
    fi
    fallback_to_bundled "$asset_error" "$@"
fi

if [ ! -x "$custom_runtime" ]; then
    fallback_to_bundled "the patched runtime is missing" "$@"
fi

custom_sha256=$(/usr/bin/shasum -a 256 "$custom_runtime" | /usr/bin/awk '{print $1}')
if [ "$custom_sha256" != "$expected_custom_sha256" ]; then
    fallback_to_bundled "the patched runtime checksum does not match" "$@"
fi

custom_version=$("$custom_runtime" --version 2>/dev/null || true)
if [ "$custom_version" != "$expected_version" ]; then
    fallback_to_bundled "the patched runtime version is '$custom_version', expected '$expected_version'" "$@"
fi

if [ ! -x "$bundled_runtime" ]; then
    fallback_to_bundled "the bundled Codex runtime is missing" "$@"
fi

bundled_sha256=$(/usr/bin/shasum -a 256 "$bundled_runtime" | /usr/bin/awk '{print $1}')
if [ "$bundled_sha256" != "$expected_bundled_sha256" ]; then
    fallback_to_bundled "the bundled Codex runtime checksum changed" "$@"
fi

bundled_version=$("$bundled_runtime" --version 2>/dev/null || true)
if [ "$bundled_version" != "$expected_version" ]; then
    fallback_to_bundled "Codex Desktop now bundles '$bundled_version', expected '$expected_version'" "$@"
fi

exec "$custom_runtime" "$@" -c "$fable_provider_override" -c "$fable_role_override"
