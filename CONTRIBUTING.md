# Contributing to QuotoAI

Thank you for your interest in contributing to **QuotoAI**!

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
   - Any local credential discovery must be read-only and handle Windows, macOS, and Linux cleanly.
3. **Internationalization (i18n)**:
   - Every user-facing string in `src/` must use `react-i18next` translation keys (`t('...')`).
   - Keep the English and Simplified Chinese resource keys in `src/i18n/index.ts` in sync.
4. **Credential Isolation**:
   - QuotoAI must not write, replace, or restart provider desktop-client credentials. Local credential import is read-only; browser authorization is stored in QuotoAI's own vault.
5. **License Hygiene**:
   - This project is MIT-licensed. Only incorporate third-party code or snippets from compatible permissive licenses (MIT / Apache-2.0 / BSD), with proper attribution. Do not copy code from non-permissive or custom-licensed repositories.
6. **Card Theme Isolation (Mandatory Iron Rule)**:
   - Never overwrite or break existing homepage account card themes (`modern`, `classic`, etc.) in place.
   - Any new card visual style or redesign MUST be added as a new isolated theme in `CARD_THEMES` (`src/dashboard/cardAppearance.ts`), scoped under its own CSS selector (`.account-card--<theme>`), and selectable under **Settings → Cards → Theme**.
   - Before changing card styles, always confirm whether the goal is to **add a new theme** or **maintain a specific existing theme**. See [AGENTS.md](AGENTS.md).
7. **Modularity & ~500-Line Soft Limit**:
   - Keep source files (`.ts`, `.tsx`, `.scss`, `.rs`) around **500 lines or fewer**, with clear module boundaries, high cohesion, and low coupling.
   - Extract pure logic into unit-testable modules (`*.test.ts` / Rust `#[cfg(test)]`) rather than embedding everything in monolithic views or command handlers. See [AGENTS.md](AGENTS.md).

## Code boundaries

- `src/App.tsx` composes the dashboard. Its components render account data and emit user actions. The dashboard hooks own request state and call the typed Tauri client in `src/services/tauriApi.ts`.
- `src-tauri/src/accounts.rs` owns account updates and quota synchronization. `authorization.rs` coordinates login with providers. `vault.rs` owns QuotoAI's encrypted credential storage.
- Provider adapters under `src-tauri/src/providers/` translate local files and remote responses into the shared account and quota types. Keep provider-specific parsing in its adapter and use fixtures for parsing tests.

## Verification

Run `npm ci` in a Git checkout to install the locked dependencies and enable the Husky hook. Install Rust's formatter with `rustup component add rustfmt` if needed.

Run `npm run check` before pushing. It runs ESLint (including TypeScript and React Hooks rules), Prettier, TypeScript, the production frontend build, Rust formatting checks, and the locked Rust test suite. Use `npm run format` to format supported files and Rust source.

On `git commit`, Husky invokes lint-staged. It formats staged frontend and config files, lints staged JavaScript and TypeScript, and checks the formatting of staged Rust files. Review the resulting diff because the formatter updates staged content.

[GitHub Actions](.github/workflows/ci.yml) runs the checks on Windows, macOS, and Linux for pushes to `main` and for pull requests targeting `main`. You can also run **CI** manually from the **Actions** tab once the workflow is on the default branch.

For the public repository, open a pull request for routine changes and require the three **Verify (…)** checks in the `main` branch ruleset after the first successful run.

## Test Antigravity browser sign-in

Use a Google OAuth client of type **Desktop app** and test with an account authorized for that client. Configure these values in the environment of the terminal that starts `npm run tauri -- dev`.

| Environment variable | Value |
| --- | --- |
| `QUOTOAI_GOOGLE_OAUTH_CLIENT_ID` | Your Google desktop OAuth client ID |
| `QUOTOAI_GOOGLE_OAUTH_CLIENT_SECRET` | The matching desktop client secret |
| `QUOTOAI_GOOGLE_ANTIGRAVITY_SCOPES` | Space-separated scopes approved for this client to read Antigravity quota |

In QuotoAI, select **Add Account Authorization → Google Antigravity → Sign in with Google**. Choose the account in the browser and return to QuotoAI after the loopback callback. Repeat with a second account to test separate quota snapshots. Keep the same OAuth client configuration when restarting QuotoAI so it can renew the saved sessions. A Google identity grant alone provides the account email. Google must also grant quota access before QuotoAI can display remaining quota and reset times. See the [Google desktop OAuth documentation](https://developers.google.com/identity/protocols/oauth2/native-app).

## Desktop releases

Use [Desktop release](.github/workflows/release.yml) from the **Actions** tab for a packaging dry run. The workflow builds the six desktop targets and saves installers in the run's **Artifacts** section without requiring the updater signing key.

Before pushing the first release tag, set `TAURI_SIGNING_PRIVATE_KEY` to the contents of the project's Tauri updater private key and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` to its password under **Settings → Secrets and variables → Actions**. Keep an encrypted backup of the key and its password outside the repository. Future releases must use the key that matches the updater public key embedded in installed copies of QuotoAI. Forks distributing their own builds should generate their own key and update the public key and GitHub Releases URL in `src-tauri/tauri.conf.json`.

For a new version, use `npm version X.Y.Z --no-git-tag-version` to update the npm manifests. Update the same version in `src-tauri/Cargo.toml` and `src-tauri/tauri.conf.json`. Run `cargo check --manifest-path src-tauri/Cargo.toml` to refresh `Cargo.lock`, then run `npm run check`.

Once the version is on `main` and CI is green, tag the release commit and push that tag. For the current version, use:

```bash
git tag -a v1.0.0 -m "QuotoAI v1.0.0"
git push origin v1.0.0
```

The workflow builds x64 and ARM64 packages for Windows (NSIS), macOS (DMG), and Linux (DEB and AppImage). Once all six builds pass, it uploads the installers, signed updater assets, `latest.json`, and `SHA256SUMS.txt` to a GitHub Release draft. Review the draft and smoke-test the installers before clicking **Publish release**. Publish as a stable release and mark it as the latest release so QuotoAI can discover it on startup.

QuotoAI v1.0.0 introduces the startup update check. Existing installations earlier than v1.0.0 need a one-time manual upgrade. On Windows, macOS, and Linux AppImage, QuotoAI verifies the downloaded update against the embedded public key before installing it. Linux DEB installations open the release page to download the new package. Update signatures are separate from OS code signing. Windows installers lack Authenticode signatures, and macOS packages use ad-hoc signing without notarization.
