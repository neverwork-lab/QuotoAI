# Security Policy

## Local-First Security Model

QuotoAI stores account metadata in `~/.quotoai/accounts.json` and encrypts saved credentials with AES-256-GCM in `~/.quotoai/vault.enc`. This directory contains personal data.

- QuotoAI contacts provider endpoints for authorization and quota retrieval. It has no QuotoAI-hosted service or telemetry.
- The master key is stored in Windows Credential Manager, macOS Keychain, or Linux Secret Service when available. A new vault can use a local `~/.quotoai/.vault.key` file if the platform store is unavailable. Access to both the file and the encrypted vault permits decryption.
- QuotoAI keeps OAuth credentials in its own encrypted vault. Local account discovery and import are read-only; QuotoAI does not replace provider-client credentials or restart provider clients.

## Reporting a Vulnerability

If you discover a security vulnerability (such as credential leakage in logs, insecure file permissions, or token exposure), **please do not open a public GitHub issue**.

Instead, please report it privately via **GitHub Security Advisories** ("Report a vulnerability" under the repository's **Security** tab), including:
- OS and application version
- Reproduction steps using fictional/redacted data
- Potential impact and suggested fix (if any)

We will acknowledge and investigate reports promptly.
