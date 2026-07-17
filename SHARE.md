# Share Native Fable for Codex Desktop

Repository: https://github.com/bradenriggins/codex-fable-native

## Published release

Release: https://github.com/bradenriggins/codex-fable-native/releases/tag/v0.2.0

The release includes the complete signed `macos-arm64` compatibility kit, detached archive checksum, production public key, `LICENSE`, `NOTICE`, audited third-party inventory, exact source patch, and live proof packet. It is intentionally pinned to the compatibility tuple in `release.env` and fails closed on drift.

## X post

```text
@sama @tibo_maker I turned Claude Fable into a real, clickable Codex Desktop child—no tmux and no API key. Its native transcript streams progress and Codex-owned tool activity while it runs, and the parent can inspect that same canonical rollout before completion. v0.2 also adds checkpoints, steering ACKs, source-drift hashes, findings/dispositions, artifacts, durable follow-ups, and an allowlist-only sandbox through the signed-in Claude Max binary.

Version-gated signed compatibility kit, stock-agent-safe fallback, open source:
https://github.com/bradenriggins/codex-fable-native
```

## Short version

```text
Native Fable inside Codex Desktop: a clickable child with a live canonical transcript, parent-visible pre-completion activity, durable follow-ups, checkpoints, steering ACKs, source drift, structured review artifacts, and primary-workspace-only isolation—no tmux or API-key billing. Its signed exact-version compatibility kit falls back to stock after unknown app updates while a stable supervisor waits for a reviewed match.

https://github.com/bradenriggins/codex-fable-native
```

## Technical summary

The project applies a version-pinned OpenAI Codex patch that adds dedicated controller and Fable-child tools. An authenticated loopback Responses provider drives the interactive Claude binary, verifies first-party Max authentication and resolved Fable identity, and translates bounded progress/tool/final envelopes into the stock Codex rollout. Codex retains the clickable child thread, canonical Desktop transcript, task tree, sandbox, tool mediation, wait/interrupt lifecycle, parent inspection, and stock multi-agent behavior.

The project is unofficial and does not redistribute ChatGPT, Claude, credentials, or private transcripts. A complete binary compatibility kit may include only the project-built patched Codex runtime, with the required license, NOTICE, modification, and third-party attribution material. The repository documents the exact pinned release; the only renderer limitation is that structured collaboration calls use stock generic tool rows rather than bespoke cards.
