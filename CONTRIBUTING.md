# Contributing to AI Accounts Manager

Thank you for your interest in contributing to **AI Accounts Manager**!

## Development Workflow & Branching

We use a clean GitHub Flow:
- `main`: Always buildable and release-ready. Direct pushes to `main` are discouraged once collaborators join.
- `feat/<short-name>`: New features or provider integrations (e.g. `feat/codex-provider`).
- `fix/<short-name>`: Bug fixes (e.g. `fix/windows-tray-position`).
- `docs/<short-name>`: Documentation and translation updates.
- `chore/<short-name>`: Tooling, CI, or dependency maintenance.

## Commit Messages

Follow [Conventional Commits](https://www.conventionalcommits.org/):
- `feat: add Antigravity quota summary parser`
- `fix(codex): handle missing reset timestamp gracefully`
- `docs: update Chinese README`
- `refactor(vault): unify OS secret store error mapping`
- `test: add unit tests for quota recommendation engine`

## Engineering & Security Standards

1. **Zero Credential Leakage**:
   - Never log `access_token`, `refresh_token`, `id_token`, cookies, or raw credential files.
   - Never commit real tokens or account exports in tests or fixtures (always use synthetic dummy data).
2. **Cross-Platform First**:
   - Do not hardcode Windows (`\`), macOS, or Linux paths. Use Rust `std::path::PathBuf` and Tauri path/OS abstractions (`#[cfg(target_os = "...")]`).
   - Process management (detecting/restarting Codex or Antigravity) must handle Windows, macOS, and Linux cleanly.
3. **Internationalization (i18n)**:
   - Every user-facing string in `src/` must use `react-i18next` translation keys (`t('...')`).
   - When adding keys to `en.json`, also add them to `zh-CN.json` (or mark missing translations clearly).
4. **Transactional Safety**:
   - Account switching must always back up the active state before writing, verify after writing, and roll back on failure.
5. **License Hygiene**:
   - This project is MIT-licensed. Only incorporate third-party code or snippets from compatible permissive licenses (MIT / Apache-2.0 / BSD), with proper attribution. Do not copy code from non-permissive or custom-licensed repositories.

## Verification Before Opening a PR

Run these checks locally before submitting:
```bash
npm run build
cargo test --manifest-path src-tauri/Cargo.toml
```
