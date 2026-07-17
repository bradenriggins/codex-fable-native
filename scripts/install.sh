#!/bin/sh

set -eu

kit_dir=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
version="0.144.5"
artifact=${1:-"$kit_dir/dist/codex-fable-runtime-$version"}
app=${CHATGPT_APP:-/Applications/ChatGPT.app}
codex_home=${CODEX_HOME:-"$HOME/.codex"}
claude_binary=${CLAUDE_BINARY:-"$HOME/.local/bin/claude"}
node_binary="$app/Contents/Resources/cua_node/bin/node"
bundled="$app/Contents/Resources/codex"
launch_agents="$HOME/Library/LaunchAgents"
provider_root="$codex_home/fable-native-provider"
custom_runtime="$codex_home/bin/codex-fable-runtime-$version"
guard="$codex_home/bin/codex-fable-runtime"

for executable in "$artifact" "$bundled" "$claude_binary" "$node_binary"; do
    if [ ! -x "$executable" ]; then
        printf '%s\n' "Missing executable: $executable" >&2
        exit 1
    fi
done
if [ "$("$artifact" --version)" != "codex-cli $version" ]; then
    printf '%s\n' "Patched artifact version mismatch." >&2
    exit 1
fi
if [ "$("$bundled" --version)" != "codex-cli $version" ]; then
    printf '%s\n' "Bundled Codex version changed; port and test a new patch instead of forcing this build." >&2
    exit 1
fi

env -u CLAUDE_CONFIG_DIR -u ANTHROPIC_API_KEY -u ANTHROPIC_AUTH_TOKEN -u CLAUDE_CODE_OAUTH_TOKEN \
    -u CLAUDE_CODE_USE_BEDROCK -u CLAUDE_CODE_USE_VERTEX -u CLAUDE_CODE_USE_FOUNDRY \
    "$claude_binary" auth status | "$node_binary" "$kit_dir/scripts/check-auth.mjs"

/usr/bin/install -d -m 0755 "$codex_home/bin" "$codex_home/agents" "$provider_root/provider" "$provider_root/logs" "$launch_agents"
/usr/bin/install -m 0755 "$artifact" "$custom_runtime"
/usr/bin/install -m 0644 "$kit_dir/provider/fable-responses-provider.mjs" "$provider_root/provider/fable-responses-provider.mjs"
/usr/bin/install -m 0755 "$kit_dir/provider/interactive-pty.exp" "$provider_root/provider/interactive-pty.exp"
/usr/bin/install -m 0644 "$kit_dir/config/fable.toml" "$codex_home/agents/fable.toml"
/usr/bin/install -m 0644 "$kit_dir/config/fable-model-catalog.json" "$codex_home/agents/fable-model-catalog.json"

"$node_binary" "$kit_dir/scripts/configure.mjs" "$codex_home/config.toml"
sha256=$(/usr/bin/shasum -a 256 "$custom_runtime" | /usr/bin/awk '{print $1}')
temporary_guard=$(/usr/bin/mktemp /private/tmp/codex-fable-runtime.XXXXXX)
/usr/bin/sed \
    -e "s|@CODEX_HOME@|$codex_home|g" \
    -e "s|@CHATGPT_APP@|$app|g" \
    -e "s|@VERSION@|$version|g" \
    -e "s|@SHA256@|$sha256|g" \
    "$kit_dir/scripts/runtime-guard.in" > "$temporary_guard"
/bin/chmod 0755 "$temporary_guard"
/usr/bin/install -m 0755 "$temporary_guard" "$guard"
/bin/rm -f "$temporary_guard"

render_plist() {
    source="$1"
    destination="$2"
    temporary=$(/usr/bin/mktemp /private/tmp/fable-native-plist.XXXXXX)
    /usr/bin/sed \
        -e "s|@HOME@|$HOME|g" \
        -e "s|@CODEX_HOME@|$codex_home|g" \
        -e "s|@NODE_BINARY@|$node_binary|g" \
        -e "s|@CLAUDE_BINARY@|$claude_binary|g" \
        "$source" > "$temporary"
    /usr/bin/plutil -lint "$temporary"
    /usr/bin/install -m 0644 "$temporary" "$destination"
    /bin/rm -f "$temporary"
}

provider_plist="$launch_agents/com.local.codex.fable-native-provider.plist"
runtime_plist="$launch_agents/com.local.codex.fable-native-runtime-env.plist"
render_plist "$kit_dir/launchd/com.local.codex.fable-native-provider.plist.in" "$provider_plist"
render_plist "$kit_dir/launchd/com.local.codex.fable-native-runtime-env.plist.in" "$runtime_plist"

uid=$(/usr/bin/id -u)
/bin/launchctl bootout "gui/$uid/com.local.codex.fable-native-provider" 2>/dev/null || true
/bin/launchctl bootout "gui/$uid/com.local.codex.fable-native-runtime-env" 2>/dev/null || true
/bin/launchctl bootstrap "gui/$uid" "$provider_plist"
/bin/launchctl bootstrap "gui/$uid" "$runtime_plist"
/bin/launchctl setenv CODEX_CLI_PATH "$guard"

attempt=0
until /usr/bin/curl -fsS http://127.0.0.1:42117/healthz >/dev/null; do
    attempt=$((attempt + 1))
    if [ "$attempt" -ge 20 ]; then
        printf '%s\n' "Fable provider failed its health check." >&2
        exit 1
    fi
    /bin/sleep 1
done

"$guard" --version
"$guard" features list >/dev/null
printf '%s\n' "Installed. Fully quit and reopen ChatGPT, then run scripts/verify.sh."
