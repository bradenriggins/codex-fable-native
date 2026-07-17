# Native V2 transcript parity proof

## Claim under test

Native Fable already had a proven Codex-owned child thread, Claude Max transport, tool loop, durable continuation, controller tools, and read-only workspace boundary. This proof covers the additional transcript-layer parity contract: the Fable child is clickable in Codex Desktop; in-progress commentary, function calls, function results, and completion are written to the canonical child rollout; and the parent can read that same ordered activity before the child completes.

The implementation does not reproduce or expose hidden chain-of-thought. It translates explicit, model-authored progress into native commentary and emits a clearly identified bridge lifecycle summary while the interactive Claude turn starts.

## Exact compatibility tuple

| Component | Proven value |
| --- | --- |
| Package | `0.2.0` |
| ChatGPT | `26.715.21425` build `5488` |
| macOS | `26.2`, arm64 |
| Bundled Codex | `codex-cli 0.145.0-alpha.18` |
| Bundled Codex SHA-256 | `a2bc3f63b0d7ce5c065ae070e16d964fa71192bf6ceb8da82d2315227d55a6bf` |
| Upstream tag | `rust-v0.145.0-alpha.18` |
| Upstream commit | `f84f9a6406cc55b210395f71b4c6aed236fc7ebb` |
| Rust toolchain | `1.95.0` |
| Claude Code | `2.1.212 (Claude Code)` |
| Native Fable protocol | `2` |

`release.env` is the machine-readable source of truth for the pinned tuple.

## Canonical event contract

| Source event | Native Codex representation | Turn behavior |
| --- | --- | --- |
| Bridge producer begins | Reasoning summary: `Starting the native Fable session.` | Visible immediately; no model reasoning is fabricated |
| `{"kind":"progress","text":"..."}` | Assistant message with `phase = "commentary"` | `end_turn = false` |
| `{"kind":"tool_call",...}` | Native `function_call` item | Codex executes the allowlisted tool |
| Codex tool result | Native function-call output in the child rollout | Supplied to the same Claude session on the next boundary |
| `{"kind":"final","text":"..."}` | Assistant message with `phase = "final_answer"` | `end_turn = true` |
| Provider failure after SSE starts | Typed `response.failed` | Stream terminates coherently |

The child rollout is authoritative. `inspect_fable(activity_cursor, activity_limit)` reads bounded `event_msg` and `response_item` records from that rollout, returns them oldest-first as `native_activity`, and identifies the source as `canonical_child_rollout`. Provider collaboration state remains supplemental.

## Implementation surfaces

- `provider/responses-wire.mjs` opens the native SSE stream at producer start and maps lifecycle, progress, tool, final, and failed events.
- `provider/response-replay.mjs` ensures only the single-flight producer opens a live stream; duplicates follow or replay without duplicating canonical output.
- `provider/prompt-protocol.mjs` defines explicit progress envelopes and preserves assistant message phases.
- `provider/thread-lane-state.mjs` rejects consecutive or unbounded progress with a typed protocol failure.
- `provider/transcript-reader.mjs` tolerates the real split between an empty signed thinking record and the following bounded native envelope without declaring a false protocol failure.
- `patches/codex-0.145.0-alpha.18-native-fable.patch` adds canonical rollout lookup, bounded activity pagination, and the strengthened native integration proof to the pinned Codex runtime.

## Automated proof

### Provider and package suite

Command:

```sh
node --test tests/*.test.mjs
```

Final result on 2026-07-17 after the parent-notification regression and live-proof documentation were added: `171` tests passed, `0` failed, in `34505.65575 ms`.

The suite includes regressions for:

- SSE progress arriving before the interactive Fable turn completes;
- Fable progress becoming native commentary and continuing to a final answer in the same Claude session;
- native tool-loop ordering and result continuation;
- typed failure after streaming headers are committed;
- progress bounds and consecutive-progress rejection;
- producer/follower single-flight behavior, cancellation, restart replay, and identity conflicts;
- the split empty-thinking/native-envelope transcript shape;
- interactive multiline PTY submission;
- installer transaction, rollback, runtime fallback, stock config integrity, and signed-release safeguards.

### Patched Codex gates

The pinned source pipeline completed the following focused and broad gates before the release build:

- `63` stock Multi-Agent V2 tests passed;
- `11` native-Fable library tests passed;
- `31` tool-spec tests passed;
- `13` Fable collaboration tests passed, including canonical activity ordering and cursor pagination;
- the Fable control-environment isolation regression passed;
- the strengthened native integration test passed, including commentary, checkpoint call/result, parent inspection while the child was still `Running`, final completion, and an ordinary generic V2 spawn/follow-up in the same runtime;
- the explicit scratch-removal sandbox regression passed; and
- Rust formatting and `git diff --check` passed.

The public patch also passed `git apply --check` against a pristine checkout at exact commit `f84f9a6406cc55b210395f71b4c6aed236fc7ebb`.

### Strengthened synthetic native sequence

The patched Codex integration fixture proves this ordered sequence without relying on provider logs:

1. Fable emits native commentary `FABLE_PROGRESS` with `end_turn = false`.
2. Fable requests the native `fable_checkpoint` function.
3. Codex executes it and records checkpoint ID `checkpoint-native-progress`.
4. While the child remains `Running`, the parent calls `inspect_fable`.
5. The parent receives `native_activity.source = "canonical_child_rollout"` and observes both the progress text and checkpoint ID.
6. The child emits its final response after a deliberate delay.
7. A stock V2 child then completes a normal spawn/follow-up path unchanged.

## Root cause and repair

The native Fable tool loop itself was working, but a checkpoint could kill the parent on its next model request with:

```text
stream disconnected before completion: Encrypted function output content could not be decrypted or decoded.
```

`notify_parent` created the checkpoint notice locally and passed its ordinary UTF-8 text through `CommunicationProtection::Encrypted`. That protection mode places the payload in `encrypted_content`, which is reserved for opaque ciphertext produced by the upstream provider. The next parent request correctly attempted to decrypt the invalid blob and failed.

The repair changes only locally synthesized Fable-to-parent checkpoint notices to `CommunicationProtection::Plaintext`. Provider-issued encrypted stock-agent payloads remain unchanged. `tests/provider-static-contract.test.mjs` pins the exact `notify_parent` patch block to plaintext, and the patched-Codex unit gate verifies that requested plaintext communication populates `content` while leaving `encrypted_content` empty.

## Live Codex Desktop evidence

The exact rebuilt development artifact was activated in Codex Desktop and exercised from a fresh proof parent on 2026-07-17. The installed runtime SHA-256 was `a34a7dd2d0326072fa4c96f5c96676d825a8af8dd2ce24db14f683425272b57f`. Desktop app-server PID `19938`, started at 11:55:08 America/Chicago, loaded that artifact; `scripts/verify.sh` passed after the process recycle and again after the provider failure/recovery exercise. `scripts/doctor.sh` correctly reported `Current compatibility release: none` and `live_install_mismatch` because this was the non-supervised development install, not an atomic signed compatibility-kit activation. Task IDs, request IDs, Claude session IDs, and the local rollout filename were retained in the private release log but are intentionally omitted from the public repository.

### Main transcript and parent-stream proof

| Evidence | Exact live value |
| --- | --- |
| Fable child | `/root/parent_stream_plaintext_live_proof` |
| Canonical source | local child rollout under `~/.codex/sessions/2026/07/17/` |
| Tool observation | `$WORKSPACE`; `123 README.md` |
| Follow-up observation | `7235 README.md` bytes |

The parent inspected the child while native status was `running` and read, oldest-first, the lifecycle reasoning item, steering marker, native `exec_command` call, its function-call output, the `fable_checkpoint` call, and its function-call output directly from `native_activity.source = "canonical_child_rollout"`. Steering progressed through submitted, receiver-delivered, and prompt-read timestamps before completion.

At `2026-07-17T16:57:46.400Z`, the parent rollout recorded the checkpoint as one `input_text` content block. It contained no `encrypted_content`. The parent immediately emitted further commentary, continued inspecting the child, received the final answer at `2026-07-17T16:58:02Z`, and remained healthy for every subsequent live exercise. This directly reproduces and clears the former parent-decryption failure boundary.

The same child then accepted a durable follow-up. While it was running, Desktop visibly rendered `Working for 24s`, the explicit commentary `Fable follow-up: checking the README byte count through Codex.`, and the bridge lifecycle summary. After completion, expanding the stock transcript disclosure and command row showed the commentary, `Ran /usr/bin/wc -c README.md`, stdout `7235 README.md`, `Success`, and the final response.

![Privacy-safe excerpt of a native Fable child visibly running with commentary and lifecycle reasoning](evidence/native-v2-live-progress-2026-07-17.png)

![Privacy-safe excerpt of the expanded native Fable transcript showing commentary, command, stdout, success, and final answer](evidence/native-v2-transcript-parity-2026-07-17.png)

The public images are privacy-safe excerpts of the original UI captures: unrelated project navigation, account identity, task identifiers, and absolute local paths are omitted. The live-progress excerpt is `1800x874` with SHA-256 `06b693ef9a070edf4461e794bc6273b8dd269e145e5308805984dfa862d7efed`; the expanded-transcript excerpt is `1679x937` with SHA-256 `ade7505001350dba4fcfae4a404c4f441117bbe83a8d13ed78eb3333a2a81782`. The original captures and identifiers remain in the private release record and are not public artifacts.

### Lifecycle, failure, and stock controls

- The interruption control child emitted commentary, was interrupted while running, recorded a canonical `turn_aborted` with reason `interrupted`, and accepted a new turn on the same native thread and Claude session. It completed `RESUMED_OK`. `close_fable` returned the prior completed status, removed the live native handle, and left canonical rollout/provider evidence inspectable.
- The provider-recovery child survived an in-place provider kickstart transparently. Taking the provider fully offline during its active stream produced a typed native error and canonical failed `task_complete`; provider state reported `provider_failed`. After the attested LaunchAgent was restored, the same native thread accepted a follow-up with honest `continuity = "new"` and completed `RECOVERED_AFTER_PROVIDER_RESTART`.
- The generic-wait control child emitted native commentary and completed `WAIT_OK` while the parent blocked in the generic V2 wait controller. The wait returned without timeout, and `close_fable` then returned the completed status.
- The ordinary stock V2 control child used the OpenAI provider, ran the same read-only path/line-count control, and completed normally with `$WORKSPACE` and `123` lines. Its upstream-issued encrypted assignment remained valid, demonstrating that the Fable plaintext repair did not alter ordinary V2 encryption or behavior.

This is the required built-artifact Desktop record. The signed distributable kit separately binds this same runtime hash in release serial `4`.

## Reproduction commands

```sh
node --test tests/*.test.mjs
./scripts/build.sh
./scripts/install.sh ./dist/codex-fable-runtime-0.145.0-alpha.18
# Fully quit and reopen ChatGPT.
./scripts/verify.sh
./scripts/doctor.sh
```

The Desktop proof must be run in a fresh task after activation. It must capture the Fable child ID, parent ID, Claude session ID, canonical rollout path, timestamps, pre-completion parent inspection, child transcript readback, and an ordinary V2 control child. Private Claude transcripts and provider tokens must not be committed.

## Residual risks and boundaries

- This is an exact-version arm64 macOS prototype, not a stable Codex plugin ABI or a forward-compatibility claim.
- The interactive Claude transcript and PTY are observable vendor surfaces. Exact version, identity, and protocol guards fail closed when they drift.
- Explicit progress is bounded and evidence-oriented. Hidden model reasoning is neither available nor synthesized.
- Desktop uses stock transcript components. Structured Fable collaboration calls appear as generic native tool rows rather than bespoke checkpoint, finding, or artifact cards.
- A source proof and development install do not by themselves create a supported third-party binary distribution. The signed compatibility kit, third-party inventory, and publication checks remain a separate release process.
