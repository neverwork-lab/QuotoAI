# AI Accounts Manager

[English](README.md) | 简体中文

**跨平台 AI 订阅多账号管理与额度监控桌面客户端（支持 Codex、Google AI Plus / Antigravity 等）—— 一键查看各账号实时剩余额度、恢复时间，并安全切换账号。**

> [!NOTE]
> 本项目目前处于初始架构设计与核心开发阶段，欢迎提出建议与参与贡献！

---

## 为什么做 AI Accounts Manager？

当你同时拥有多个 AI 编程订阅账号（例如 3–4 个 ChatGPT/Codex 账号、3–4 个 Google AI Plus / Antigravity 账号）时，每次限额耗尽都会打断工作流：
- 你很难记住哪个账号还有多少额度、耗尽的账号几点恢复。
- 手动切换需要反复退出登录、重新授权，或手动替换本地凭证文件。
- 缺少一个统一的本地面板来记录各账号的订阅类型、到期时间与续费成本。

**AI Accounts Manager** 从第一性原理出发解决这些问题：
- **统一额度看板**：无需切换账号，直接查询各账号的实时剩余额度（5 小时窗口、每周额度、分模型组额度）与准确恢复时间。
- **一键安全切换**：切换前自动备份当前登录态、原子化写入目标凭证、校验身份，并在失败时自动回滚。
- **智能账号推荐**：当前账号额度耗尽时，自动推荐剩余额度最充裕或最先重置的可用账号。
- **系统托盘常驻**：常驻 Windows 系统托盘 / macOS 菜单栏 / Linux 托盘，点击图标即可快速查看额度并切号。
- **订阅台账管理**：本地记录各账号订阅类型、到期时间与续费成本。
- **本地隐私优先**：100% 本地运行，无任何遥测或云端中转服务器；凭证使用本地加密与系统凭证库（Windows 凭据管理器 / macOS Keychain / Linux Secret Service）保护。
- **多语言与可扩展架构**：内置 `i18next` 国际化（默认支持英文与简体中文），后端采用模块化 Provider Trait 架构，方便扩展更多 AI 平台。

---

## 支持的平台（v0.1）

| 平台 | 覆盖客户端 | 额度维度 | 授权与切换机制 |
|---|---|---|---|
| **OpenAI Codex** | Codex CLI (`~/.codex/auth.json`) 与 Codex Desktop | 5 小时窗口、每周额度、恢复时间 | OAuth PKCE / 设备码 / 本地导入 + 原子化凭证替换与校验 |
| **Google Antigravity** | Antigravity IDE 与 `agy` CLI | 分模型组额度（Gemini Pro / Flash 等） | Google OAuth 回调 / 系统钥匙串 + `state.vscdb` 事务切换 |
| **Claude Code** | Claude Code CLI 与 Claude Desktop | 5 小时窗口、每周额度 | 本地凭证导入 / OAuth + 原子化替换与校验 |
| **Cursor** | Cursor IDE | 快速请求与月度额度 | `state.vscdb` 凭证导入 + SQLite 事务切换 |
| **GitHub Copilot** | GitHub Copilot CLI / IDE | 高级请求与补全额度 | GitHub OAuth 设备码授权 + 本地配置原子替换 |
| **Meta Muse** | Muse Code CLI 与 Muse Spark | 5 小时滚动窗口与每周 Token | 本地会话导入 / OAuth + 原子化替换 |

---

## 技术栈

- **桌面外壳与后端**：[Tauri v2](https://v2.tauri.app/) (Rust)
- **前端界面**：[React 19](https://react.dev/)、[TypeScript](https://www.typescriptlang.org/)、[Vite](https://vite.dev/)
- **状态管理与国际化**：[Zustand](https://zustand-demo.pmnd.rs/)、[i18next](https://www.i18next.com/) + `react-i18next`
- **图标库**：[Lucide](https://lucide.dev/)
- **跨平台打包**：Windows (`.exe` / `.msi`)、macOS (`.dmg`)、Linux (`.AppImage` / `.deb`)

---

## 从源码构建

### 环境依赖

- **Node.js** 20+ 与 **npm** 10+
- **Rust**（通过 [rustup](https://rustup.rs/) 安装最新稳定版）
- **Tauri v2 系统依赖**：参考 [Tauri 官方环境指南](https://v2.tauri.app/start/prerequisites/)（Windows 需 MSVC 与 WebView2；macOS 需 Xcode CLT；Linux 需 `libwebkit2gtk-4.1-dev`、`libayatana-appindicator3-dev` 等）

### 本地开发

```bash
git clone https://github.com/your-username/ai-accounts-manager.git
cd ai-accounts-manager
npm install
npm run tauri dev
```

### 生产构建

```bash
npm run build
npm run tauri build
```

打包产物位于 `src-tauri/target/release/bundle/`。

---

## 参与贡献

欢迎参与开源贡献！提交 PR 前请阅读 [CONTRIBUTING.md](CONTRIBUTING.md) 与 [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)。

- 分支规范：`main` 为主分支，开发请使用 `feat/<名称>`、`fix/<名称>`、`docs/<名称>`。
- 提交规范：遵循 [Conventional Commits](https://www.conventionalcommits.org/)。
- 安全红线：严禁提交任何真实 Token、凭证或个人账号数据；漏洞上报请见 [SECURITY.md](SECURITY.md)。

---

## 致敬与参考开源项目

本项目的诞生受到以下优秀开源项目的启发与帮助，在此一并致敬：

- **[OrbitSwitch](https://github.com/shengyy/orbitswitch)**（MIT 协议）—— 提供了极佳的 Tauri + Rust 架构参考，包括 Antigravity / Codex 配额接口、事务型切号回滚与系统钥匙串存储实践。
- **[ccswap](https://github.com/errhythm/ccswap)**（MIT 协议）—— 提供了轻量级 CLI 多账号切换与 JSON 自动化接口的设计启发。
- **[CodexSwitch](https://github.com/qiyadeng/CodexSwitch)** —— 提供了多平台 AI 工具集成与多实例工作流的设计启发。
- **[Piaz Switch](https://github.com/Benpiaz/piaz-switch)** —— 提供了智能推荐切号、额度消耗速率与托盘交互体验的灵感。
- **[CodexControl](https://github.com/ademisler/codexcontrol)** —— 提供了 Codex 5 小时与每周额度展示的参考灵感。

*声明：AI Accounts Manager 为独立开源项目，与 OpenAI、Google 或 Anthropic 无任何官方关联。*

---

## 开源协议

[MIT](LICENSE)
