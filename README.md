<div align="center">

<img src="src-tauri/icons/128x128@2x.png" width="96" alt="QuotoAI icon" />

# QuotoAI

**See every quota. Never hit a wall.**<br/>
**Switch between your Codex, Antigravity, Claude Code, Cursor, GitHub Copilot, and Meta Muse accounts in one click — and monitor real-time remaining quotas from your desktop or system tray.**

![Tauri v2](https://img.shields.io/badge/Tauri-v2-24C8DB?logo=tauri&logoColor=white)
![License: MIT](https://img.shields.io/badge/License-MIT-10B981.svg)
![Platform: Windows | macOS | Linux](https://img.shields.io/badge/Platform-Windows%20%7C%20macOS%20%7C%20Linux-64748B)
![Vault: AES-256-GCM](https://img.shields.io/badge/Vault-AES--256--GCM-8B5CF6)
![i18n: EN | 中文](https://img.shields.io/badge/i18n-EN%20%7C%20%E4%B8%AD%E6%96%87-38BDF8)

[**Brand Story**](#brand-story-why-quotoai) · [**Features**](#key-features) · [**Providers**](#supported-providers-v01) · [**Build from Source**](#build-from-source) · [**Contributing**](#contributing) · [**Acknowledgements**](#acknowledgements--reference-projects) · [**简体中文**](README.zh-CN.md)

</div>

---

## Brand Story: Why "QuotoAI"?

**QuotoAI** (`/ˈkwoʊ.toʊ/`) blends **Quota** and **Auto**.

The modern AI developer's biggest workflow killer isn't writing code—it's hitting a sudden *"5-hour limit reached"* wall right in the middle of deep focus. Even when you pay for 3–4 subscriptions, switching manually means guessing which account still has room, signing out, re-authenticating, and hoping nothing breaks.

**QuotoAI** was built from one simple belief: **every quota you pay for should be visible at a glance, and switching accounts should be as effortless as shifting gears.** Like a clean dashboard gauge, QuotoAI shows your real-time remaining quotas across all providers and swaps credentials atomically—with automatic rollback—so your creative flow never stalls.

---

## Key Features

- **Unified Quota Dashboard**: Inspect real-time remaining quota percentages (5-hour, weekly, monthly, and per-model windows) and reset times across all your accounts without switching first.
- **One-Click Transactional Switching**: Atomically backs up your active session, writes the target credentials, verifies identity, and rolls back automatically if anything fails.
- **Smart Account Recommendation**: When an active account runs out, QuotoAI highlights the best available account in the same provider pool for one-click handoff.
- **System Tray First**: Minimizes cleanly to the Windows system tray, macOS menu bar, or Linux app indicator.
- **Subscription Ledger**: Track plan tiers (preset enums + custom fallback), currency, billing cycle, renewal dates, and estimated monthly spend.
- **Local-First Encrypted Vault (`~/.quotoai`)**: 100% local with zero telemetry. Metadata lives in `~/.quotoai/accounts.json`, while OAuth tokens are encrypted with **AES-256-GCM** in `~/.quotoai/vault.enc` using a master key managed by your OS credential store (Windows Credential Manager / macOS Keychain / Linux Secret Service).
- **Bilingual UI**: Built-in English and Simplified Chinese (`i18next`), easy to extend to more languages.

---

## Supported Providers (v0.1)

| Provider | Clients Covered | Quota Windows | Switching & Auth Mechanism |
|---|---|---|---|
| **OpenAI Codex** | Codex CLI (`~/.codex/auth.json`) & Codex Desktop | 5-hour window, Weekly window, Reset time | OAuth PKCE / Local import + atomic swap & verification |
| **Google Antigravity** | Antigravity IDE & `agy` CLI | Per-model group quotas (Gemini Pro, Gemini Flash, etc.) | OS keyring import + transactional swap |
| **Claude Code** | Claude Code CLI & Claude Desktop | 5-hour window, Weekly window | Local credentials import + atomic swap & verification |
| **Cursor** | Cursor IDE | Fast requests & Monthly quota | Local `state.vscdb` import + SQLite transactional swap |
| **GitHub Copilot** | GitHub Copilot CLI / IDE | Premium requests & Completions | GitHub OAuth Device Code Flow + local hosts swap |
| **Meta Muse** | Muse Code CLI & Muse Spark | 5-hour rolling window & Weekly tokens | Local session import + atomic swap |

---

## Tech Stack

- **Desktop Shell & Backend**: [Tauri v2](https://v2.tauri.app/) (Rust)
- **Frontend**: [React 19](https://react.dev/), [TypeScript](https://www.typescriptlang.org/), [Vite](https://vite.dev/)
- **i18n & Icons**: [i18next](https://www.i18next.com/) + `react-i18next`, [Lucide](https://lucide.dev/)
- **Cross-Platform Targets**: Windows (`.exe` / `.msi`), macOS (`.dmg` universal/arm64/x64), Linux (`.AppImage` / `.deb`)

---

## Build from Source

### Prerequisites

- **Node.js** 20+ & **npm** 10+
- **Rust** (latest stable via [rustup](https://rustup.rs/))
- **Tauri v2 system prerequisites**: [Tauri Prerequisites Guide](https://v2.tauri.app/start/prerequisites/)

### Development

```bash
git clone https://github.com/your-username/quotoai.git
cd quotoai
npm install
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

---

## Contributing

Contributions are welcome! Please read [CONTRIBUTING.md](CONTRIBUTING.md) and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) before opening a pull request.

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
