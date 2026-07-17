# Native Fable for Codex Desktop

[![Package validation](https://github.com/bradenriggins/codex-fable-native/actions/workflows/validate.yml/badge.svg)](https://github.com/bradenriggins/codex-fable-native/actions/workflows/validate.yml)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

Run Claude Fable as a native Codex Desktop child task on Apple silicon using only the Claude binary's signed-in Max account—no tmux, Claude print mode, Anthropic API key, or usage-based API transport.

Version 0.2 adds the collaboration layer that a real reviewer sub-agent needs:

- streamed phase checkpoints without ending the child turn;
- rich status with last activity, phase, file, tool, elapsed time, token usage, and typed failures;
- mid-turn steering with separate queued, receiver-delivered, and prompt-read acknowledgements;
- source SHA-256 pins and explicit drift checks through Codex's selected environment and sandbox;
- a shared P0-P3 findings ledger with controller dispositions;
- durable inline-comment and unified-patch proposals that never edit the checkout;
- primary-workspace-only execution with inherited MCP, app, plugin, extension, dynamic, and hosted tools removed;
- same-thread review, challenge, revision, and delta-verification loops; and
- a version/checksum guard that falls back to stock Codex after an incompatible ChatGPT update.

> [!IMPORTANT]
> This release is pinned to ChatGPT/Codex Desktop `0.144.5`, Claude Code `2.1.212`, and arm64 macOS. It intentionally refuses version drift. Never force the patch onto a different Desktop or Claude release.

## What “native” means here

Fable has a real Codex child thread ID and canonical task path. Codex owns provenance, task lifecycle, waiting, interruption, follow-up delivery, sandboxing, and all tool execution. Fable appears in the same native agent controller as ordinary Codex children. `spawn_fable` never forks parent history: only its explicit, self-contained assignment crosses the local plaintext provider boundary.

The local provider only translates that child's model calls to the installed interactive Claude binary. It does not create a detached tmux worker or a second task system.

Fable's provider and role are runtime-only overlays. The installer does not persist either table in `~/.codex/config.toml` and does not enable, disable, or rewrite any stock Codex feature, model, version, role, or multi-agent setting. The attested wrapper appends two complete, highest-precedence `-c` tables only when it executes the patched runtime; stock fallback executes the bundled binary with the user's untouched base config and no Fable overrides.

```mermaid
flowchart LR
    R["Codex root task"] -->|"spawn_fable"| C["Native Codex child thread"]
    R -->|"inspect / steer / disposition"| C
    C -->|"checkpoint / sources / findings / artifacts"| R
    C --> P["Authenticated loopback Responses bridge"]
    P --> B["Interactive Claude binary"]
    B --> M["Signed-in Claude Max account"]
    C --> T["Codex-managed project-scoped read-only tools"]
```

Codex Desktop currently renders the collaboration calls as native generic tool rows. The durable structured data is real and machine-readable; bespoke checkpoint/finding/artifact cards would additionally require a Desktop renderer change that this open-source runtime patch cannot supply.

## Native tool surface

Controller tools:

| Tool | Purpose |
| --- | --- |
| `spawn_fable` | Create one native Fable child and initialize durable protocol state. |
| `followup_fable` | Continue the same Codex child and Claude conversation. |
| `inspect_fable` | Read native lifecycle plus rich provider, checkpoint, steering, source, finding, disposition, and artifact state. |
| `steer_fable` | Submit a bounded instruction to an active Fable turn and expose delivery/read acknowledgements. |
| `disposition_fable_finding` | Accept, reject, or request more proof for an exact finding revision. |

Fable-child tools:

| Tool | Purpose |
| --- | --- |
| `fable_checkpoint` | Publish phase progress and notify the parent without completing the turn. |
| `fable_track_sources` | Pin, check, or refresh source hashes through the selected Codex filesystem/sandbox. |
| `fable_report_finding` | Append a structured P0-P3 finding with evidence and confidence. |
| `fable_propose_artifact` | Store a hashed inline comment or patch proposal without applying it. |

Ordinary `spawn_agent`, `send_message`, `followup_task`, `wait_agent`, `interrupt_agent`, and `list_agents` remain stock. Dedicated Fable tools are additive under stock Disabled, v1, and v2 configurations. Generic v1 and v2 messaging is prevented from reloading Fable with the parent agent's permissions, including after an app restart.

See [the protocol contract](docs/NATIVE-COLLABORATION-PROTOCOL.md) for acknowledgement and failure-state semantics.

## Supported release

| Component | Required value |
| --- | --- |
| Package | `0.2.0` |
| ChatGPT bundled Codex | `codex-cli 0.144.5` |
| Upstream Codex tag | `rust-v0.144.5` |
| Upstream Codex commit | `87db9bc18ba5bc82c1cb4e4381b44f693ee35623` |
| Rust toolchain | `1.95.0` |
| Claude binary | `2.1.212 (Claude Code)` |
| macOS | Apple silicon (`arm64`) |
| Claude auth | `claude.ai` / `firstParty` / Max / no API key |

`release.env` is the machine-readable authority used by build, install, verification, and CI.

## Requirements

- `/Applications/ChatGPT.app`
- `~/.local/bin/claude`, signed in to a Max account with Fable access
- Git and rustup
- network access for the pinned OpenAI source and Rust dependencies
- enough disk space and time for a local Codex release build

The Max plan itself is paid. This project removes the Anthropic API-key and metered API route; it does not bypass Claude plan entitlements, rate limits, or a user's optional extra-usage settings. The installer fails unless `claude auth status` reports the normal signed-in first-party Max account with no API key.

## Install

```sh
git clone https://github.com/bradenriggins/codex-fable-native.git
cd codex-fable-native
/Applications/ChatGPT.app/Contents/Resources/codex --version
~/.local/bin/claude --version
./scripts/build.sh
./scripts/install.sh ./dist/codex-fable-runtime-0.144.5
```

The two version commands must match the table above. The build clones the exact OpenAI commit, applies the public patch, runs the Rust gates, and creates a local binary under ignored `dist/`.

The installer is transactional. Before changing live state it:

1. validates both binaries and subscription-only Claude auth;
2. stages and parses the complete user-owned Codex config without changing stock values;
3. surgically removes only the exact v0.1 Fable provider/role sections (plus the documented in-flight v0.2 header variant), while rejecting partial, nested, duplicate, or user-defined collisions;
4. byte-preserves settings such as `model = "gpt-5.6-sol"`, version pins, `[agents.default]`, and enabled or disabled v1/v2 multi-agent flags;
5. preserves a managed `config.toml` symlink and edits its resolved target only when the exact legacy migration is required;
6. renders plists, runtime-only whole-table overlays, and the runtime manifest with XML-safe substitutions;
7. backs up every file it may replace; and
8. requires an authenticated, install-specific provider health identity before activating the patched runtime.

Native Fable does not depend on changing the user's stock multi-agent feature gate: its dedicated tools remain available whether stock collaboration is Disabled, v1, or v2. The installer leaves that choice untouched. See [`config/codex-config-snippet.toml`](config/codex-config-snippet.toml) for the zero-persistent-config contract.

On failure, it restores the prior config, runtime files, launchd jobs, and launchctl environment.

Fully quit ChatGPT with `Cmd-Q`, reopen it, then run:

```sh
./scripts/verify.sh
```

## Live proof

In a fresh Codex task:

```text
Call spawn_fable with task_name "native_protocol_proof". Ask Fable to inspect
README.md and docs/LIVE-PROOF-FIXTURE.md, checkpoint each phase, pin both files, report one evidence-backed
finding if present, and propose one inline review comment or patch. Keep it
read-only.
Then inspect_fable and wait for the child.
```

While it is active:

```text
Use steer_fable to ask it to verify release.env before synthesis. Inspect until
the steering item has delivered_at and read_at. Disposition any finding, then
use followup_fable to verify the exact disposition revision. Make a reversible
local edit to docs/LIVE-PROOF-FIXTURE.md, prove a positive drift result, restore it, and
have Fable refresh and re-check the pin. Interrupt one active Fable turn and
verify the typed interrupted state. Restart the provider, continue the same
durable Fable thread, and verify whether continuity is reused or reconstructed.
```

Finally prove stock behavior in the same task:

```text
Spawn a normal Codex child, send it a follow-up, wait for it, and report its
native status. Do not use the Fable tools for that child.
```

## Status and failure semantics

`inspect_fable` preserves stock `AgentStatus` and adds protocol state such as:

- `authenticating`, `launching`, `reasoning`, `waiting_on_tool`, and `completed`;
- `stalled`, derived from a running phase with no meaningful activity for the documented threshold;
- `blocked` and `tool_failed`, reported by the reviewer workflow;
- `interrupted`, `rate_limited`, `context_exhausted`, and `auth_failed`;
- `model_drift`, `compatibility_mismatch`, `continuity_lost`, and `provider_failed`.

“Delivered” means the native receiver enqueued the steering message. “Read” means its ID was included in the delegated Fable prompt and a Fable response completed; it does not claim human-style comprehension or mid-token interruption.

## ChatGPT updates and persistence

LaunchAgents restore the provider and runtime environment after login/restart. The runtime guard validates on every Codex launch:

1. custom runtime path, SHA-256, and version;
2. bundled runtime path, SHA-256, and version; and
3. the runtime and asset manifests plus every installed Fable role, catalog, provider, PTY, and activation asset against its recorded hash.

Only after those checks pass does the guard append complete `model_providers.fable_subscription` and `agents.fable` inline tables to the patched process. The complete tables replace rather than merge any inherited fields, the Fable catalog pins direct tool mode, and the patched spawn path independently attests the effective provider/role contract.

If ChatGPT updates, any bundled checksum/version mismatch globally removes the Fable control variables, terminates both Fable LaunchAgents, and immediately executes ChatGPT's untouched bundled Codex binary with the untouched base config and no Fable CLI overrides. Fable tools become unavailable, while ordinary Codex and stock multi-agent tasks retain the user's own feature/model/version configuration. Re-enable Fable only after this repository publishes a patch for the new exact version.

## Security and local data

- The provider binds to `127.0.0.1` and requires a private random token on every health, model, control, and response request.
- Host and Origin are validated before request bodies are read.
- Request size, prompt size, concurrency, terminal buffer, terminal log, run count, and retention age are bounded.
- Claude receives an allowlisted environment. API keys, alternate endpoints, proxy variables, custom headers, and custom CAs are not inherited.
- Prompt text is sent through a private PTY file, never process arguments; the file is unlinked immediately after the PTY transport reads it.
- Fable is always approval policy `never`, has no network, and receives only the primary selected workspace. It can read only minimal system paths plus that exact project folder. A workspace that contains the user's home directory is rejected; global temp roots and known account, browser, cloud, keychain, and provider stores are explicitly denied.
- Inherited MCP servers, apps, plugins, skills, extensions, dynamic tools, hosted search, image generation, hooks, memories, proxy settings, and secondary workspaces are removed before Fable's session is constructed. The final router rejects every namespaced or non-allowlisted call even if one is fabricated. Claude-side tools are also disabled.
- The patched Codex runtime removes every `CODEX_FABLE_NATIVE_*` control value from all tool subprocess environments, including ordinary stock children.
- Model identity and token usage are read from the durable Claude transcript.

Provider evidence and collaboration state live under `~/.codex/fable-native-provider/`; Claude transcripts remain under `~/.claude/projects/`. Treat both as sensitive. See [SECURITY.md](SECURITY.md).

## Verification performed by CI

The public workflow:

- pins the checkout action by commit;
- runs Node syntax, shell syntax, plist, PTY, provider, auth, config, hostile-path, runtime-guard, and process tests;
- clones and verifies the exact OpenAI commit;
- applies the patch to a clean tree and runs `git diff --check`;
- runs locked Rust formatting, compilation, stock multi-agent, malicious external-surface, native-Fable isolation, tool-spec, and protocol tests; and
- builds the patched Codex CLI in release mode.

No account credentials, transcripts, task IDs, or built binaries are committed.

## Disable or roll back

```sh
launchctl unsetenv CODEX_CLI_PATH
launchctl unsetenv CODEX_FABLE_NATIVE_TOKEN
launchctl unsetenv CODEX_FABLE_NATIVE_CONTROL_URL
launchctl bootout "gui/$(id -u)/com.local.codex.fable-native-runtime-env"
launchctl bootout "gui/$(id -u)/com.local.codex.fable-native-provider"
```

Fully quit and reopen ChatGPT. It will use the bundled runtime. Local evidence is deliberately not deleted automatically.

No Fable provider or role table needs removal from `config.toml`: v0.2 never persists one there. If upgrading from v0.1, run the v0.2 installer once before disabling so its transactional exact-legacy migration can remove those two old sections without changing stock settings.

## Repository layout

- `patches/` — exact OpenAI Codex source patch
- `provider/` — authenticated Responses bridge, protocol state, and interactive PTY runner
- `config/` — role, model catalog, and safe config example
- `launchd/` — per-user persistence templates
- `scripts/` — pinned build, transactional install, guard, health/config/process checks, and verification
- `tests/` — hermetic provider and installer-component regressions
- [SHARE.md](SHARE.md) — concise public launch copy

## Scope and license

This is an experimental, unofficial project. It is not an OpenAI or Anthropic product, and neither company endorses it. It does not redistribute either vendor's binary, credentials, or private transcripts. Recipients compile the patch against pinned public OpenAI source and use their own installed Claude binary and account.

Repository source is Apache-2.0. The Codex patch remains derived from and subject to the upstream OpenAI license and notices.
