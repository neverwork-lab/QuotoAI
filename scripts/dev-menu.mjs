#!/usr/bin/env node
/**
 * AI Accounts Manager — Bilingual Interactive Dev Menu
 *
 * Usage: npm run c  |  yarn c  |  npm run menu
 */
import { spawn, spawnSync } from "node:child_process";
import { createInterface } from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const ANSI_RE = /\x1b\[[0-9;]*m/g;

function detectDefaultLang() {
  const envLang = (process.env.LC_ALL || process.env.LANG || "").toLowerCase();
  if (envLang.startsWith("zh")) return "zh-CN";
  if (envLang.startsWith("en")) return "en";
  try {
    const sysLocale = Intl.DateTimeFormat().resolvedOptions().locale.toLowerCase();
    return sysLocale.startsWith("zh") ? "zh-CN" : "en";
  } catch {
    return "zh-CN";
  }
}

let currentLang = detectDefaultLang();

const I18N = {
  "zh-CN": {
    subtitle: "开发控制台 (npm run c / yarn c)",
    promptHint: "输入编号在新窗口执行命令；输入 l 切换中英文，q 或 Ctrl+C 退出",
    selectPrompt: "  请选择 > ",
    invalidOption: "无效选项",
    pressEnter: "按回车继续...",
    launched: "已在新窗口启动",
    langLabel: "中文 / EN",
    sections: {
      dev: { title: "开发", hint: "热更新" },
      build: { title: "构建", hint: "打包产物" },
      tools: { title: "测试与工具", hint: "质检 / 维护" },
    },
    items: {
      "1": { label: "Tauri 桌面开发", desc: "Vite + Tauri 全栈热更新" },
      "2": { label: "Web 前端开发", desc: "仅启动 Vite (:1420)" },
      "3": { label: "Web 构建预览", desc: "本地预览 dist/" },
      "4": { label: "Tauri 完整打包", desc: "生成 exe / dmg / deb 安装包" },
      "5": { label: "Rust Release", desc: "编译优化版独立可执行文件" },
      "6": { label: "前端生产构建", desc: "tsc 类型检查 + vite build" },
      t: { label: "Rust 单元测试", desc: "运行 cargo test 自动化用例" },
      c: { label: "Cargo 快速检查", desc: "cargo check 语法与类型检查" },
      i: { label: "安装前端依赖", desc: "运行 npm install" },
      g: { label: "Git 仓库状态", desc: "查看当前分支与改动" },
      l: { label: "切换语言 (EN)", desc: "Switch menu to English" },
    },
  },
  en: {
    subtitle: "Dev Console (npm run c / yarn c)",
    promptHint: "Enter key to launch in a new window; press l to switch language, q or Ctrl+C to quit",
    selectPrompt: "  Select > ",
    invalidOption: "Invalid option",
    pressEnter: "Press Enter to continue...",
    launched: "Launched in new window",
    langLabel: "EN / 中文",
    sections: {
      dev: { title: "Develop", hint: "Hot Reload" },
      build: { title: "Build", hint: "Artifacts" },
      tools: { title: "Test & Tools", hint: "QA / Maintenance" },
    },
    items: {
      "1": { label: "Tauri Desktop Dev", desc: "Vite + Tauri fullstack dev" },
      "2": { label: "Web Frontend Dev", desc: "Vite dev server (:1420)" },
      "3": { label: "Web Preview", desc: "Preview built dist/" },
      "4": { label: "Tauri Bundle", desc: "Build exe / dmg / deb installer" },
      "5": { label: "Rust Release", desc: "Compile optimized release binary" },
      "6": { label: "Frontend Build", desc: "tsc typecheck + vite build" },
      t: { label: "Rust Unit Tests", desc: "Run cargo test suite" },
      c: { label: "Cargo Check", desc: "Fast Rust compile check" },
      i: { label: "Install Deps", desc: "Run npm install" },
      g: { label: "Git Status", desc: "Show branch & working tree" },
      l: { label: "Language (中文)", desc: "切换菜单为简体中文" },
    },
  },
};

const SECTIONS = [
  {
    key: "dev",
    icon: "🚀",
    color: "32",
    items: [
      { key: "1", cmd: "npm run tauri dev" },
      { key: "2", cmd: "npm run dev" },
      { key: "3", cmd: "npm run preview" },
    ],
  },
  {
    key: "build",
    icon: "🔨",
    color: "33",
    items: [
      { key: "4", cmd: "npm run tauri build" },
      { key: "5", cmd: "cargo build --manifest-path src-tauri/Cargo.toml --release" },
      { key: "6", cmd: "npm run build" },
    ],
  },
  {
    key: "tools",
    icon: "🧰",
    color: "35",
    items: [
      { key: "t", cmd: "cargo test --manifest-path src-tauri/Cargo.toml" },
      { key: "c", cmd: "cargo check --manifest-path src-tauri/Cargo.toml" },
      { key: "i", cmd: "npm install" },
      { key: "g", cmd: "git status -sb" },
      { key: "l", action: "toggle-lang" },
    ],
  },
];

function charDisplayWidth(ch) {
  const cp = ch.codePointAt(0) ?? 0;
  if (cp === 0) return 0;
  if (
    (cp >= 0x1100 && cp <= 0x115f) ||
    (cp >= 0x2e80 && cp <= 0xa4cf) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe10 && cp <= 0xfe19) ||
    (cp >= 0xfe30 && cp <= 0xfe6f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x1f300 && cp <= 0x1faff) ||
    (cp >= 0x20000 && cp <= 0x3fffd)
  ) {
    return 2;
  }
  return 1;
}

function displayWidth(text) {
  const plain = String(text).replace(ANSI_RE, "");
  let w = 0;
  for (const ch of plain) w += charDisplayWidth(ch);
  return w;
}

function padDisplay(text, width) {
  return text + " ".repeat(Math.max(0, width - displayWidth(text)));
}

function truncateDisplay(text, width) {
  if (displayWidth(text) <= width) return text;
  const plain = String(text).replace(ANSI_RE, "");
  let out = "";
  let used = 0;
  for (const ch of plain) {
    const cw = charDisplayWidth(ch);
    if (used + cw > width - 1) break;
    out += ch;
    used += cw;
  }
  return `${out}…`;
}

const colorEnabled = (() => {
  if (process.env.NO_COLOR) return false;
  if (process.env.FORCE_COLOR) return true;
  return Boolean(output.isTTY);
})();

function wrap(code, text) {
  if (!colorEnabled) return text;
  return `\x1b[${code}m${text}\x1b[0m`;
}
const bold = (t) => wrap("1", t);
const dim = (t) => wrap("2", t);
const color = (t, c) => wrap(c, t);

function allItems() {
  return SECTIONS.flatMap((s) => s.items);
}

function clearScreen() {
  if (!output.isTTY) return;
  if (process.platform === "win32") {
    spawnSync("cmd.exe", ["/c", "cls"], { stdio: "inherit", windowsHide: true });
  } else {
    output.write("\x1b[2J\x1b[H");
  }
}

function buildColumnLines(section, colWidth, msg) {
  const secText = msg.sections[section.key];
  const lines = [
    color(`${section.icon} ${secText.title}`, `1;${section.color}`),
    secText.hint ? dim(secText.hint) : "",
    dim("─".repeat(Math.min(colWidth, 24))),
  ];
  for (const it of section.items) {
    const itemText = msg.items[it.key];
    const badge = color(`[${it.key}]`, `1;${section.color}`);
    lines.push(truncateDisplay(`${badge} ${bold(itemText.label)}`, colWidth));
    if (itemText.desc) {
      lines.push(dim(truncateDisplay(`  ${itemText.desc}`, colWidth)));
    }
  }
  return lines;
}

function renderMenu(statusLine = "") {
  clearScreen();
  const msg = I18N[currentLang];
  const cols = Math.max(output.columns || 100, 84);
  const colWidth = Math.floor((cols - 8) / 3);

  output.write("\n");
  output.write(
    `  ${bold(color("AI Accounts Manager", "36"))}  ${dim(`— ${msg.subtitle}`)}  ${color(`[${msg.langLabel}]`, "36")}\n`,
  );
  output.write(`  ${dim("─".repeat(Math.min(cols - 4, 90)))}\n\n`);

  const columns = SECTIONS.map((s) => buildColumnLines(s, colWidth, msg));
  const maxRows = Math.max(...columns.map((c) => c.length));

  for (let r = 0; r < maxRows; r++) {
    const row = columns.map((col) => padDisplay(col[r] ?? "", colWidth)).join("  ");
    output.write(`  ${row}\n`);
  }

  output.write(`\n  ${dim("─".repeat(Math.min(cols - 4, 90)))}\n`);
  output.write(`  ${dim(msg.promptHint)}\n`);
  if (statusLine) {
    output.write(`  ${statusLine}\n`);
  }
  output.write("\n");
}

/** Spawns the command in a detached new terminal window so the menu remains clean. */
function launchInNewWindow(title, cmd) {
  if (process.platform === "win32") {
    // Write a temp .cmd wrapper to safely handle paths containing spaces
    const tmpFile = path.join(
      os.tmpdir(),
      `aam-task-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.cmd`,
    );
    const script = [
      "@echo off",
      "chcp 65001 >nul",
      `title ${title}`,
      `pushd "${ROOT}"`,
      `echo [AI Accounts Manager] ${cmd}`,
      "echo.",
      `call ${cmd}`,
      "echo.",
      "pause",
      `del "%~f0" >nul 2>&1`,
    ].join("\r\n");
    fs.writeFileSync(tmpFile, script, "utf8");

    const hasWt = spawnSync("where.exe", ["wt.exe"], { stdio: "ignore", windowsHide: true }).status === 0;
    if (hasWt) {
      const child = spawn("wt.exe", ["-w", "0", "new-tab", "--title", title, "cmd.exe", "/c", tmpFile], {
        detached: true,
        stdio: "ignore",
      });
      child.unref();
    } else {
      const child = spawn("cmd.exe", ["/c", "start", title, "cmd.exe", "/c", tmpFile], {
        detached: true,
        stdio: "ignore",
      });
      child.unref();
    }
    return;
  }

  if (process.platform === "darwin") {
    const escaped = `cd '${ROOT.replace(/'/g, "'\\''")}' && ${cmd}`;
    const child = spawn("osascript", ["-e", `tell application "Terminal" to do script "${escaped}"`], {
      detached: true,
      stdio: "ignore",
    });
    child.unref();
    return;
  }

  // Linux fallback terminals
  const linuxCmd = `cd "${ROOT}" && ${cmd}; echo; read -p "Press Enter to close..."`;
  const terms = [
    ["x-terminal-emulator", ["-e", "bash", "-lc", linuxCmd]],
    ["gnome-terminal", ["--", "bash", "-lc", linuxCmd]],
    ["konsole", ["-e", "bash", "-lc", linuxCmd]],
    ["xterm", ["-e", "bash", "-lc", linuxCmd]],
  ];
  for (const [bin, args] of terms) {
    if (spawnSync("which", [bin], { stdio: "ignore" }).status === 0) {
      const child = spawn(bin, args, { detached: true, stdio: "ignore" });
      child.unref();
      return;
    }
  }
  // Last-resort inline fallback if no terminal emulator is found
  spawnSync(cmd, { cwd: ROOT, stdio: "inherit", shell: true });
}

async function main() {
  if (process.argv.includes("--check")) {
    console.log("dev-menu syntax ok");
    return;
  }

  const rl = createInterface({ input, output });
  let statusLine = "";
  try {
    while (true) {
      renderMenu(statusLine);
      statusLine = "";
      const msg = I18N[currentLang];
      const answer = (await rl.question(color(msg.selectPrompt, "1;36"))).trim().toLowerCase();
      if (!answer || answer === "q" || answer === "exit") {
        break;
      }
      const item = allItems().find((it) => it.key === answer);
      if (!item) {
        statusLine = color(`${msg.invalidOption}: ${answer}`, "31");
        continue;
      }
      if (item.action === "toggle-lang") {
        currentLang = currentLang === "zh-CN" ? "en" : "zh-CN";
        continue;
      }
      const itemLabel = msg.items[item.key].label;
      launchInNewWindow(`AI Accounts Manager - ${itemLabel}`, item.cmd);
      statusLine = color(`✔ ${msg.launched}: ${itemLabel} (${item.cmd})`, "32");
    }
  } finally {
    rl.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
