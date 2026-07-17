#!/bin/sh

set -eu

codex_home=${CODEX_HOME:-"$HOME/.codex"}
root="$codex_home/fable-native"
app=${CHATGPT_APP:-/Applications/ChatGPT.app}
claude=${CLAUDE_BINARY:-"$HOME/.local/bin/claude"}
node=${FABLE_NODE_BINARY:-"$app/Contents/Resources/cua_node/bin/node"}

printf 'ChatGPT: %s (%s)\n' \
    "$(/usr/bin/plutil -extract CFBundleShortVersionString raw -o - "$app/Contents/Info.plist")" \
    "$(/usr/bin/plutil -extract CFBundleVersion raw -o - "$app/Contents/Info.plist")"
printf 'Bundled Codex: %s\n' "$("$app/Contents/Resources/codex" --version)"
printf 'Claude: %s\n' "$("$claude" --version)"
"$node" "$(CDPATH= cd -- "$(dirname "$0")" && pwd)/check-vendor-signature.mjs" "$app" com.openai.codex 2DC432GLL2 >/dev/null
"$node" "$(CDPATH= cd -- "$(dirname "$0")" && pwd)/check-vendor-signature.mjs" "$claude" com.anthropic.claude-code Q6L2SF6YDW >/dev/null
printf '%s\n' "Vendor signatures: valid"
if [ -L "$root/current" ]; then
    printf 'Current compatibility release: %s\n' "$(/usr/bin/readlink "$root/current")"
else
    printf '%s\n' "Current compatibility release: none"
fi
if [ -f "$root/state/status.json" ]; then
    printf 'Supervisor status: %s\n' "$(/bin/cat "$root/state/status.json")"
else
    printf '%s\n' "Supervisor status: unavailable"
fi
printf 'Stock config SHA-256: %s\n' "$(/usr/bin/shasum -a 256 "$codex_home/config.toml" 2>/dev/null | /usr/bin/awk '{print $1}')"
printf '%s\n' "Doctor is read-only; it did not activate, install, or rewrite anything."
