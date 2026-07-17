# Compatibility release trust key

Production update commands trust `trust/compatibility-release.pub.pem`. It is the production Ed25519 public key encoded as SubjectPublicKeyInfo PEM (`-----BEGIN PUBLIC KEY-----`), not a private-key PKCS#8 document.

The SHA-256 of the exact committed PEM file bytes is:

```text
e93fa7e96b205bad8832b6adf444c2567ca1f73caee882b159b1634ed2001c70
```

The corresponding private key is held outside this repository and release artifacts. The repository does not claim or require a particular key-generation ceremony. Tests generate ephemeral Ed25519 pairs at runtime; no test private key is stored in `tests/fixtures/`.

ChatGPT's bundled signed Node runtime verifies the raw manifest bytes. The verifier rejects a missing, malformed, or non-matching key. An initial installer should compare this exact-file checksum with the value published in the tagged source and release notes before trusting a downloaded compatibility kit.
