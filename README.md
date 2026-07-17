# Native Fable for Codex Desktop

[![Package validation](https://github.com/bradenriggins/codex-fable-native/actions/workflows/validate.yml/badge.svg)](https://github.com/bradenriggins/codex-fable-native/actions/workflows/validate.yml)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

Run Claude Fable as a real native child task inside Codex Desktop on Apple silicon—without tmux, Claude print mode, an Anthropic API key, or usage-based API billing.

This proof-of-concept adds two root-only Codex tools:

- `spawn_fable` creates a native child task backed by Fable 5 at max effort.
- `followup_fable` continues the same durable Claude conversation after the first turn.

Codex still owns child provenance, tool mediation, sandboxing, waiting, interruption, and task lifecycle. Ordinary Codex agents continue using the stock `collaboration.spawn_agent` path.

> [!IMPORTANT]
> This release is pinned to ChatGPT/Codex Desktop `0.144.5` on arm64 macOS. It fails closed and falls back to the bundled Codex runtime after an incompatible app update. Do not force the patch onto another version.

## Why this exists

The earlier workaround kept Claude in a visible tmux session. That proved collaboration was possible, but Claude was not actually represented as a Codex child task. This project makes Fable appear in Codex's native task tree with a durable child thread ID and native wait/interruption behavior.

```mermaid
flowchart LR
    A["Codex Desktop root task"] -->|spawn_fable| B["Native Codex child task"]
    B --> C["Loopback Responses bridge"]
    C --> D["Interactive Claude binary"]
    D --> E["Signed-in Claude Max account"]
    B -->|bounded requests| F["Codex-managed tools"]
    A -->|followup_fable| B
```

The bridge deliberately uses Claude's interactive terminal workflow. It rejects API-key, Bedrock, Vertex, Foundry, and OAuth-token overrides, and verifies `claude.ai` + `firstParty` + `max` authentication before every request.

## Proven behavior

The `v0.1.0` reference install was live-tested on July 16, 2026:

- Fable spawned as a native Codex child with provider `fable_subscription`, role `fable`, sandbox `read-only`, and approval policy `never`.
- A follow-up reused the same durable Claude session.
- Native `wait_agent`, `interrupt_agent`, and `list_agents` recognized the child.
- Fable resolved to `claude-fable-5` at max effort; an offered model switch failed closed.
- A normal `gpt-5.6-sol` child still spawned after restart.
- Claude `/usage` showed `$0.0000` total cost with usage credits off on the reference account.
- The pinned upstream formatting, 61 `multi_agent_v2` tests, and 29 tool-spec tests passed before the release build.

No private account IDs, task IDs, transcripts, or built binaries are included in this repository.

## Supported release

| Component | Required value |
| --- | --- |
| ChatGPT/Codex Desktop bundled CLI | `codex-cli 0.144.5` |
| Upstream Codex tag | `rust-v0.144.5` |
| Upstream Codex commit | `87db9bc18ba5bc82c1cb4e4381b44f693ee35623` |
| Rust toolchain | `1.95.0` |
| macOS architecture | Apple silicon (`arm64`) |
| Claude authentication | `claude.ai` / `firstParty` / Max / no API key |

## Requirements

- `/Applications/ChatGPT.app`
- `~/.local/bin/claude`, signed in to a Claude Max account with Fable access
- Git, `rustup`, and network access for the pinned upstream source and Rust dependencies
- Enough disk space and time for a release build of Codex

The Max subscription itself is paid. This project removes the usage-based Claude API billing path; it does not bypass subscription entitlements, limits, or optional usage credits. If zero overage matters, open interactive Claude and run `/usage` before installation. Confirm the cost and credit settings for your own account.

## Install

Clone the repository:

```sh
git clone https://github.com/bradenriggins/codex-fable-native.git
cd codex-fable-native
```

Confirm ChatGPT's bundled version:

```sh
/Applications/ChatGPT.app/Contents/Resources/codex --version
```

It must print `codex-cli 0.144.5`. Then build and install:

```sh
./scripts/build.sh
./scripts/install.sh ./dist/codex-fable-runtime-0.144.5
```

The build script checks the exact upstream tag and commit, applies the patch only after `git apply --check`, runs the targeted Rust gates, and produces a local binary in ignored `dist/`.

The installer:

1. Verifies the bundled and patched Codex versions.
2. Verifies subscription-only Claude authentication.
3. Backs up `~/.codex/config.toml` before a surgical update.
4. Refuses to continue if `[agents.default]` exists.
5. Preserves `hide_spawn_agent_metadata = true`, which protects the reserved stock multi-agent schema.
6. Installs a checksum- and version-gated runtime wrapper plus two user LaunchAgents.

Fully quit ChatGPT with `Cmd-Q`, reopen it, then run:

```sh
./scripts/verify.sh
```

## Live native-child test

Start a fresh Codex task and ask:

```text
Use spawn_fable for this bounded read-only assignment: inspect the current
directory and return its path plus one sentence describing it. Then wait for
the child and report its native task path and thread ID.
```

A successful call returns a native task path and a durable child thread ID. Then test continuity:

```text
Use followup_fable with that Fable thread ID. Ask it to repeat the directory
from its previous turn and say whether this is the same conversation.
```

Use ordinary Codex multi-agent work normally. Do not change `hide_spawn_agent_metadata` to `false`; doing so can make reserved stock agent schemas fail.

## What happens after a ChatGPT update

The integration persists across normal restarts because macOS LaunchAgents restore the local provider and `CODEX_CLI_PATH`. The installed wrapper checks three things on every Codex launch:

1. The custom runtime exists and its SHA-256 matches the installed build.
2. The custom runtime reports the expected Codex version.
3. ChatGPT still bundles the same Codex version.

If any check fails, the wrapper executes ChatGPT's untouched bundled Codex CLI. Fable becomes unavailable, but ordinary Codex and multi-agent tasks remain on the stock runtime. This is the expected safe state after an incompatible app update.

To support a new Desktop release:

1. Identify the exact matching upstream Codex tag and commit.
2. Rebase the patch in `patches/` onto that source.
3. Update the version matrix in `scripts/build.sh`, `scripts/install.sh`, `scripts/verify.sh`, and this README.
4. Run formatting, all `multi_agent_v2` tests, all tool-spec tests, and a release build.
5. Live-test a normal Codex child plus Fable spawn, follow-up, waiting, and interruption.
6. Install only after every gate passes.

Never weaken the runtime guard to ignore a version mismatch.

## Security model

- No tmux and no Claude `-p` / `--print` mode.
- No `--output-format`, `--include-partial-messages`, or `--no-session-persistence`.
- Fable is pinned to `claude-fable-5` and max effort; identity drift fails closed.
- Fable children are read-only with approval policy `never`.
- Claude-side tools are disabled. A small allowlist of Codex tools can be requested and remains Codex-mediated.
- API and cloud credential environment variables are removed before Claude starts.
- The provider authenticates the signed-in Max account on every request and binds only to loopback.
- Local prompts, terminal output, manifests, and durable session mappings are stored under `~/.codex/fable-native-provider/` with private permissions. Treat that directory as sensitive.

See [SECURITY.md](SECURITY.md) for the trust boundary and reporting instructions.

## Rollback

Disable the custom runtime immediately:

```sh
launchctl unsetenv CODEX_CLI_PATH
launchctl bootout "gui/$(id -u)/com.local.codex.fable-native-runtime-env"
```

Fully quit and reopen ChatGPT. It will use the bundled Codex runtime. The provider and role files can remain inert, or stop the provider too:

```sh
launchctl bootout "gui/$(id -u)/com.local.codex.fable-native-provider"
```

## Repository layout

- `patches/` — the version-pinned OpenAI Codex source patch
- `provider/` — the loopback Responses-compatible bridge and interactive PTY runner
- `config/` — the Fable role, model catalog, and safe Codex config snippet
- `launchd/` — persistent per-user service templates
- `scripts/` — pinned build, install, config, runtime guard, and verification scripts
- [SHARE.md](SHARE.md) — ready-to-post X copy and a compact technical summary

## Scope and disclaimer

This is an experimental, unofficial proof-of-concept. It is not an OpenAI or Anthropic product, and neither company endorses it. It does not redistribute the Claude binary, credentials, transcripts, or a patched Codex binary. Recipients compile the patch against the pinned upstream OpenAI source and use their own installed Claude binary and signed-in subscription.

The source is available under Apache License 2.0. The included Codex patch remains derived from and subject to the upstream OpenAI Codex license and notices.
