# AI Accounts Manager

English | [简体中文](README.zh-CN.md)

**A cross-platform desktop & system-tray manager for multiple AI subscription accounts (Codex, Google AI Plus / Antigravity, etc.) — inspect real-time remaining quotas, reset times, and switch accounts in one click.**

> [!NOTE]
> This project is currently in active initial architecture & development. Contributions, ideas, and feedback are welcome!

---

## Why AI Accounts Manager?

If you use multiple AI coding subscriptions (for example, 3–4 ChatGPT/Codex accounts and 3–4 Google AI Plus / Antigravity accounts), hitting a 5-hour or weekly quota limit breaks your flow:
- You have to remember which account still has quota and when exhausted accounts reset.
- Switching manually means signing out, re-authenticating, or hunting for credential files.
- There is no single place to track subscription tiers, renewal dates, and real-time usage across providers.

**AI Accounts Manager** solves this from first principles:
- **Unified Quota Dashboard**: Inspect real-time remaining quota percentages (5-hour, weekly, and per-model windows) and exact reset times across all your accounts without switching first.
- **One-Click Safe Switching**: Atomically back up the active session, swap credentials cleanly, verify identity, and automatically roll back if anything fails.
- **Smart Account Recommendation**: Automatically highlights or recommends the best available account (highest remaining quota or soonest-to-reset weekly pool).
- **System Tray First**: Lives quietly in your Windows system tray, macOS menu bar, or Linux app indicator — click the tray icon to check quotas and switch in seconds.
- **Subscription Ledger**: Track plan types, renewal dates, and costs locally.
- **Privacy & Security First**: 100% local. No telemetry, no cloud sync servers. Credentials are encrypted locally and backed by your OS credential store (Windows Credential Manager, macOS Keychain, Linux Secret Service).
- **Bilingual & Extensible**: Built with `i18next` (English & Simplified Chinese out of the box, easy to add more locales) and a modular provider trait architecture.

---

## Supported Providers (v0.1)

| Provider | Clients Covered | Quota Windows | Switching & Auth Mechanism |
|---|---|---|---|
| **OpenAI Codex** | Codex CLI (`~/.codex/auth.json`) & Codex Desktop | 5-hour window, Weekly window, Reset time | OAuth PKCE / Device Code / Local import + atomic swap & verification |
| **Google Antigravity** | Antigravity IDE & `agy` CLI | Per-model group quotas (Gemini Pro, Gemini Flash, etc.) | Google OAuth loopback / OS keyring + `state.vscdb` transaction |
| **Claude Code** | Claude Code CLI & Claude Desktop | 5-hour window, Weekly window | Local credentials / OAuth + atomic swap & verification |
| **Cursor** | Cursor IDE | Fast requests & Monthly quota | Local `state.vscdb` import + SQLite transactional swap |
| **GitHub Copilot** | GitHub Copilot CLI / IDE | Premium requests & Completions | GitHub OAuth Device Code Flow + local hosts/apps swap |
| **Meta Muse** | Muse Code CLI & Muse Spark | 5-hour rolling window & Weekly tokens | Local session import / OAuth + atomic swap |

---

## Tech Stack

- **Desktop Shell & Backend**: [Tauri v2](https://v2.tauri.app/) (Rust)
- **Frontend**: [React 19](https://react.dev/), [TypeScript](https://www.typescriptlang.org/), [Vite](https://vite.dev/)
- **State & i18n**: [Zustand](https://zustand-demo.pmnd.rs/), [i18next](https://www.i18next.com/) + `react-i18next`
- **Icons**: [Lucide](https://lucide.dev/)
- **Cross-Platform Targets**: Windows (`.exe` / `.msi`), macOS (`.dmg` universal/arm64/x64), Linux (`.AppImage` / `.deb`)

---

## Build from Source

### Prerequisites

- **Node.js** 20+ & **npm** 10+
- **Rust** (latest stable via [rustup](https://rustup.rs/))
- **Tauri v2 system prerequisites**: [Tauri Prerequisites Guide](https://v2.tauri.app/start/prerequisites/) (MSVC + WebView2 on Windows; Xcode CLT on macOS; `libwebkit2gtk-4.1-dev`, `libayatana-appindicator3-dev`, etc. on Linux)

### Development

```bash
git clone https://github.com/your-username/ai-accounts-manager.git
cd ai-accounts-manager
npm install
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

We welcome contributions! Please read [CONTRIBUTING.md](CONTRIBUTING.md) and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) before opening a pull request.

- Branching: `main` is the primary branch. Use `feat/<name>`, `fix/<name>`, or `docs/<name>`.
- Commits: Follow [Conventional Commits](https://www.conventionalcommits.org/).
- Security: Never commit tokens, credentials, or personal account data. See [SECURITY.md](SECURITY.md) for vulnerability reporting.

---

## Acknowledgements & Reference Projects

This project is inspired by and pays tribute to the pioneering open-source work in the AI account-switching community:

- **[OrbitSwitch](https://github.com/shengyy/orbitswitch)** (MIT License) — Clean Tauri + Rust architecture for Antigravity, Codex, and Claude quota inspection, transactional switching, and OS keychain integration.
- **[ccswap](https://github.com/errhythm/ccswap)** (MIT License) — Lightweight CLI-first multi-account switching and JSON automation patterns.
- **[CodexSwitch](https://github.com/qiyadeng/CodexSwitch)** — Multi-platform AI IDE/CLI account management and multi-instance workflow inspiration.
- **[Piaz Switch](https://github.com/Benpiaz/piaz-switch)** — Smart account recommendation, pace tracking, and tray UX inspiration.
- **[CodexControl](https://github.com/ademisler/codexcontrol)** — Dedicated Codex 5-hour & weekly quota tracking inspiration.

*Note: AI Accounts Manager is an independent open-source project and is not affiliated with OpenAI, Google, or Anthropic.*

---

## License

[MIT](LICENSE)
