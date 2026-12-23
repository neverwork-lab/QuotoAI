<div align="center">

<img src="public/quotoai-badge.png" width="96" alt="QuotoAI icon" />

# QuotoAI

**See every quota. Never hit a wall.**<br/>
**Monitor AI subscription quotas from your desktop without changing client sign-in.**

![Tauri v2](https://img.shields.io/badge/Tauri-v2-24C8DB?logo=tauri&logoColor=white)
![License: MIT](https://img.shields.io/badge/License-MIT-10B981.svg)
![Platform: Windows | macOS | Linux](https://img.shields.io/badge/Platform-Windows%20%7C%20macOS%20%7C%20Linux-64748B)
![Vault: AES-256-GCM](https://img.shields.io/badge/Vault-AES--256--GCM-8B5CF6)
![i18n: EN | 中文](https://img.shields.io/badge/i18n-EN%20%7C%20%E4%B8%AD%E6%96%87-38BDF8)

[**Why QuotoAI?**](#why-quotoai) · [**Features**](#key-features) · [**Providers**](#supported-providers-v01) · [**Build from Source**](#build-from-source) · [**Contributing**](#contributing) · [**Acknowledgements**](#acknowledgements--reference-projects) · [**简体中文**](README.zh-CN.md)

</div>

## Dashboard Preview

See remaining quotas, reset times, and subscription costs across providers in one dashboard. Account names are partially redacted in these screenshots.

![QuotoAI dashboard showing accounts, remaining quotas, and reset times](docs/images/quotoai-dashboard.jpg)

| System Tray Popover | Mini HUD Row Mode (Always-on-Top) |
| :---: | :---: |
| <img src="docs/images/quotoai-tray.jpg" alt="QuotoAI system tray popover" width="380" /> | <img src="docs/images/quotoai-mini.png" alt="QuotoAI mini HUD row mode" width="360" /> |

---

## Why "QuotoAI"?

**QuotoAI** combines **Quota** and **Auto** with **AI**, the services it monitors.

The modern AI developer's biggest workflow killer isn't writing code—it's hitting a sudden *"5-hour limit reached"* wall right in the middle of deep focus. When you use several subscriptions, it is hard to know which account still has room without checking each provider separately.

**QuotoAI** was built from one simple belief: **every quota you pay for should be visible at a glance.** Like a clean dashboard gauge, QuotoAI shows remaining quotas across providers while keeping its authorization separate from the sign-in state of your AI clients.

---

## Key Features

- **Unified Quota Dashboard**: Inspect real-time remaining quota percentages (5-hour, weekly, monthly, and per-model windows) and reset times across all your accounts without switching first. Supports grouped or ungrouped symmetric grid layouts, privacy masking (synced with the tray popover), and an optional summary overview bar.
- **Adaptive Compact & Mini HUD Mode**: Resizing the window smoothly transitions between the full workbench, a compact single-row header layout, and a multi-column mini HUD list with Always-on-Top pinning and expandable per-account drawers.
- **Background Session Keep-Alive**: Proactively refreshes expiring OAuth tokens, persists rotated refresh tokens, and syncs quotas in the background (and on system wake from sleep) even while minimized to the system tray.
- **Quota Trend Charts**: Records local SQLite quota snapshots on refresh and renders interactive time-range trend curves with suspected reset markers and toggleable legend series (persisted per provider).
- **Customizable System Tray Popover**: Configure scope (`All accounts` / `In use only`), grouped or ungrouped layout, progress styles (ring / bar / percentage), visible providers and quota windows, and outside-click dismiss.
- **Independent Authorization & One-Click Switching**: Save provider authorization in QuotoAI's encrypted vault and switch Codex / Antigravity desktop accounts when needed without losing track of other accounts.
- **Subscription Ledger & Desktop Preferences**: Track plan tiers, currency, billing cycle, renewal dates, estimated monthly spend, OS-native launch at startup, close behavior (minimize to tray or quit), and in-app signed updates.
- **Local-First Encrypted Vault (`~/.quotoai`)**: 100% local with zero telemetry. Metadata lives in `~/.quotoai/accounts.json`, while OAuth tokens are encrypted with **AES-256-GCM** in `~/.quotoai/vault.enc` using a master key stored in the OS credential store when available. See [Security Policy](SECURITY.md) for the local key file fallback.
- **Bilingual UI**: Built-in English and Simplified Chinese (`i18next`) with system-language detection, easy to extend to more languages.

---

## Supported Providers (v0.1)

| Provider | Clients Covered | Quota Windows | Authorization & Import |
|---|---|---|---|
| **OpenAI Codex** | Codex CLI (`~/.codex/auth.json`) & Codex Desktop | 5-hour window, Weekly window, Reset time | OAuth PKCE / Local credential import |
| **Google Antigravity** | Antigravity IDE & `agy` CLI | Per-model group quotas (Gemini Pro, Gemini Flash, etc.) | Browser OAuth (configuration required) or OS keyring import |
| **Claude Code** | Claude Code CLI & Claude Desktop | 5-hour window, Weekly window | Local credentials import (real-client quota validation pending) |
| **Grok Build (Cursor)** | Formerly Cursor IDE, now Grok Build | Fast requests & Monthly quota | Browser sign-in / optional local session import |
| **GitHub Copilot** | GitHub Copilot CLI / IDE | Premium requests & Completions | Local hosts import / GitHub Device Flow (real-client quota validation pending) |
| **Meta Muse** | Development demo | — | — |

---

## Tech Stack

- **Desktop Shell & Backend**: [Tauri v2](https://v2.tauri.app/) (Rust)
- **Frontend**: [React 19](https://react.dev/), [TypeScript](https://www.typescriptlang.org/), [Vite](https://vite.dev/)
- **i18n & Icons**: [i18next](https://www.i18next.com/) + `react-i18next`, [Lucide](https://lucide.dev/)
- **Cross-Platform Targets**: Windows (`.exe` / `.msi`), macOS (`.dmg` universal/arm64/x64), Linux (`.AppImage` / `.deb`)

---

## Build from Source

### Prerequisites

- **Node.js** 22.13+ (22.x) recommended, or 20.19+ (20.x) or 24+ with **npm** 10+
- **Rust** (latest stable via [rustup](https://rustup.rs/)) with `rustfmt`
- **Tauri v2 system prerequisites**: [Tauri Prerequisites Guide](https://v2.tauri.app/start/prerequisites/)
- **Debian / Ubuntu**: Install `libdbus-1-dev` for the Linux credential store in addition to Tauri's prerequisites.

### Development

```bash
git clone https://github.com/neverwork-lab/QuotoAI.git quotoai
cd quotoai
npm ci
npm run c          # Interactive bilingual dev console
# or directly:
npm run tauri dev
```

### Production Build

```bash
npm run build
npm run tauri build
```

Installers and bundles will be generated under `src-tauri/target/release/bundle/`.

Maintainers can build Windows, macOS, and Linux installers for x64 and ARM64 from GitHub Actions. See the [desktop release workflow](CONTRIBUTING.md#desktop-releases).

Starting with v1.0.0, QuotoAI checks [GitHub Releases](https://github.com/neverwork-lab/QuotoAI/releases/latest) on startup and offers signed in-app updates for Windows (NSIS), macOS, and Linux (AppImage). Click the version next to QuotoAI in the app to check manually or reopen the update notice. For DEB installs or versions earlier than v1.0.0, download the installer from the release page.

---

## Contributing

Contributions are welcome! Please read [CONTRIBUTING.md](CONTRIBUTING.md) and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) before opening a pull request.

Run `npm run check` before pushing. GitHub Actions verifies the project on Windows, macOS, and Linux.

- Branching: `main` is the primary branch. Use `feat/<name>`, `fix/<name>`, or `docs/<name>`.
- Commits: Follow [Conventional Commits](https://www.conventionalcommits.org/).
- Security: Never commit tokens, credentials, or personal account data. See [SECURITY.md](SECURITY.md).

---

## Acknowledgements & Reference Projects

QuotoAI is inspired by and pays tribute to the pioneering open-source work in the AI account-switching community:

- **[OrbitSwitch](https://github.com/shengyy/orbitswitch)** (MIT License) — Clean Tauri + Rust architecture for Antigravity, Codex, and Claude quota inspection, transactional switching, and OS keychain integration.
- **[ccswap](https://github.com/errhythm/ccswap)** (MIT License) — Lightweight CLI-first multi-account switching and JSON automation patterns.
- **[CodexSwitch](https://github.com/qiyadeng/CodexSwitch)** — Multi-platform AI IDE/CLI account management and multi-instance workflow inspiration.
- **[Piaz Switch](https://github.com/Benpiaz/piaz-switch)** — Smart account recommendation, pace tracking, and tray UX inspiration.
- **[CodexControl](https://github.com/ademisler/codexcontrol)** — Dedicated Codex 5-hour & weekly quota tracking inspiration.

*Note: QuotoAI is an independent open-source project and is not affiliated with OpenAI, Google, Anthropic, Cursor, GitHub, or Meta.*

---

## License

[MIT](LICENSE)
