# Share Native Fable for Codex Desktop

Repository: https://github.com/bradenriggins/codex-fable-native

## Publication gate

The copy below is for a release that has a complete signed `macos-arm64` compatibility kit attached. Publish it only after the release asset contains the runtime, manifest, detached signature, production public key, `LICENSE`, `NOTICE`, and audited third-party inventory, and the release notes publish the archive SHA-256. Before that point, describe v0.2 as a source preview and do not imply that a supported persistent install or binary kit is available.

## X post

```text
@sama @tibo_maker I turned Claude Fable into a real native Codex Desktop child—no tmux and no API key. v0.2 adds checkpoints, inspectable status, steering delivery/read ACKs, source-drift hashes, findings/dispositions, artifact proposals, durable follow-ups, and an allowlist-only Codex sandbox, all through the signed-in Claude Max binary.

Version-gated signed compatibility kit, stock-agent-safe fallback, open source:
https://github.com/bradenriggins/codex-fable-native
```

## Short version

```text
Native Fable inside Codex Desktop: real child thread, durable follow-ups, checkpoints, rich status, bidirectional steering ACKs, source drift, structured review artifacts, primary-workspace-only isolation—no tmux or API-key billing. Its signed exact-version compatibility kit falls back to stock after unknown app updates while a stable supervisor waits for a reviewed match.

https://github.com/bradenriggins/codex-fable-native
```

## Technical summary

The project applies a version-pinned OpenAI Codex patch that adds dedicated controller and Fable-child tools. An authenticated loopback Responses provider drives the interactive Claude binary, verifies first-party Max authentication and resolved Fable identity, and persists collaboration telemetry. Codex retains the native child thread, task tree, sandbox, tool mediation, wait/interrupt lifecycle, and stock multi-agent behavior.

The project is unofficial and does not redistribute ChatGPT, Claude, credentials, or private transcripts. A complete binary compatibility kit may include only the project-built patched Codex runtime, with the required license, NOTICE, modification, and third-party attribution material. The repository documents the exact pinned release and renderer limitation.
