# Security

## Supported version

Only the exact release matrix documented in `README.md` is supported. A version mismatch is a safety stop, not an installation problem to bypass.

## Trust boundary

This project executes a locally built modification of OpenAI Codex and drives the user's installed Claude binary through an interactive pseudo-terminal. Review the patch and provider before installation.

The provider:

- listens only on `127.0.0.1`;
- rejects non-Max, API-key, and alternate cloud-provider authentication;
- strips known API and cloud credential environment variables;
- disables Claude-side tools;
- gives the native Fable child a read-only Codex sandbox and approval policy `never`;
- validates the resolved Fable model from the durable Claude transcript; and
- records local run evidence with user-only permissions.

Prompts and terminal output may contain sensitive project information. They are stored under `~/.codex/fable-native-provider/runs/`; durable Claude transcripts remain under `~/.claude/projects/`. Protect both directories as sensitive local data.

The runtime guard verifies the patched binary checksum plus both patched and bundled Codex versions. If the Desktop bundle changes, it falls back to the untouched bundled runtime.

## Reporting a vulnerability

Use GitHub's private vulnerability reporting for this repository. Do not open a public issue containing credentials, prompts, transcripts, machine paths, or exploit details.
