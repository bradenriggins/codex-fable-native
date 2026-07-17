# Native collaboration protocol v2

## Contract

Fable is a Codex-native child thread backed by the local signed-in Claude Max binary. Codex owns provenance, sandboxing, tool execution, interruption, waiting, follow-ups, and the task tree. The provider owns authenticated Claude transport, transcript telemetry, and durable collaboration records.

## Invariants

1. Stock multi-agent tools and schemas remain additive and compatible. Dedicated Fable tools remain available without changing whether stock collaboration is Disabled, v1, or v2.
2. Fable always reloads from the `fable` role with an exact-primary-project read profile, restricted network, and `approval_policy = "never"`; parent runtime policy never widens it, secondary environments are not inherited, and a workspace containing the user home is rejected.
3. Only dedicated Fable assignment/control messages are plaintext to the local provider. `spawn_fable` cannot fork parent history, and ordinary agent messages preserve stock encryption behavior.
4. Claude print mode, API keys, alternate endpoints/providers, proxy overrides, custom transport headers/CAs, and Claude-side tools are disallowed.
5. Desktop, Codex, Claude, model, auth, checksum, or protocol drift fails closed without disabling stock Codex.
6. The user-owned base config never persists a Fable provider or role table. The guard supplies both as complete runtime-only tables to the attested patched binary, while bundled fallback receives neither and retains every stock feature/model/version value.

## Ownership

The provider is the sole writer of protocol state. Rust handlers read or mutate it only through the authenticated loopback control API. This avoids Rust/Node lost-update races.

Each thread is stored at:

```text
$CODEX_HOME/fable-native-provider/control/<thread-id>/thread.json
```

The file is atomically replaced under a mode `0700` directory with mode `0600`. Per-thread provider operations are serialized. Histories and ledgers are bounded; corruption is surfaced rather than silently reset.

Every control mutation carries a stable `operation_id` matching `[A-Za-z0-9._-]{1,128}`. Replaying the same ID with the same operation and payload returns the original result; reusing it for different data returns typed `409 operation_conflict`. Only `register` creates a durable thread. Other mutations and inspection return typed `404` for unknown identities, while validation and capacity failures retain distinct `400`/`422`/`507` codes.

## Tools and authorization

Root session only:

- `spawn_fable`
- `followup_fable`
- `inspect_fable`
- `steer_fable`
- `disposition_fable_finding`
- `interrupt_fable`
- `close_fable`

Role `fable` child only:

- `fable_checkpoint`
- `fable_track_sources`
- `fable_report_finding`
- `fable_propose_artifact`

Tool hiding is not the only boundary: handlers revalidate the target/receiver role. Generic v1 and v2 message/follow-up/resume paths reject Fable receivers so an evicted or persisted child cannot be reloaded with parent permissions. The central thread-construction path reapplies full Fable hardening and attestation on every canonical spawn or resume.

Fable receives an empty extension registry, isolated plugin/MCP managers, no inherited extension state, no dynamic tools, and only the primary selected workspace environment. Skill, plugin, MCP, connector, and tool-suggestion discovery exits before loading. Its visible and registered tool plan contains only sandboxed shell execution plus the four reporting tools. A router-bound Fable identity independently rejects every namespace and every non-allowlisted call, including fabricated, hidden, deferred, extension, MCP, dynamic, and code-mode calls. Ordinary children retain the stock service and tool paths.

## Canonical transcript and live progress

The Fable child uses the stock Codex rollout as the authoritative activity stream. That rollout drives the clickable Desktop transcript and is also the source read by `inspect_fable`; the provider ledger is supplemental protocol state, not a substitute transcript.

The provider opens a Responses SSE stream when the single-flight producer starts, before the interactive Claude turn completes. It emits an observable bridge lifecycle summary, `Starting the native Fable session.`, so startup is visible without fabricating or exposing private model reasoning. Fable then returns exactly one bounded native envelope per model boundary:

- `progress` becomes an assistant message with `phase = "commentary"` and `end_turn = false`;
- `tool` becomes a native function call, Codex executes it, and its native result is sent through the next Responses request to the same Claude session; and
- `final` becomes an assistant message with `phase = "final_answer"` and `end_turn = true`.

Progress text must report observable work or evidence. It may not claim hidden chain-of-thought, may not occur twice consecutively without a tool boundary, and is capped at 31 updates for one durable lane. Empty signed Claude thinking records are useful for model identity and usage telemetry but are never converted into invented narration. If the provider fails after SSE headers are committed, it emits a typed `response.failed` event rather than truncating the stream.

Response identity is durable and single-flight. Only the producer consumer opens the live stream; concurrent duplicates follow or replay the same completed response without duplicating canonical child items. On restart, completed response identities replay from durable state, while the canonical Codex rollout retains the already-emitted ordered activity.

`inspect_fable` accepts `activity_cursor` and `activity_limit`. It reads bounded `event_msg` and `response_item` records directly from the child rollout, returns them oldest-first under `native_activity`, and supplies `pagination.next_cursor` until exhausted. Individual rollout lines and returned event bodies are size-bounded. The response identifies the source as `canonical_child_rollout` and includes the resolved rollout path so parent-side proof can establish that inspection and Desktop are observing the same record.

## Checkpoints

1. Fable calls `fable_checkpoint` at a meaningful phase boundary.
2. The provider atomically stores phase, summary, file, tool, and timestamp.
3. Codex submits a plaintext native notification to the parent with `trigger_turn = false`.
4. Fable's turn continues.

The notification is locally synthesized by the patched runtime, so it must use native plaintext communication protection. `encrypted_content` is reserved for ciphertext produced by the upstream provider; putting locally generated text in that field causes the next parent request to fail provider decryption. The tool reports persistence plus parent-notification submission. It does not claim the parent model consumed the notification immediately.

## Steering acknowledgements

1. `steer_fable` creates a random `message_id` and stores `delivery_state = pending`.
2. Codex sends a structured plaintext marker through native inter-agent communication.
3. The receiving session enqueues the mailbox item, then records `delivery_state = delivered` and `delivered_at` through the authenticated control API. If that acknowledgement write is temporarily unavailable, observation of the exact marker reconciles the durable state idempotently.
4. At the next safe model boundary, the provider finds the unseen marker in the full request history and includes it in the delegated Fable prompt.
5. After a valid Fable response, the provider records `read_at` idempotently.

`read_at` means prompt inclusion proven by a completed response. It does not mean comprehension. There is no mid-token interruption; safe boundaries are between model requests/tool calls.

## Source awareness

`fable_track_sources` reads through the child's selected Codex environment filesystem and sandbox. Raw provider-side filesystem reads are not used.

For each requested path it records:

- model-visible path;
- environment ID;
- `present`, `missing`, `unreadable`, `not_file`, or `too_large`;
- exact byte count where available; and
- SHA-256 for complete regular files up to 20 MiB.

Actions are `pin`, `check`, and `refresh`. Checks compare complete fingerprints and return explicit drift. Fable is instructed to pin material evidence and re-check before final synthesis.

## Findings and dispositions

Findings are immutable ledger entries with unique IDs, severity P0-P3, title, impact summary, file/line evidence, confidence, and optional `supersedes_finding_id`.

The controller dispositions an exact finding ID as:

- `accepted`
- `rejected`
- `needs_proof`

Unread dispositions are automatically included in the next delegated Fable prompt and receive `read_at` only after a valid response.

## Artifact proposals

Artifacts are `inline_comment` or `patch`. They store file/line targeting, rationale/body, optional unified diff, content digests, and the exact SHA-256 of the latest pinned source. Creation fails with a typed conflict when that source is unpinned, mismatched, or has unresolved drift. They never edit the checkout. Codex remains the investigator/editor; Fable remains an independent reviewer.

Codex Desktop renders the full clickable child transcript with stock components. These collaboration calls appear as generic native tool rows; bespoke visual cards require a closed Desktop renderer update and are outside this source patch.

## Status

`inspect_fable` merges native `AgentStatus` with provider state:

- `pending_init`
- `authenticating`
- `launching`
- `reasoning`
- `waiting_on_tool`
- `stalled`
- `blocked`
- `tool_failed`
- `completed`
- `interrupted`
- `rate_limited`
- `context_exhausted`
- `auth_failed`
- `model_drift`
- `compatibility_mismatch`
- `continuity_lost`
- `protocol_violation`
- `provider_timeout`
- `provider_failed`

It also exposes `native_activity` from the canonical child rollout, last activity, elapsed time, current file/tool, authentic transcript token usage, continuity mode, checkpoints, acknowledgements, source drift, findings, dispositions, and artifacts.

`stalled` is derived after 120 seconds without meaningful activity during `authenticating`, `launching`, or `reasoning`; it does not overwrite native lifecycle status.

## Durable continuity

Thread mapping stores the Claude session ID plus a fingerprint of the last committed Codex input item. Same-thread requests are serialized.

- Anchor present: resume the same Claude session.
- Anchor missing after compaction/reconstruction: start a new Claude lane and report `continuity = reconstructed`.
- Reused Claude session fails unexpectedly: return `continuity_lost`; never silently replace it.
- Interrupted turn: invalidate the lane and do not advance the committed input cursor.

## Transport and billing boundary

Claude is launched interactively through Expect with no `-p`/`--print`. It uses `--permission-mode dontAsk` with an explicitly empty `--tools` set: Claude cannot execute tools or open permission prompts, while avoiding plan mode's conflicting instruction to perform Claude-side read-only commands. The prompt is sent after the interactive `$` prompt over the PTY from a private file, terminal echo is disabled, and Expect unlinks the file immediately after reading it. Startup scrubbing removes any file left by an abrupt prior crash. Prompt text never appears in argv or retained terminal logs.

Every request rechecks:

- exact Claude binary version;
- `loggedIn = true`;
- `authMethod = claude.ai`;
- `subscriptionType = max`;
- `apiProvider = firstParty`; and
- no API key.

The child environment is constructed from an allowlist, not inherited and scrubbed after the fact. Fable's Codex tool subprocesses get only core environment variables with every token/key/secret pattern removed, and their filesystem view is limited to minimal system paths plus the exact primary project folder. Canonical-path validation rejects a workspace that contains the user home; global temp roots and explicit account stores are denied. The patched runtime additionally removes every `CODEX_FABLE_NATIVE_*` control value from all tool subprocesses, including stock children.

The installed model catalog sets `tool_mode = "direct"`. This prevents parent code-mode or external-contributor configuration from wrapping the Fable child. The runtime wrapper's provider and role values are whole-table overrides appended after caller arguments, and the dedicated native spawn path attests the resulting exact contract before delegation.

## Release gate

A release is complete only after:

1. all Node/provider/installer-component tests pass;
2. the patch applies to a pristine exact upstream checkout;
3. locked Rust formatting, compile, multi-agent/tool-spec/protocol tests, and release build pass;
4. a live Desktop run proves spawn, checkpoint, inspect, steering delivery/read, source drift, findings, dispositions, artifacts, follow-up, wait, interrupt, and provider restart; and
5. a normal stock child completes after the Fable proof.
