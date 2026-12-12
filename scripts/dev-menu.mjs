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

const SECTIONS = [
  {
    key: "dev",
    icon: "🚀",
    title: "开发 / Develop",
    hint: "热更新 / Hot Reload",
    color: "32",
    items: [
      {
        key: "1",
        label: "Tauri 桌面开发 / Tauri Dev",
        desc: "Vite + Tauri 全栈热更新 / Fullstack",
        cmd: "npm run tauri dev",
      },
      {
        key: "2",
        label: "Web 前端开发 / Web Dev",
        desc: "仅启动 Vite (:1420) / Vite only",
        cmd: "npm run dev",
      },
      {
        key: "3",
        label: "Web 构建预览 / Web Preview",
        desc: "本地预览 dist/ / Preview dist",
        cmd: "npm run preview",
      },
    ],
  },
  {
    key: "build",
    icon: "🔨",
    title: "构建 / Build",
    hint: "打包产物 / Artifacts",
    color: "33",
    items: [
      {
        key: "4",
        label: "Tauri 完整打包 / Bundle",
        desc: "生成 exe / dmg / deb 安装包",
        cmd: "npm run tauri build",
      },
      {
        key: "5",
        label: "Rust Release / 编译二进制",
        desc: "cargo build --release",
        cmd: "cargo build --manifest-path src-tauri/Cargo.toml --release",
      },
      {
        key: "6",
        label: "前端构建 / Frontend Build",
        desc: "tsc + vite build",
        cmd: "npm run build",
      },
    ],
  },
  {
    key: "tools",
    icon: "🧰",
    title: "测试与工具 / Tools",
    hint: "质检维护 / QA & Maintenance",
    color: "35",
    items: [
      {
        key: "t",
        label: "Rust 单元测试 / Cargo Test",
        desc: "cargo test 自动化用例 / Run tests",
        cmd: "cargo test --manifest-path src-tauri/Cargo.toml",
      },
      {
        key: "c",
        label: "Cargo 检查 / Cargo Check",
        desc: "快速编译检查 / Type & borrow check",
        cmd: "cargo check --manifest-path src-tauri/Cargo.toml",
      },
      {
        key: "i",
        label: "安装依赖 / Install Deps",
        desc: "运行 npm install",
        cmd: "npm install",
      },
      {
        key: "g",
        label: "Git 状态 / Git Status",
        desc: "查看分支与改动 / Branch & diff",
        cmd: "git status -sb",
      },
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

function buildColumnLines(section, colWidth) {
  const lines = [
    color(`${section.icon} ${section.title}`, `1;${section.color}`),
    section.hint ? dim(section.hint) : "",
    dim("─".repeat(Math.min(colWidth, 26))),
  ];
  for (const it of section.items) {
    const badge = color(`[${it.key}]`, `1;${section.color}`);
    lines.push(truncateDisplay(`${badge} ${bold(it.label)}`, colWidth));
    if (it.desc) {
      lines.push(dim(truncateDisplay(`  ${it.desc}`, colWidth)));
    }
  }
  return lines;
}

function renderMenu(statusLine = "") {
  clearScreen();
  const cols = Math.max(output.columns || 110, 90);
  const colWidth = Math.floor((cols - 8) / 3);

  output.write("\n");
  output.write(
    `  ${bold(color("AI Accounts Manager", "36"))}  ${dim("— 开发控制台 / Dev Console (npm run c / yarn c)")}\n`,
  );
  output.write(`  ${dim("─".repeat(Math.min(cols - 4, 100)))}\n\n`);

  const columns = SECTIONS.map((s) => buildColumnLines(s, colWidth));
  const maxRows = Math.max(...columns.map((c) => c.length));

  for (let r = 0; r < maxRows; r++) {
    const row = columns.map((col) => padDisplay(col[r] ?? "", colWidth)).join("  ");
    output.write(`  ${row}\n`);
  }

  output.write(`\n  ${dim("─".repeat(Math.min(cols - 4, 100)))}\n`);
  output.write(`  ${dim("输入编号在新窗口执行 / Enter key to run in new window (q / Ctrl+C 退出)")}\n`);
  if (statusLine) {
    output.write(`  ${statusLine}\n`);
  }
  output.write("\n");
}

function launchInNewWindow(title, cmd) {
  if (process.platform === "win32") {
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

    const hasWt =
      spawnSync("where.exe", ["wt.exe"], { stdio: "ignore", windowsHide: true }).status === 0;
    if (hasWt) {
      const child = spawn(
        "wt.exe",
        ["-w", "0", "new-tab", "--title", title, "cmd.exe", "/c", tmpFile],
        { detached: true, stdio: "ignore" },
      );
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
    const child = spawn(
      "osascript",
      ["-e", `tell application "Terminal" to do script "${escaped}"`],
      { detached: true, stdio: "ignore" },
    );
    child.unref();
    return;
  }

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
      const answer = (await rl.question(color("  选择 / Select > ", "1;36")))
        .trim()
        .toLowerCase();
      if (!answer || answer === "q" || answer === "exit") {
        break;
      }
      const item = allItems().find((it) => it.key === answer);
      if (!item) {
        statusLine = color(`无效选项 / Invalid: ${answer}`, "31");
        continue;
      }
      launchInNewWindow(`AI Accounts Manager - ${item.label}`, item.cmd);
      statusLine = color(`✔ 已在新窗口启动 / Launched: ${item.label}`, "32");
    }
  } finally {
    rl.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
