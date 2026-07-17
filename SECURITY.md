# Security

## Supported versions

Only the exact release matrix in `README.md` and `release.env` is supported. Version drift is a safety stop.

## Trust boundary

This project runs a locally compiled Codex modification and drives the user's installed interactive Claude binary. Review both the source patch and provider before installation.

The loopback provider:

- binds only to `127.0.0.1`;
- requires a private random bearer-equivalent token on every endpoint;
- validates Host and Origin before reading the body;
- caps request bytes, prompt bytes, concurrency, logs, run count, and retention;
- accepts only the exact local Fable model and protocol identity;
- constructs a minimal Claude environment that excludes API keys, alternate endpoints/providers, proxies, custom headers, and custom CAs;
- verifies `claude.ai` + `firstParty` + Max + no API key before every inference;
- disables Claude-side tools and applies a never-approve, network-disabled Codex role whose readable filesystem is limited to minimal system paths and the exact primary project folder;
- refuses any workspace that contains the user home directory, after canonical path resolution, and explicitly denies global temp roots plus known account, browser, cloud, keychain, and provider stores;
- strips inherited MCP servers, apps, plugins, skills, extensions, dynamic tools, hosted tools, hooks, memories, proxy settings, and secondary workspace environments before constructing the Fable session;
- uses an allowlist-only Fable tool plan plus a persistent router identity that rejects every namespace and every non-shell/non-reporting tool, including fabricated and deferred calls;
- removes the loopback token and control URL from every Codex tool subprocess environment, including stock children;
- sends prompt data through the PTY rather than argv; and
- validates resolved model identity and authentic token usage from the Claude transcript.

The Fable model catalog pins `tool_mode = "direct"`, preventing a parent code-mode configuration from wrapping the reviewer with inherited external contributors. The dedicated spawn path and the central thread-construction boundary both reapply and attest the effective provider, model, role, approval, network, filesystem, shell, and external-surface policy. Generic stock messaging cannot reload a persisted Fable thread through a parent configuration.

The token protects against unrelated loopback processes that do not already have the user's credentials. It is not a security boundary against another malicious process running as the same macOS user, which can generally read that user's files/environment or invoke the signed-in Claude binary directly.

## Local data

Provider collaboration state, manifests, request metadata, and bounded terminal evidence live under `~/.codex/fable-native-provider/`. Prompt files are mode `0600`, consumed and unlinked before Claude receives the prompt, and scrubbed on provider startup after a crash. Terminal logs are capped at 2 MiB per run; at most 200 run directories are retained for seven days by default. Provider JSONL logs rotate at 5 MiB.

Prompt echo is disabled and sentinel-tested, but Claude's own output or explicitly requested repository evidence can still be sensitive. Claude transcripts under `~/.claude/projects/` are controlled by Claude Code and are not deleted by this project. Fable's Codex tools cannot read either account state or provider control state; the macOS user still must protect both locations.

## Runtime and update safety

The installer validates the embedded native-Fable build attestation and is transactional, restoring prior known files/jobs/environment and the resolved config target on failure. It does not persist Fable provider/role tables or rewrite stock feature, version, model, role, or multi-agent values. An exact recognized v0.1 provider/role pair is removed surgically; partial or user-defined collisions fail before live mutation. Managed `config.toml` symlinks retain their identity.

The runtime wrapper validates the custom binary checksum/version, bundled Codex checksum/version, asset-manifest identity, recorded file modes, runtime-only overlay checksum, and every installed Fable role/catalog/provider/PTY/activation hash before activation. Only the attested custom process receives complete Fable provider/role `-c` tables. Any mismatch removes the Fable control variables from the process and global launchctl environment, terminates both Fable LaunchAgents, and falls back to the untouched bundled runtime without either overlay. This detects accidental drift and incompatible app updates; it is not a same-user anti-tampering boundary because a malicious process with the user's access can rewrite both assets and manifests.

## Reporting a vulnerability

Use GitHub private vulnerability reporting. Do not put credentials, prompts, transcripts, local paths, tokens, or exploit details in a public issue.
