# Compatibility release process

This process deliberately separates source review, local building, manifest construction, signing, packaging, and installation. There is no unattended source build or semantic patch rebase.

## 1. Review and prove the exact tuple

Record and independently verify:

- ChatGPT marketing version and build;
- OpenAI bundle identifier and Team ID;
- bundled Codex version and SHA-256;
- exact public upstream tag and peeled commit;
- patch SHA-256 and a clean apply;
- patched runtime SHA-256 and native-Fable attestation;
- Claude version, bundle identifier, Team ID, and first-party Max authentication;
- focused and broad test results, including stock multi-agent behavior; and
- a completed [`NATIVE-V2-TRANSCRIPT-PARITY-PROOF.md`](NATIVE-V2-TRANSCRIPT-PARITY-PROOF.md) showing pre-completion canonical child activity in both Desktop and parent inspection.

Never patch `/Applications/ChatGPT.app`. Never publish a compatibility release by carrying an old patch across a new upstream version without review.

## 2. Production trust root

The production trust root is the Ed25519 SubjectPublicKeyInfo PEM committed as:

```text
trust/compatibility-release.pub.pem
```

Its SHA-256, computed over the exact PEM file bytes, is:

```text
e93fa7e96b205bad8832b6adf444c2567ca1f73caee882b159b1634ed2001c70
```

The corresponding private key is held outside this repository and must never be placed in source archives, compatibility kits, CI secrets exposed to pull requests, test fixtures, or build logs. Tests generate ephemeral Ed25519 pairs at runtime. Trust-key rotation requires a separately reviewed procedure; `update.sh` refuses an unexpected installed-key replacement.

## 3. Render the manifest

After the final patch and runtime exist, render the complete asset inventory. Use a monotonically increasing serial and a bounded expiry:

```sh
node scripts/render-compatibility-manifest.mjs \
  release/compatibility-manifest.json \
  dist/codex-fable-runtime-0.145.0-alpha.18 \
  patches/codex-0.145.0-alpha.18-native-fable.patch \
  4 2026-07-17T17:47:56Z 2026-10-15T17:47:56Z \
  26.715.21425 5488 \
  a2bc3f63b0d7ce5c065ae070e16d964fa71192bf6ceb8da82d2315227d55a6bf
```

The renderer covers the runtime, patch, provider modules, role/catalog, installer, updater, guard, activation script, supervisor, manifest verifier, vendor verifier, status writer, and all three launchd templates. Review the resulting raw JSON; signing is over those exact bytes.

## 4. Sign the exact manifest bytes

Use OpenSSL 3 with the production private key from its external location:

```sh
openssl pkeyutl -sign -inkey /secure/path/compatibility-release.key.pem \
  -rawin -in release/compatibility-manifest.json \
  -out release/compatibility-manifest.sig
```

Do not normalize, pretty-print, append a newline, or otherwise rewrite the manifest after signing.

## 5. Assemble the binary compatibility kit

The supported persistent installation artifact is a self-contained `macos-arm64` compatibility kit, not a repository clone or a GitHub-generated source archive. Stage it under a versioned top-level directory such as `codex-fable-native-0.2.0-macos-arm64/`. It must contain:

- every path in the signed manifest, including the project-built patched runtime and exact public patch;
- `release/compatibility-manifest.json` and `release/compatibility-manifest.sig`;
- `trust/compatibility-release.pub.pem`;
- this project's unmodified top-level `LICENSE` and `NOTICE` files;
- `THIRD-PARTY-INVENTORY.md` for the exact binary build; and
- the license and notice texts required by the dependencies listed in that inventory, conventionally under `licenses/`.

The third-party inventory is a release artifact, not a guessed list copied between builds. Generate its starting set from the exact locked Rust dependency graph used for the runtime, for example with `cargo metadata --locked --format-version 1`, then audit the resolved packages and their source license/notice files. For every redistributed direct or transitive component, record its name, version, source, declared license expression, where its license text is included in the kit, and any required copyright, attribution, or NOTICE text. A Cargo `license` field by itself is not the audit.

For Apache-2.0 redistribution, keep the Apache license with the object form, preserve relevant upstream and project NOTICE attributions, identify the Codex runtime as modified by this project, retain notices from the source that apply to the redistributed binary, and satisfy the separate terms of every bundled dependency. Do not publish a binary kit until this inventory and its license texts have been reviewed against the actual build. This checklist is release hygiene, not legal advice.

Do not add the runtime binary or assembled kit to Git. Archive the staged directory as a release asset and compute the SHA-256 of the final archive. The release notes must publish that archive checksum, the production public-key checksum above, the exact compatibility tuple, and a link to the source tag. A source-only release remains valid without a binary kit, but it must not be described as a supported persistent installation.

## 6. Verify and publish

```sh
node scripts/compatibility-manifest.mjs verify \
  --manifest release/compatibility-manifest.json \
  --signature release/compatibility-manifest.sig \
  --public-key trust/compatibility-release.pub.pem \
  --source-root "$PWD"
node --test tests/*.test.mjs
```

Run shell/Node syntax, plist lint, YAML parse, patch apply, Rust, stock config preservation, installer rollback, live activation/fallback/reactivation proof, and the native V2 transcript parity proof. That live proof must show locally synthesized checkpoint notifications as parent `input_text` rather than `encrypted_content`, continued parent turns after the checkpoint, a running and expanded child transcript in Desktop, and an ordinary V2 encrypted-message control. Preserve the exact artifact hash, parent/child IDs, canonical rollout path, timestamps, and UI evidence in `docs/NATIVE-V2-TRANSCRIPT-PARITY-PROOF.md`. For a binary release, publish the manifest and detached signature with the complete kit. Never commit a built runtime to Git; attach it only inside a binary kit that passes the preceding redistribution and publication gates.

`--source-root` verifies source bytes while allowing normal checkout modes such as `0644` and `0755`; the packager normalizes those files to the signed immutable `0444` and `0555` modes. For a binary kit, repeat manifest verification from the extracted final archive with `--release-root`, verify its published archive SHA-256, confirm `LICENSE`, `NOTICE`, `THIRD-PARTY-INVENTORY.md`, and referenced license texts are present, and perform the supported initial install through `scripts/update.sh`. Do not direct recipients to `scripts/install.sh`; that is the non-supervised local development path and does not install the persistent supervisor.

To revoke a not-yet-installed kit, publish a higher-serial signed release rather than silently replacing bytes. A manifest whose signed `status` is `revoked` is always rejected; existing installations should move to the higher serial or remain safely on stock fallback.
