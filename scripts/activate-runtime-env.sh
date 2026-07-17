#!/bin/sh

set -eu

script_dir=$(CDPATH= cd -- "$(dirname "$0")" && pwd)
provider_root=$(dirname "$script_dir")
codex_home=$(dirname "$provider_root")
token_file="$provider_root/token"
guard="$codex_home/bin/codex-fable-runtime"

if [ ! -x "$guard" ] || [ ! -r "$token_file" ]; then
    printf '%s\n' "Native Fable runtime environment is incomplete." >&2
    exit 78
fi

token=$(/bin/cat "$token_file")
if [ -z "$token" ]; then
    printf '%s\n' "Native Fable control token is empty." >&2
    exit 78
fi

/bin/launchctl setenv CODEX_CLI_PATH "$guard"
/bin/launchctl setenv CODEX_FABLE_NATIVE_TOKEN "$token"
/bin/launchctl setenv CODEX_FABLE_NATIVE_CONTROL_URL "http://127.0.0.1:42117"
