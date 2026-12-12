<div align="center">

<img src="src-tauri/icons/128x128@2x.png" width="96" alt="QuotoAI 图标" />

# QuotoAI

**看清每一份额度，创作永不撞墙。**<br/>
**一键查看并切换你的 Codex、Antigravity、Claude Code、Cursor、GitHub Copilot 与 Meta Muse 多订阅账号，桌面与系统托盘实时掌控剩余额度。**

![Tauri v2](https://img.shields.io/badge/Tauri-v2-24C8DB?logo=tauri&logoColor=white)
![开源协议: MIT](https://img.shields.io/badge/License-MIT-10B981.svg)
![支持平台: Windows | macOS | Linux](https://img.shields.io/badge/Platform-Windows%20%7C%20macOS%20%7C%20Linux-64748B)
![加密保险库: AES-256-GCM](https://img.shields.io/badge/Vault-AES--256--GCM-8B5CF6)
![多语言: 中文 | EN](https://img.shields.io/badge/i18n-%E4%B8%AD%E6%96%87%20%7C%20EN-38BDF8)

[**品牌故事**](#品牌故事为什么叫-quotoai) · [**核心特性**](#核心特性) · [**支持平台**](#支持的平台v01) · [**源码构建**](#从源码构建) · [**参与贡献**](#参与贡献) · [**致敬项目**](#致敬与参考开源项目) · [**English**](README.md)

</div>

---

## 品牌故事：为什么叫 QuotoAI？

**QuotoAI**（读作 */ˈkwoʊ.toʊ/*）由 **Quota（配额）** 与 **Auto（自动流转）** 融合而成。

在 AI 编程时代，最打断心流的往往不是写不出代码，而是正写到兴头上突然弹出“已达到 5 小时限额”。即便你同时订阅了三四个账号，手动切换也意味着反复猜测哪个还有额度、退出登录、重新授权，还要担心破坏本地状态。

**QuotoAI** 诞生于一个朴素的信念：**把每一份已付费的额度看得明明白白，让切号像汽车换挡一样自然顺滑。** 就像仪表盘上的油量表，QuotoAI 在系统托盘与宽屏工作台里实时呈现各平台剩余配额，在额度见底时一键原子切换（失败自动回滚），让你的创作心流永不撞墙。

---

## 核心特性

- **统一配额仪表盘**：无需切换账号，直接查看各账号实时剩余额度（5 小时窗口、每周额度、月度配额、分模型组额度）与准确恢复时间。
- **一键事务型安全切换**：切换前自动备份当前登录态、原子化写入目标凭证、校验身份，并在任何异常时自动回滚。
- **智能账号推荐**：当前活跃账号主额度耗尽时，自动推荐同平台剩余最充裕的账号一键接管。
- **系统托盘常驻**：关闭窗口自动最小化到系统托盘（Windows 托盘 / macOS 菜单栏 / Linux 托盘），随时呼出查看并切号。
- **订阅成本台账**：支持「预设枚举 + 自定义兜底」记录订阅方案、币种、计费周期与到期日期，自动汇总月均成本。
- **本地加密保险库（`~/.quotoai`）**：100% 本地运行、零遥测。元数据存于 `~/.quotoai/accounts.json`，敏感 OAuth 凭证采用 **AES-256-GCM** 加密存入 `~/.quotoai/vault.enc`，主密钥托管在系统原生凭据库（Windows 凭据管理器 / macOS Keychain / Linux Secret Service）。
- **双语国际化**：内置简体中文与英文（`i18next`），结构清晰易于扩展更多语种。

---

## 支持的平台（v0.1）

| 平台 | 覆盖客户端 | 额度维度 | 授权与切换机制 |
|---|---|---|---|
| **OpenAI Codex** | Codex CLI (`~/.codex/auth.json`) 与 Codex Desktop | 5 小时窗口、每周额度、恢复时间 | OAuth PKCE / 本地导入 + 原子化凭证替换与校验 |
| **Google Antigravity** | Antigravity IDE 与 `agy` CLI | 分模型组额度（Gemini Pro / Flash 等） | 系统钥匙串导入 + 事务型切换 |
| **Claude Code** | Claude Code CLI 与 Claude Desktop | 5 小时窗口、每周额度 | 本地凭证导入 + 原子化替换与校验 |
| **Cursor** | Cursor IDE | 快速请求与月度额度 | `state.vscdb` 凭证导入 + SQLite 事务切换 |
| **GitHub Copilot** | GitHub Copilot CLI / IDE | 高级请求与补全额度 | GitHub OAuth 设备码授权 + 本地配置原子替换 |
| **Meta Muse** | Muse Code CLI 与 Muse Spark | 5 小时滚动窗口与每周 Token | 本地会话导入 + 原子化替换 |

---

## 技术栈

- **桌面外壳与后端**：[Tauri v2](https://v2.tauri.app/) (Rust)
- **前端界面**：[React 19](https://react.dev/)、[TypeScript](https://www.typescriptlang.org/)、[Vite](https://vite.dev/)
- **国际化与图标**：[i18next](https://www.i18next.com/) + `react-i18next`、[Lucide](https://lucide.dev/)
- **跨平台打包**：Windows (`.exe` / `.msi`)、macOS (`.dmg`)、Linux (`.AppImage` / `.deb`)

---

## 从源码构建

### 环境依赖

- **Node.js** 20+ 与 **npm** 10+
- **Rust**（通过 [rustup](https://rustup.rs/) 安装最新稳定版）
- **Tauri v2 系统依赖**：参考 [Tauri 官方环境指南](https://v2.tauri.app/start/prerequisites/)

### 本地开发

```bash
git clone https://github.com/your-username/quotoai.git
cd quotoai
npm install
npm run c          # 启动双语交互式开发控制台
# 或直接运行：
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

QuotoAI 的诞生受到以下优秀开源项目的启发与帮助，在此一并致敬：

- **[OrbitSwitch](https://github.com/shengyy/orbitswitch)**（MIT 协议）—— 提供了极佳的 Tauri + Rust 架构参考，包括 Antigravity / Codex 配额接口、事务型切号回滚与系统钥匙串存储实践。
- **[ccswap](https://github.com/errhythm/ccswap)**（MIT 协议）—— 提供了轻量级 CLI 多账号切换与 JSON 自动化接口的设计启发。
- **[CodexSwitch](https://github.com/qiyadeng/CodexSwitch)** —— 提供了多平台 AI 工具集成与多实例工作流的设计启发。
- **[Piaz Switch](https://github.com/Benpiaz/piaz-switch)** —— 提供了智能推荐切号、额度消耗速率与托盘交互体验的灵感。
- **[CodexControl](https://github.com/ademisler/codexcontrol)** —— 提供了 Codex 5 小时与每周额度展示的参考灵感。

*声明：QuotoAI 为独立开源项目，与 OpenAI、Google、Anthropic、Cursor、GitHub 或 Meta 无任何官方关联。*

---

## 开源协议

[MIT](LICENSE)
