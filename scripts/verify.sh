#!/bin/sh

set -eu

kit_dir=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
. "$kit_dir/release.env"
version="$CODEX_VERSION"
app=${CHATGPT_APP:-/Applications/ChatGPT.app}
codex_home=${CODEX_HOME:-"$HOME/.codex"}
claude_binary=${CLAUDE_BINARY:-"$HOME/.local/bin/claude"}
node_binary="$app/Contents/Resources/cua_node/bin/node"
guard="$codex_home/bin/codex-fable-runtime"

"$guard" --version
test "$("$app/Contents/Resources/codex" --version)" = "codex-cli $version"
test "$("$claude_binary" --version)" = "$CLAUDE_VERSION"
test "$(/bin/launchctl getenv CODEX_CLI_PATH)" = "$guard"
test "$(/bin/launchctl getenv CODEX_FABLE_NATIVE_CONTROL_URL)" = "http://127.0.0.1:42117"
test "$(/bin/launchctl getenv CODEX_FABLE_NATIVE_TOKEN)" = "$(/bin/cat "$codex_home/fable-native-provider/token")"
/usr/bin/env -i HOME="$HOME" PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/bin:/bin" \
    "$claude_binary" auth status | "$node_binary" "$kit_dir/scripts/check-auth.mjs"
"$node_binary" "$kit_dir/scripts/check-health.mjs" \
    "$codex_home/fable-native-provider/token" \
    "$codex_home/fable-native-provider/instance-id" \
    "$CLAUDE_VERSION"
"$node_binary" "$kit_dir/scripts/check-config.mjs" "$codex_home/config.toml"
"$guard" features list >/dev/null
/usr/bin/env -u CODEX_CLI_PATH -u CODEX_FABLE_NATIVE_TOKEN -u CODEX_FABLE_NATIVE_CONTROL_URL \
    CODEX_HOME="$codex_home" "$app/Contents/Resources/codex" features list >/dev/null
/bin/launchctl print "gui/$(/usr/bin/id -u)/com.local.codex.fable-native-provider" >/dev/null
/bin/launchctl print "gui/$(/usr/bin/id -u)/com.local.codex.fable-native-runtime-env" >/dev/null
test -x "$codex_home/fable-native-provider/bin/activate-runtime-env.sh"

/bin/ps -axo pid=,command= | "$node_binary" "$kit_dir/scripts/check-process.mjs" \
    "$codex_home/bin/codex-fable-runtime-$version" "$app/Contents/Resources/codex"

printf '%s\n' "Runtime verification passed. Use the documented live proof in a fresh Codex task."
