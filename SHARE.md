# Share Native Fable for Codex Desktop

Repository: https://github.com/bradenriggins/codex-fable-native

## X post

```text
@sama @tibo_maker I turned Claude Fable into a real native Codex Desktop child—no tmux and no API key. v0.2 adds checkpoints, inspectable status, steering delivery/read ACKs, source-drift hashes, findings/dispositions, artifact proposals, durable follow-ups, and an allowlist-only Codex sandbox, all through the signed-in Claude Max binary.

Version-gated, stock-agent-safe, open source:
https://github.com/bradenriggins/codex-fable-native
```

## Short version

```text
Native Fable inside Codex Desktop: real child thread, durable follow-ups, checkpoints, rich status, bidirectional steering ACKs, source drift, structured review artifacts, primary-workspace-only isolation—no tmux or API-key billing. Uses the signed-in Claude Max binary and falls back safely after app updates.

https://github.com/bradenriggins/codex-fable-native
```

## Technical summary

The project applies a version-pinned OpenAI Codex patch that adds dedicated controller and Fable-child tools. An authenticated loopback Responses provider drives the interactive Claude binary, verifies first-party Max authentication and resolved Fable identity, and persists collaboration telemetry. Codex retains the native child thread, task tree, sandbox, tool mediation, wait/interrupt lifecycle, and stock multi-agent behavior.

The project is unofficial, does not redistribute vendor binaries or credentials, and documents the exact pinned release and renderer limitation.
