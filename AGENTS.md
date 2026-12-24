# Repository Rules for AI Agents & Contributors

> **MANDATORY**: Every AI coding agent (Antigravity, Claude Code, Codex, Cursor, Copilot, etc.) and human contributor MUST follow the rules below without exception.

## 1. Iron Rule: Homepage Card Theme Isolation (强制铁律)

**NEVER overwrite, redesign, or break existing homepage account card styles in place.**

Whenever anyone (human or AI) wants to change, redesign, or improve the visual style or layout of homepage account cards (`AccountCard`, `QuotaRow`, `accounts.scss`):

1. **Ask / Confirm First — Mandatory Gate**:
   - Before editing any card visual or layout code, you **MUST** explicitly confirm with the user:
     - **Option A — Create a new card theme** (recommended for any visual redesign or new aesthetic), OR
     - **Option B — Maintain a specific existing theme** (explicitly name which theme: e.g., `modern` or `classic`).
   - Do **NOT** silently alter existing themes because you think they "look better" another way.
2. **Theme-Based Architecture Only**:
   - All new card styles MUST be implemented as an isolated entry in `CARD_THEMES` (`src/dashboard/cardAppearance.ts`).
   - Scope all theme-specific CSS strictly under `.account-card.account-card--<theme>` (or dedicated classes) so that modifying or adding one theme has **zero side effects** on any other theme.
   - Register the new theme in **Settings → Cards → Theme** (`src/components/SettingsPage.tsx`) with live `<AccountCard preview />` preview and i18n labels in both `zh-CN` and `en` (`src/i18n/index.ts`), and persist the selection via `cardAppearance.theme`.
3. **Scoped Maintenance**:
   - When maintaining a single specified theme (e.g., fixing a bug in `classic` or tweaking spacing in `modern`), keep all changes strictly isolated to that theme's rendering branch and CSS scope. Never leak styles across themes.

## 2. General Engineering Standards

- Follow all guidelines in [CONTRIBUTING.md](CONTRIBUTING.md) (i18n sync, zero credential leakage, cross-platform paths, `npm run check` before pushing).
