# Security Policy

## Local-First Security Model

AI Accounts Manager handles sensitive OAuth tokens and local client session files. Our design enforces:
1. **No Cloud / No Telemetry**: The application never sends your credentials, emails, or usage metrics to any third-party server. Network requests are made strictly to the official provider endpoints (e.g., OpenAI / Google) required to refresh tokens and query quotas.
2. **Encrypted Local Vault + OS Keystore**: Saved credentials are stored encrypted at rest, with encryption keys or secrets managed by the operating system's native credential store (Windows Credential Manager, macOS Keychain, Linux Secret Service).
3. **Atomic Transactions & Rollback**: Switching accounts backs up the current credential state first and automatically restores it if verification fails.

## Reporting a Vulnerability

If you discover a security vulnerability (such as credential leakage in logs, insecure file permissions, or token exposure), **please do not open a public GitHub issue**.

Instead, please report it privately via **GitHub Security Advisories** ("Report a vulnerability" under the repository's **Security** tab), including:
- OS and application version
- Reproduction steps using fictional/redacted data
- Potential impact and suggested fix (if any)

We will acknowledge and investigate reports promptly.
