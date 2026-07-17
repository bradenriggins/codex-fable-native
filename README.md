# Native Fable for Codex Desktop

[![Package validation](https://github.com/bradenriggins/codex-fable-native/actions/workflows/validate.yml/badge.svg)](https://github.com/bradenriggins/codex-fable-native/actions/workflows/validate.yml)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

Run Claude Fable as a native Codex Desktop child task on Apple silicon using only the Claude binary's signed-in Max account—no tmux, Claude print mode, Anthropic API key, or usage-based API transport.

## Project status

| Surface | Current state |
| --- | --- |
| Public repository | Source is public under Apache-2.0. |
| Latest published release | [`v0.2.0`](https://github.com/bradenriggins/codex-fable-native/releases/tag/v0.2.0), including the signed `macos-arm64` compatibility kit. |
| v0.2 baseline implementation | Complete and proven end-to-end in live Codex Desktop on the exact compatibility tuple below. |
| Native transcript parity extension | Complete in the development runtime: source gates, exact pinned build, transactional activation, live parent/child transcript parity, expanded Desktop UI evidence, and stock V2 control are recorded in the mandatory proof. |
| v0.2 source | Public, reproducible, and covered by provider, protocol, installer, sandbox, stock-agent, and patched-Codex regression gates. |
| v0.2 distribution | Complete signed `macos-arm64` compatibility kit, detached checksum, license inventory, and reproducible public source process. |
| Compatibility | Exact-version only: ChatGPT `26.715.21425` build `5488`, bundled Codex `0.145.0-alpha.18`, Claude Code `2.1.212`, arm64 macOS. |

v0.2 is not a speculative design or an unproven source patch. Native spawn, authenticated Fable execution, Codex-owned tool round trips, durable same-thread continuation, inspection, steering acknowledgements, findings, dispositions, artifacts, interruption, closure, workspace isolation, and ordinary Codex child behavior have been exercised in the running Desktop integration. The release packages that proven implementation in a signed, independently verifiable compatibility kit.

## Why this exists

Codex can create native child tasks, but its stock child roles use Codex model providers. Claude Code can run Fable through a signed-in Max account, but a normal Claude subprocess or tmux session lives outside Codex's task graph. That loses the properties that make a Codex sub-agent governable: a native thread ID, parent provenance, sandbox ownership, structured tool mediation, interruption, durable follow-up, and controller-visible state.

This project tests a narrow question: can Fable supply the model turns for one deliberately constrained Codex child while Codex remains the agent runtime?

The answer in this pinned prototype is yes. The patch adds a dedicated `fable` role and dedicated native tools; a loopback provider translates that child's Responses requests to the installed interactive Claude binary. Codex still creates the child, owns its tools and filesystem policy, persists its lifecycle, and exposes it in the native controller. The bridge uses the user's existing first-party Claude Max authentication, but does not turn the Claude subscription into an API credential and does not bypass plan limits.

## What v0.2 adds

Version 0.2 adds the collaboration layer that a real reviewer sub-agent needs:

- a clickable native child whose canonical Codex transcript streams progress, tool calls, tool results, and the final response while it runs;
- explicit Fable-authored progress as native assistant commentary without ending the child turn;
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
> This release is pinned to ChatGPT `26.715.21425` build `5488`, bundled Codex `0.145.0-alpha.18`, Claude Code `2.1.212`, and arm64 macOS. It intentionally refuses version drift. Never force the patch onto a different Desktop or Claude release.

## What “native” means here

Fable has a real Codex child thread ID and canonical task path. Codex owns provenance, task lifecycle, waiting, interruption, follow-up delivery, sandboxing, and all tool execution. Fable appears in the same native agent controller as ordinary Codex children, is clickable in Codex Desktop, and writes progress, tool activity, results, and completion into the same canonical child rollout used by the Desktop transcript. `spawn_fable` never forks parent history: only its explicit, self-contained assignment crosses the local plaintext provider boundary.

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

### End-to-end turn flow

1. The parent calls `spawn_fable` with one self-contained assignment. Parent conversation history is never forked into the child.
2. Codex creates a normal child thread, marks it with the reserved `fable` role, canonicalizes its selected working directory, and rebuilds its permissions from the restrictive Fable policy.
3. The Fable child sends a Responses request to the authenticated loopback provider. Turn metadata must attest exactly the same canonical workspace that Codex selected.
4. The provider verifies the request, Claude installation, first-party Max authentication, model identity, request capacity, and durable replay identity. It submits the prompt to the interactive Claude binary through a private PTY file.
5. Fable returns a bounded native response envelope. A progress envelope becomes native assistant commentary with `end_turn = false`; a tool envelope becomes a native Codex function call; a final envelope becomes the final assistant response. Codex, not Claude Code, executes every allowed tool call and supplies the result on the next turn of the same Claude session.
6. Desktop and `inspect_fable` read the ordered canonical child rollout while the child is still running. Checkpoints, source pins, findings, dispositions, artifacts, steering acknowledgements, lifecycle state, and typed failures remain available as supplemental structured state.

### What is patched—and what is not

The OpenAI Codex patch adds a reserved child role, dedicated controller/child tool schemas and handlers, Fable-specific thread construction and resume hardening, workspace attestation metadata, environment scrubbing, and the macOS read-only sandbox policy. The local provider implements the subscription transport and durable collaboration protocol.

The project does **not** patch `/Applications/ChatGPT.app`, replace the Desktop renderer, persist a custom model provider in the user's base config, alter ordinary Codex children, expose Claude credentials, or give Claude Code authority to execute tools. Stock Codex remains the fallback runtime.

### How this differs from adjacent approaches

| Approach | Native Codex child | Model/auth path | Codex owns tool loop | Durable collaboration ledger |
| --- | --- | --- | --- | --- |
| Stock Codex sub-agent | Yes | OpenAI/Codex | Yes | Stock lifecycle only |
| Fable collaborator skill | No; external sidecar | Interactive Claude/Max | No; separate Claude workflow | Skill-owned session state |
| Anthropic API adapter | Potentially | Anthropic API key and metered API | Yes | Depends on adapter |
| This project | Yes | Interactive Claude/Max through authenticated loopback | Yes | Yes |

This is therefore more invasive than a plugin or MCP server: it is an exact-version Codex runtime experiment. That tradeoff is intentional and is why every persistent installation is pinned, signed, reversible, and fail-closed.

## Review guide for Codex maintainers

Start with these areas rather than reading the patch linearly:

| Review question | Source of truth |
| --- | --- |
| Exact upstream and compatibility tuple | [`release.env`](release.env) |
| Complete OpenAI source delta | [`patches/codex-0.145.0-alpha.18-native-fable.patch`](patches/codex-0.145.0-alpha.18-native-fable.patch) |
| Tool schemas and role separation | `multi_agents_fable_spec.rs`, `multi_agents_v2/spawn.rs`, and `multi_agents_v2/fable_collaboration.rs` inside the patch |
| Child construction, resume, and stock-agent isolation | `thread_manager.rs` and the v1/v2 message handlers inside the patch |
| Workspace attestation | `turn_metadata.rs` in the patch and [`provider/prompt-protocol.mjs`](provider/prompt-protocol.mjs) |
| macOS sandbox and environment boundary | `sandboxing/src/seatbelt.rs` in the patch, [`SECURITY.md`](SECURITY.md), and [`provider/auth-policy.mjs`](provider/auth-policy.mjs) |
| Responses/Claude transport | [`provider/fable-responses-provider.mjs`](provider/fable-responses-provider.mjs), [`provider/interactive-pty.exp`](provider/interactive-pty.exp), and [`provider/transcript-reader.mjs`](provider/transcript-reader.mjs) |
| Durable collaboration semantics | [`docs/NATIVE-COLLABORATION-PROTOCOL.md`](docs/NATIVE-COLLABORATION-PROTOCOL.md) and [`provider/collaboration-state.mjs`](provider/collaboration-state.mjs) |
| Native transcript parity proof | [`docs/NATIVE-V2-TRANSCRIPT-PARITY-PROOF.md`](docs/NATIVE-V2-TRANSCRIPT-PARITY-PROOF.md) |
| Update, signature, and rollback model | [`docs/UPDATE-RECOVERY.md`](docs/UPDATE-RECOVERY.md), [`docs/RELEASE-PROCESS.md`](docs/RELEASE-PROCESS.md), and `scripts/update.sh` |
| Regression surface | [`.github/workflows/validate.yml`](.github/workflows/validate.yml) and [`tests/`](tests/) |

The most important invariants to challenge are:

- only `spawn_fable` can create the reserved Fable role;
- generic v1/v2 messaging cannot resume a persisted Fable child with parent permissions;
- the child sees one canonical workspace, no parent history, no secondary workspace, and no inherited external tool surface;
- provider requests require both the private loopback token and exact workspace attestation;
- Claude-side tools are disabled and all allowed tool execution returns to Codex;
- control values never reach project subprocesses or ordinary children;
- the clickable child transcript and parent inspection use the same canonical rollout, including pre-completion commentary and tool activity;
- stock config bytes and stock-agent behavior survive install, fallback, restart, and rollback; and
- version, signature, hash, or live-asset drift disables Fable instead of guessing compatibility.

Codex Desktop exposes Fable as a clickable native child and renders its canonical commentary, tool calls, tool results, and final response with the stock transcript components. Collaboration calls currently use native generic tool rows. Their durable structured data is real and machine-readable; bespoke checkpoint/finding/artifact cards would additionally require a Desktop renderer change that this open-source runtime patch cannot supply.

## Native tool surface

Controller tools:

| Tool | Purpose |
| --- | --- |
| `spawn_fable` | Create one native Fable child and initialize durable protocol state. |
| `followup_fable` | Continue the same Codex child and Claude conversation. |
| `inspect_fable` | Read paginated canonical child activity plus native lifecycle and rich provider, checkpoint, steering, source, finding, disposition, and artifact state. |
| `steer_fable` | Submit a bounded instruction to an active Fable turn and expose delivery/read acknowledgements. |
| `disposition_fable_finding` | Accept, reject, or request more proof for an exact finding revision. |
| `interrupt_fable` | Interrupt an active Fable turn while retaining the durable child for a later follow-up. |
| `close_fable` | Close the durable Fable child and remove it from the native controller. |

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
| ChatGPT | `26.715.21425` build `5488` |
| ChatGPT bundled Codex | `codex-cli 0.145.0-alpha.18` |
| Upstream Codex tag | `rust-v0.145.0-alpha.18` |
| Upstream Codex commit | `f84f9a6406cc55b210395f71b4c6aed236fc7ebb` |
| Rust toolchain | `1.95.0` |
| Claude binary | `2.1.212 (Claude Code)` |
| macOS | Apple silicon (`arm64`) |
| Claude auth | `claude.ai` / `firstParty` / Max / no API key |

`release.env` is the machine-readable authority used by build, install, verification, and CI.

## Requirements

- `/Applications/ChatGPT.app`
- `~/.local/bin/claude`, signed in to a Max account with Fable access
- a published `macos-arm64` compatibility kit for the exact versions above

The Max plan itself is paid. This project removes the Anthropic API-key and metered API route; it does not bypass Claude plan entitlements, rate limits, or a user's optional extra-usage settings. The installer fails unless `claude auth status` reports the normal signed-in first-party Max account with no API key.

## Download and install v0.2.0

This is the complete supported install path. It downloads the release archive and its detached checksum, verifies the archive before extraction, verifies the pinned production trust key, and then enters the signed transactional updater:

```sh
curl -fLO https://github.com/bradenriggins/codex-fable-native/releases/download/v0.2.0/codex-fable-native-0.2.0-macos-arm64.tar.gz
curl -fLO https://github.com/bradenriggins/codex-fable-native/releases/download/v0.2.0/codex-fable-native-0.2.0-macos-arm64.tar.gz.sha256
shasum -a 256 -c codex-fable-native-0.2.0-macos-arm64.tar.gz.sha256
tar -xzf codex-fable-native-0.2.0-macos-arm64.tar.gz
cd codex-fable-native-0.2.0-macos-arm64
test "$(shasum -a 256 trust/compatibility-release.pub.pem | awk '{print $1}')" = \
  e93fa7e96b205bad8832b6adf444c2567ca1f73caee882b159b1634ed2001c70
./scripts/update.sh
./scripts/doctor.sh
```

Fully quit ChatGPT with `Cmd-Q`, reopen it, and run `./scripts/verify.sh` from the extracted kit. If any version, signature, hash, vendor identity, authentication, or health check differs from the signed release, installation fails closed and the prior live state is restored.

## Supported persistent install

Use the signed compatibility kit attached to a project release. A repository clone, GitHub-generated source archive, manifest without its detached signature, or locally built runtime is not a supported persistent installation package. If the release has no asset containing all of `release/compatibility-manifest.json`, `release/compatibility-manifest.sig`, `trust/compatibility-release.pub.pem`, and the complete signed manifest asset inventory, then a supported persistent install is not available for that release yet.

After extracting the complete kit, verify that its production trust key has the documented exact-file checksum, then run the signed update path from the kit root:

```sh
cd codex-fable-native-0.2.0-macos-arm64
test "$(shasum -a 256 trust/compatibility-release.pub.pem | awk '{print $1}')" = \
  e93fa7e96b205bad8832b6adf444c2567ca1f73caee882b159b1634ed2001c70
/Applications/ChatGPT.app/Contents/Resources/codex --version
~/.local/bin/claude --version
./scripts/update.sh release/compatibility-manifest.json release/compatibility-manifest.sig
./scripts/doctor.sh
```

The two version commands must match the table above. `update.sh` verifies the Ed25519 signature over the raw manifest bytes before using manifest-controlled paths, verifies the exact app/Codex/Claude tuple and signed asset hashes, installs an immutable release, and installs the persistent supervisor. Fully quit ChatGPT with `Cmd-Q`, reopen it, then run `./scripts/verify.sh` from the same kit.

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

On an installer failure, it restores the prior config, runtime files, launchd jobs, and launchctl environment. The signed update path additionally owns the immutable release pointer and supervisor transaction described in [update and recovery](docs/UPDATE-RECOVERY.md).

### Non-supervised development install

Contributors can build the exact pinned source locally to test a checkout. This path requires Git, rustup, network access for the pinned OpenAI source and Rust dependencies, and enough disk space for a release build:

```sh
git clone https://github.com/bradenriggins/codex-fable-native.git
cd codex-fable-native
./scripts/build.sh
./scripts/install.sh ./dist/codex-fable-runtime-0.145.0-alpha.18
```

Direct `install.sh` does not install the stable supervisor, create an immutable signed release, or make the local build a supported persistent installation. It is only the development path. Fully quit ChatGPT with `Cmd-Q`, reopen it, then run:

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

Open the child from the native task tree while it is active. Its transcript must show progress commentary and any tool call/result before the final response. A concurrent `inspect_fable` call must return those same ordered events under `native_activity.source = "canonical_child_rollout"` before the child reaches a terminal state.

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

`inspect_fable` preserves stock `AgentStatus`, exposes bounded oldest-first canonical activity with cursor pagination, and adds protocol state such as:

- `authenticating`, `launching`, `reasoning`, `waiting_on_tool`, and `completed`;
- `stalled`, derived from a running phase with no meaningful activity for the documented threshold;
- `blocked` and `tool_failed`, reported by the reviewer workflow;
- `interrupted`, `rate_limited`, `context_exhausted`, and `auth_failed`;
- `model_drift`, `compatibility_mismatch`, `continuity_lost`, and `protocol_violation`; and
- `provider_timeout` and `provider_failed`.

“Delivered” means the native receiver enqueued the steering message. “Read” means its ID was included in the delegated Fable prompt and a Fable response completed; it does not claim human-style comprehension or mid-token interruption.

## ChatGPT updates and persistence

LaunchAgents restore the provider and runtime environment after login/restart. A separate stable supervisor survives compatibility fallback. The runtime guard validates on every Codex launch:

1. custom runtime path, SHA-256, and version;
2. bundled runtime path, SHA-256, and version; and
3. the runtime and asset manifests plus every installed Fable role, catalog, provider, PTY, and activation asset against its recorded hash.

Only after those checks pass does the guard append complete `model_providers.fable_subscription` and `agents.fable` inline tables to the patched process. The complete tables replace rather than merge any inherited fields, the Fable catalog pins direct tool mode, and the patched spawn path independently attests the effective provider/role contract.

If ChatGPT updates, any bundled checksum/version mismatch globally removes the Fable control variables, terminates the provider and runtime-environment LaunchAgents, and immediately executes ChatGPT's untouched bundled Codex binary with the untouched base config and no Fable CLI overrides. It does not unload the stable supervisor. Fable tools become unavailable, while ordinary Codex and stock multi-agent tasks retain the user's own feature/model/version configuration.

The supported initial persistent install and all reviewed updates use a raw-byte Ed25519-signed compatibility manifest, an immutable versioned release directory, an atomic `current` pointer, a monotonic release serial, an exclusive update lock, OpenAI/Anthropic code-signature checks, and post-activation pointer rollback. The supervisor can reactivate only an already installed release whose complete tuple and signed assets match. It never fetches or builds unknown source and never semantically rebases a patch. See [update and recovery](docs/UPDATE-RECOVERY.md) and the [release process](docs/RELEASE-PROCESS.md).

```sh
./scripts/doctor.sh
./scripts/update.sh release/compatibility-manifest.json release/compatibility-manifest.sig
```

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

### Reproduce the source checks

The fast, credential-free provider and release checks run directly from the checkout:

```sh
node --test tests/*.test.mjs
```

The exact Codex patch proof requires the pinned upstream source and Rust toolchain. The public workflow performs the full sequence, but it can also be reproduced locally on the supported machine:

```sh
./scripts/build.sh
```

`build.sh` verifies the installed ChatGPT tuple, clones the exact upstream tag and commit, applies the public patch to a clean tree, runs the focused Rust and stock-agent regressions, builds the release CLI, and checks the runtime attestation string. It creates a development artifact only; it does not sign or publish a compatibility kit.

### Proof and publication boundary

The v0.2 implementation has passed both source verification and the live native lifecycle exercise. These remain separate evidence layers so reviewers can reproduce and audit each claim:

1. source tests green;
2. patch builds against the exact upstream commit;
3. development runtime activated;
4. native Fable lifecycle proven in Desktop;
5. signed compatibility kit assembled and independently verified; and
6. that exact kit published as a GitHub release asset.

The published v0.2.0 release has completed all six states. The binary distribution is the same runtime hash recorded in the signed manifest and proof packet.

The transcript-layer implementation, automated gates, exact built-artifact child/parent event sequence, and expanded Desktop UI evidence are recorded in [the native V2 transcript parity proof](docs/NATIVE-V2-TRANSCRIPT-PARITY-PROOF.md). The signing, attribution, archive-integrity, and clean-extraction gates are recorded in the [release process](docs/RELEASE-PROCESS.md) and the v0.2.0 release notes.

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

This is an experimental, unofficial project. It is not an OpenAI or Anthropic product, and neither company endorses it. It does not redistribute ChatGPT, Claude, credentials, or private transcripts. A published binary compatibility kit may contain the project-built, patched Codex runtime for the exact reviewed OpenAI source commit; it must also carry the applicable license, NOTICE, modification, and third-party attribution material documented in the [release process](docs/RELEASE-PROCESS.md). Source-only users can instead compile the public patch locally. Every user supplies their own installed ChatGPT and Claude binaries and account.

Repository source is Apache-2.0. The Codex patch remains derived from and subject to the upstream OpenAI license and notices.

## Known limitations and non-goals

- This is an unofficial arm64 macOS prototype for one exact ChatGPT, Codex, and Claude tuple—not a portable plugin, stable ABI, or claim of forward compatibility.
- Fable is intentionally a read-only reviewer child. Artifact tools propose comments and patches; they do not apply changes to the checkout.
- The provider depends on the observable interactive Claude Code contract, including transcript and PTY behavior. Those surfaces can change and are guarded by exact-version checks and typed protocol failures.
- Claude plan access, rate limits, model availability, and optional extra-usage settings remain Anthropic-controlled.
- The Desktop UI shows the full native child transcript, but collaboration calls use generic native tool rows. Custom visual cards for checkpoints, findings, and artifacts are outside this repository's runtime-only scope.
- The bridge proves the model identity reported by the durable Claude transcript and enforces the pinned local binary identity; it is not remote cryptographic attestation from Anthropic.
- No automatic semantic rebase is attempted after an OpenAI or Anthropic update. A maintainer must review a new tuple, regenerate the patch and tests, build a new runtime, and publish a higher-serial signed compatibility release.
