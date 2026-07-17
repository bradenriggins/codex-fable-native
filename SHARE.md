# Share Native Fable for Codex Desktop

Repository: https://github.com/bradenriggins/codex-fable-native

## X post

```text
@sama @tibo_maker Claude Fable now runs as a native Codex Desktop child: durable follow-ups, native wait/interrupt, no tmux, no API key. It uses the signed-in Claude Max account and safely falls back after app updates.

https://github.com/bradenriggins/codex-fable-native
```

## Shorter version

```text
Native Fable inside Codex Desktop is working: real child task, durable follow-ups, Codex-managed tools, no tmux, and no API-key billing—just the signed-in Claude Max binary. Version-gated and open source:

https://github.com/bradenriggins/codex-fable-native
```

## Technical summary

The project patches a version-pinned OpenAI Codex runtime with root-only `spawn_fable` and `followup_fable` tools. A loopback Responses-compatible provider drives the local interactive Claude binary, verifies subscription-only Max authentication and the resolved Fable model, then returns output through a native read-only Codex child. The runtime wrapper falls back to stock Codex whenever ChatGPT's bundled version changes.

This is an unofficial proof-of-concept and does not redistribute either vendor's binary or any account credentials.
