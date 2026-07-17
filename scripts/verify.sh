#!/bin/sh

set -eu

kit_dir=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
version="0.144.5"
app=${CHATGPT_APP:-/Applications/ChatGPT.app}
codex_home=${CODEX_HOME:-"$HOME/.codex"}
claude_binary=${CLAUDE_BINARY:-"$HOME/.local/bin/claude"}
node_binary="$app/Contents/Resources/cua_node/bin/node"
guard="$codex_home/bin/codex-fable-runtime"

"$guard" --version
test "$("$app/Contents/Resources/codex" --version)" = "codex-cli $version"
test "$(/bin/launchctl getenv CODEX_CLI_PATH)" = "$guard"
env -u CLAUDE_CONFIG_DIR -u ANTHROPIC_API_KEY -u ANTHROPIC_AUTH_TOKEN -u CLAUDE_CODE_OAUTH_TOKEN \
    -u CLAUDE_CODE_USE_BEDROCK -u CLAUDE_CODE_USE_VERTEX -u CLAUDE_CODE_USE_FOUNDRY \
    "$claude_binary" auth status | "$node_binary" "$kit_dir/scripts/check-auth.mjs"
/usr/bin/curl -fsS http://127.0.0.1:42117/healthz
printf '\n'
/usr/bin/grep -A4 '^\[features.multi_agent_v2\]' "$codex_home/config.toml"
if /usr/bin/grep -q '^\[agents.default\]' "$codex_home/config.toml"; then
    printf '%s\n' "Unexpected [agents.default] override." >&2
    exit 1
fi

if /bin/ps -axo command= | /usr/bin/grep -q "$codex_home/bin/codex-fable-runtime-$version .*app-server"; then
    printf '%s\n' "Desktop app-server: patched runtime active"
else
    printf '%s\n' "Desktop app-server: restart ChatGPT to activate the patched runtime" >&2
    exit 1
fi

printf '%s\n' "Static verification passed. In a fresh Codex task, call spawn_fable for the live child proof."
