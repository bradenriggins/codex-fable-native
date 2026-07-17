#!/bin/sh

set -eu

kit_dir=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
. "$kit_dir/release.env"
version="$CODEX_VERSION"
tag="$CODEX_TAG"
commit="$CODEX_COMMIT"
toolchain="$RUST_TOOLCHAIN"
app=${CHATGPT_APP:-/Applications/ChatGPT.app}
bundled="$app/Contents/Resources/codex"
build_root=${BUILD_ROOT:-"$HOME/.cache/codex-fable-native/$version"}
source_dir="$build_root/source"
target_dir="$build_root/target"
artifact="$kit_dir/dist/codex-fable-runtime-$version"

if [ "$(uname -s)" != "Darwin" ] || [ "$(uname -m)" != "arm64" ]; then
    printf '%s\n' "This release lane supports arm64 macOS only." >&2
    exit 1
fi
if [ ! -x "$bundled" ] || [ "$("$bundled" --version)" != "codex-cli $version" ]; then
    printf '%s\n' "ChatGPT must currently bundle codex-cli $version." >&2
    exit 1
fi
command -v git >/dev/null
command -v rustup >/dev/null

if [ -e "$source_dir" ]; then
    printf '%s\n' "Build source already exists: $source_dir" >&2
    printf '%s\n' "Move it aside or set BUILD_ROOT to a fresh directory." >&2
    exit 1
fi

/bin/mkdir -p "$build_root" "$kit_dir/dist"
git clone --depth 1 --branch "$tag" https://github.com/openai/codex.git "$source_dir"
actual_commit=$(git -C "$source_dir" rev-parse HEAD)
if [ "$actual_commit" != "$commit" ]; then
    printf '%s\n' "Tag drift: expected $commit, got $actual_commit" >&2
    exit 1
fi
git -C "$source_dir" apply --check "$kit_dir/$PATCH_FILE"
git -C "$source_dir" apply "$kit_dir/$PATCH_FILE"
git -C "$source_dir" diff --check

rustup toolchain install "$toolchain" --profile minimal --component rustfmt
cd "$source_dir/codex-rs"
rustup run "$toolchain" cargo fmt --all -- --check
CARGO_TARGET_DIR="$target_dir" rustup run "$toolchain" cargo test --locked -p codex-sandboxing explicit_temp_root_denies_remove_platform_scratch_grants
RUST_MIN_STACK=33554432 CARGO_TARGET_DIR="$target_dir" rustup run "$toolchain" cargo test --locked -p codex-core multi_agent_v2
RUST_MIN_STACK=33554432 CARGO_TARGET_DIR="$target_dir" rustup run "$toolchain" cargo test --locked -p codex-core --lib native_fable
RUST_MIN_STACK=33554432 CARGO_TARGET_DIR="$target_dir" rustup run "$toolchain" cargo test --locked -p codex-core tools::spec_plan::tests
RUST_MIN_STACK=33554432 CARGO_TARGET_DIR="$target_dir" rustup run "$toolchain" cargo test --locked -p codex-core fable_collaboration
RUST_MIN_STACK=33554432 CARGO_TARGET_DIR="$target_dir" rustup run "$toolchain" cargo test --locked -p codex-core --lib fable_native_control_values_never_reach_tool_processes
RUST_MIN_STACK=33554432 CARGO_TARGET_DIR="$target_dir" rustup run "$toolchain" cargo test --locked -p codex-core --test all native_fable_uses_separate_provider_without_history_and_keeps_generic_spawn_working
CARGO_TARGET_DIR="$target_dir" rustup run "$toolchain" cargo build --locked --release -p codex-cli --bin codex
/usr/bin/install -m 0755 "$target_dir/release/codex" "$artifact"

"$artifact" --version
test "$("$artifact" debug fable-native-attestation)" = \
    "codex-fable-native protocol=$FABLE_PROTOCOL_VERSION codex=$version upstream=$commit"
/usr/bin/shasum -a 256 "$artifact"
printf '%s\n' "Built $artifact"
