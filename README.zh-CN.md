<div align="center">

<img src="public/quotoai-badge.png" width="96" alt="QuotoAI 图标" />

# QuotoAI

**看清每一份额度，创作永不撞墙。**<br/>
**在桌面查看多个 AI 订阅额度，不修改客户端登录状态。**

![Tauri v2](https://img.shields.io/badge/Tauri-v2-24C8DB?logo=tauri&logoColor=white)
![开源协议: MIT](https://img.shields.io/badge/License-MIT-10B981.svg)
![支持平台: Windows | macOS | Linux](https://img.shields.io/badge/Platform-Windows%20%7C%20macOS%20%7C%20Linux-64748B)
![加密保险库: AES-256-GCM](https://img.shields.io/badge/Vault-AES--256--GCM-8B5CF6)
![多语言: 中文 | EN](https://img.shields.io/badge/i18n-%E4%B8%AD%E6%96%87%20%7C%20EN-38BDF8)

[**为什么叫 QuotoAI？**](#为什么叫-quotoai) · [**核心特性**](#核心特性) · [**支持平台**](#支持的平台v01) · [**源码构建**](#从源码构建) · [**参与贡献**](#参与贡献) · [**致敬项目**](#致敬与参考开源项目) · [**English**](README.md)

</div>

## 界面预览

在一个仪表盘中查看各平台账号的剩余额度、恢复时间与订阅成本。截图中的账号名称已做部分遮挡。

![QuotoAI 仪表盘：多平台账号、剩余额度与恢复时间](docs/images/quotoai-dashboard.jpg)

| 系统托盘浮窗 | 小窗口迷你盯盘模式（支持置顶） |
| :---: | :---: |
| <img src="docs/images/quotoai-tray.jpg" alt="QuotoAI 系统托盘浮窗" width="380" /> | <img src="docs/images/quotoai-mini.png" alt="QuotoAI 小窗口迷你盯盘模式" width="360" /> |

---

## 为什么叫 QuotoAI？

**QuotoAI** 取自 **Quota（配额）**、**Auto（自动）** 和 **AI**，对应应用自动监控 AI 服务配额的用途。

在 AI 编程时代，最打断心流的往往不是写不出代码，而是正写到兴头上突然弹出“已达到 5 小时限额”。同时使用多个订阅账号时，逐个平台查看剩余额度很不方便。

**QuotoAI** 诞生于一个朴素的信念：**把每一份已付费的额度看得明明白白。** 就像仪表盘上的油量表，QuotoAI 在系统托盘与工作台里呈现各平台剩余配额，并将授权独立保存在 QuotoAI 的加密保险库中，不写入 AI 客户端的登录凭据。

---

## 核心特性

- **统一配额仪表盘**：无需切换账号，直接查看各账号实时剩余额度（5 小时窗口、每周额度、月度配额、分模型组额度）与准确恢复时间；支持分组 / 不分组对称网格视图、隐私脱敏开关（主窗口与托盘浮窗同步隐藏账号名）以及可选的汇总信息栏。
- **自适应小窗与迷你盯盘模式**：窗口缩窄或变矮时自动切换为紧凑单行顶栏与高密度迷你盯盘列表，支持窗口置顶（Always on Top）、悬停快捷切号以及点击展开详情抽屉。
- **后台登录保活**：即使主窗口最小化到系统托盘，Rust 后台调度器也会定期主动续期即将过期的 OAuth 凭证、保存轮换后的刷新令牌并同步额度，并在系统休眠唤醒后自动检查。
- **额度趋势统计**：每次刷新自动记录本地 SQLite 快照，支持多时间范围查看剩余百分比走势、疑似重置虚线标记，并可点击图例隐藏/显示特定曲线（按供应商记忆持久化）。
- **可定制系统托盘浮窗**：支持配置展示范围（全部账号 / 仅使用中）、分组或不分组布局、圆环/长条/纯百分比样式、各供应商额度项过滤，以及点击浮窗外自动收起。
- **独立授权与一键切号**：授权凭证独立保存于本地加密保险库，支持 Codex 与 Antigravity 桌面客户端一键切号与客户端唤起。
- **订阅成本台账与应用偏好**：记录订阅方案、币种、计费周期与到期日期，自动汇总月均成本；支持开机启动、点击关闭行为（缩小到托盘 / 退出应用）以及应用内验签更新。
- **本地加密保险库（`~/.quotoai`）**：100% 本地运行、零遥测。元数据存于 `~/.quotoai/accounts.json`，敏感 OAuth 凭证采用 **AES-256-GCM** 加密存入 `~/.quotoai/vault.enc`，主密钥优先使用系统凭据库，本地密钥文件的使用条件见 [安全策略](SECURITY.md)。
- **双语国际化**：内置简体中文与英文（`i18next`），支持跟随系统语言或手动切换。

---

## 支持的平台（v0.1）

| 平台 | 覆盖客户端 | 额度维度 | 授权与导入方式 |
|---|---|---|---|
| **OpenAI Codex** | Codex CLI (`~/.codex/auth.json`) 与 Codex Desktop | 5 小时窗口、每周额度、恢复时间 | OAuth PKCE / 本地凭证导入 |
| **Google Antigravity** | Antigravity IDE 与 `agy` CLI | 分模型组额度（Gemini Pro / Flash 等） | 浏览器授权（需配置 OAuth）或系统钥匙串导入 |
| **Claude Code** | Claude Code CLI 与 Claude Desktop | 5 小时窗口、每周额度 | 本地凭证导入（额度待真机验证） |
| **Grok Build (Cursor)** | 原 Cursor IDE，现 Grok Build | 快速请求与月度额度 | 浏览器登录授权 / 可选导入本机会话 |
| **GitHub Copilot** | GitHub Copilot CLI / IDE | 高级请求与补全额度 | 本地配置导入 / GitHub 设备码授权（额度待真机验证） |
| **Meta Muse** | 开发演示 | — | — |

---

## 技术栈

- **桌面外壳与后端**：[Tauri v2](https://v2.tauri.app/) (Rust)
- **前端界面**：[React 19](https://react.dev/)、[TypeScript](https://www.typescriptlang.org/)、[Vite](https://vite.dev/)
- **国际化与图标**：[i18next](https://www.i18next.com/) + `react-i18next`、[Lucide](https://lucide.dev/)
- **跨平台打包**：Windows (`.exe` / `.msi`)、macOS (`.dmg`)、Linux (`.AppImage` / `.deb`)

---

## 从源码构建

### 环境依赖

- 推荐 **Node.js** 22.13+（22.x），也支持 20.19+（20.x）及 24+，使用 **npm** 10+
- **Rust**（通过 [rustup](https://rustup.rs/) 安装最新稳定版）及 `rustfmt`
- **Tauri v2 系统依赖**：参考 [Tauri 官方环境指南](https://v2.tauri.app/start/prerequisites/)
- **Debian / Ubuntu**：除 Tauri 的环境依赖外，系统凭据库还需要 `libdbus-1-dev`。

### 本地开发

```bash
git clone https://github.com/neverwork-lab/QuotoAI.git quotoai
cd quotoai
npm ci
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

维护者推送 `vX.Y.Z` 标签后，GitHub Actions 会构建 Windows、macOS、Linux 的 x64 和 ARM64 安装包，并上传到 Release 草稿。正式公开前可下载试装。发布步骤见 [CONTRIBUTING.md](CONTRIBUTING.md#desktop-releases)。

从 v1.0.0 起，QuotoAI 会在启动时通过 [GitHub Releases](https://github.com/neverwork-lab/QuotoAI/releases/latest) 检查更新。点击窗口内 QuotoAI 旁的版本号，可以手动检查或重新打开更新提示。Windows（NSIS）、macOS 和 Linux（AppImage）支持应用内验签升级。DEB 安装及 v1.0.0 以前的版本可从 Release 页面下载安装包。

---

## 参与贡献

欢迎参与开源贡献！提交 PR 前请阅读 [CONTRIBUTING.md](CONTRIBUTING.md) 与 [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)。

推送前运行 `npm run check`。GitHub Actions 会在 Windows、macOS 和 Linux 上验证项目。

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
