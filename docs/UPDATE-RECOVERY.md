# Update and recovery model

## What happens after a ChatGPT update

The runtime guard compares the current ChatGPT bundle and bundled Codex binary with the exact reviewed compatibility tuple. A mismatch removes all Fable control environment values, stops only the provider and runtime-environment jobs, and executes the signed stock Codex binary without Fable overlays. It never unloads `com.local.codex.fable-native-supervisor` and never edits `/Applications/ChatGPT.app`.

The stable supervisor checks once at login and every 60 seconds. A successful full verification is cached by the signed manifest/signature/key hashes, resolved `current` target, exact tuple, cached-manifest hash, and device/inode/size/mode/mtime/ctime/birthtime fingerprint of every immutable asset and vendor executable. An unchanged healthy pass performs only bounded metadata checks and expiry/serial validation; it does not rehash the ~350 MB patched and bundled runtimes or repeat deep code-signature verification. Any pointer, tuple, manifest, signature, trust key, cached record, executable metadata, or release-asset metadata change forces a full verification. The runtime guard still hashes executable content on every Codex startup.

The supervisor can activate only the release referenced by `~/.codex/fable-native/current`, and only after all of these pass:

1. the raw manifest bytes verify against the repository-trusted Ed25519 public key with ChatGPT's bundled Node cryptography;
2. the manifest is active, unexpired, not a serial rollback, and has only safe relative asset paths;
3. every immutable release asset has the signed SHA-256 and mode;
4. ChatGPT is signed as `com.openai.codex` by Team ID `2DC432GLL2`;
5. Claude is signed as `com.anthropic.claude-code` by Team ID `Q6L2SF6YDW`; and
6. the ChatGPT version/build, bundled Codex version/hash, and Claude version exactly match.

An unknown update therefore stays on stock Codex. The supervisor does not fetch source, apply a patch, build code, semantically rebase a patch, or trust a manifest merely because it arrived over HTTPS. Once a separately reviewed and signed compatibility kit is installed, the same supervisor can reactivate it without being reinstalled.

## Install a reviewed compatibility kit

Use the explicit update command from a trusted checkout:

```sh
./scripts/update.sh release/compatibility-manifest.json release/compatibility-manifest.sig
```

`update.sh` verifies the signature before parsing any manifest-controlled path, takes an exclusive update lock, copies only signed assets into a versioned release directory with read-only `0444`/`0555` modes, atomically swaps `current`, runs the transactional installer, installs the stable supervisor, and performs post-activation health. A failed health check restores the prior pointer. The highest successfully activated release serial is stored separately to reject rollback manifests.

The updater does not accept or extract archives. Assets are copied one-by-one from a reviewed directory after signed safe-relative-path validation, so tar/zip traversal and link extraction are outside its input surface.

## Read-only diagnosis

```sh
./scripts/doctor.sh
cat ~/.codex/fable-native/state/status.json
cat ~/.codex/fable-native/state/last-error.log
```

`doctor.sh` is read-only. Stable reason codes include `compatible_active`, `compatibility_mismatch`, `vendor_signature_invalid`, `current_pointer_invalid`, `activation_assets_missing`, `activation_failed`, `bootstrap_missing`, `state_invalid`, and `lock_busy`.

## Recovery

To force stock Codex without deleting evidence or the supervisor:

```sh
launchctl unsetenv CODEX_CLI_PATH
launchctl unsetenv CODEX_FABLE_NATIVE_TOKEN
launchctl unsetenv CODEX_FABLE_NATIVE_CONTROL_URL
launchctl bootout "gui/$(id -u)/com.local.codex.fable-native-runtime-env" 2>/dev/null || true
launchctl bootout "gui/$(id -u)/com.local.codex.fable-native-provider" 2>/dev/null || true
```

Do not unload the supervisor during ordinary update recovery. It is the component that notices when `current` once again names an exact compatible signed release.

The release directories are append-only by policy. Do not edit an installed release in place. Publish a higher serial, install it, and let the atomic pointer move forward.
