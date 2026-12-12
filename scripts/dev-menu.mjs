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

function npmBin() {
  return process.platform === "win32" ? "npm.cmd" : "npm";
}

const SECTIONS = [
  {
    key: "dev",
    icon: "🚀",
    title: "Develop",
    hint: "开发 · 热更新",
    color: "32",
    items: [
      {
        key: "1",
        label: "Tauri Desktop Dev",
        desc: "Tauri 桌面热更新开发",
        preCmd:
          process.platform === "win32"
            ? "taskkill /F /IM ai-accounts-manager.exe >nul 2>&1"
            : "",
        cmd: `${npmBin()} run tauri dev`,
      },
      {
        key: "2",
        label: "Web Dev (:9990)",
        desc: "仅启动 Vite 前端开发",
        cmd: `${npmBin()} run dev`,
      },
      {
        key: "3",
        label: "Web Preview",
        desc: "本地预览 dist/ 构建产物",
        cmd: `${npmBin()} run preview`,
      },
    ],
  },
  {
    key: "build",
    icon: "🔨",
    title: "Build",
    hint: "构建 · 打包产物",
    color: "33",
    items: [
      {
        key: "4",
        label: "Tauri Bundle",
        desc: "完整打包 exe / dmg / deb",
        cmd: `${npmBin()} run tauri build`,
      },
      {
        key: "5",
        label: "Rust Release",
        desc: "编译优化版可执行文件",
        cmd: "cargo build --manifest-path src-tauri/Cargo.toml --release",
      },
      {
        key: "6",
        label: "Frontend Build",
        desc: "TS 检查与 Vite 生产构建",
        cmd: `${npmBin()} run build`,
      },
    ],
  },
  {
    key: "tools",
    icon: "🧰",
    title: "Test & Tools",
    hint: "测试与工具",
    color: "35",
    items: [
      {
        key: "t",
        label: "Rust Unit Tests",
        desc: "运行 cargo test 单元测试",
        cmd: "cargo test --manifest-path src-tauri/Cargo.toml",
      },
      {
        key: "c",
        label: "Cargo Check",
        desc: "Rust 快速编译检查",
        cmd: "cargo check --manifest-path src-tauri/Cargo.toml",
      },
      {
        key: "i",
        label: "Install Deps",
        desc: "安装 npm 前端依赖",
        cmd: `${npmBin()} install`,
      },
      {
        key: "g",
        label: "Git Status",
        desc: "查看当前分支与改动",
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
    `  ${bold(color("AI Accounts Manager", "36"))}  ${dim("— Dev Console · 开发控制台 (npm run c)")}\n`,
  );
  output.write(`  ${dim("─".repeat(Math.min(cols - 4, 92)))}\n\n`);

  const columns = SECTIONS.map((s) => buildColumnLines(s, colWidth));
  const maxRows = Math.max(...columns.map((c) => c.length));

  for (let r = 0; r < maxRows; r++) {
    const row = columns.map((col) => padDisplay(col[r] ?? "", colWidth)).join("  ");
    output.write(`  ${row}\n`);
  }

  output.write(`\n  ${dim("─".repeat(Math.min(cols - 4, 92)))}\n`);
  output.write(`  ${dim("Enter key to launch in new window (q / Ctrl+C to quit)")}\n`);
  output.write(`  ${dim("输入编号在新窗口执行命令 (q / Ctrl+C 退出)")}\n`);
  if (statusLine) {
    output.write(`  ${statusLine}\n`);
  }
  output.write("\n");
}

const WT_WINDOW_NAME = "ai-accounts-manager";

function windowsTerminalPath() {
  const res = spawnSync("where.exe", ["wt.exe"], {
    encoding: "utf8",
    windowsHide: true,
  });
  if (res.status === 0 && res.stdout) {
    const first = res.stdout.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
    if (first) return first;
  }
  return null;
}

function quoteArg(a) {
  if (/[\s"]/.test(a)) return `"${a.replace(/"/g, '\\"')}"`;
  return a;
}

function tabTitleFromBanner(banner) {
  let title = String(banner || "")
    .replace(/"/g, "'")
    .replace(/[\r\n]/g, " ")
    .trim();
  if (title.length > 80) title = `${title.slice(0, 77)}...`;
  return title;
}

function writeMenuCmdScript(cwd, cmdLine, banner, preCmd = "") {
  const dir = path.join(os.tmpdir(), "ai-accounts-manager-menu");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `run-${process.pid}-${Date.now()}.cmd`);
  const logFile = path.join(dir, "last-launch.log");
  const title = tabTitleFromBanner(banner);
  const lines = [
    "@echo off",
    "chcp 65001 >nul",
    `cd /d ${quoteArg(cwd)}`,
    `echo [${new Date().toISOString()}] START ${cmdLine} >> ${quoteArg(logFile)}`,
    `echo ==================================================`,
    `echo  ${title}`,
    `echo  CMD: ${cmdLine}`,
    `echo ==================================================`,
    "echo.",
  ];
  if (title) lines.push(`title ${title}`);
  if (preCmd) lines.push(preCmd);
  lines.push(`call ${cmdLine}`);
  lines.push(`echo.`);
  lines.push(`echo [Exit Code: %ERRORLEVEL%]`);
  lines.push(`echo [${new Date().toISOString()}] EXIT %ERRORLEVEL% >> ${quoteArg(logFile)}`);
  lines.push("");
  fs.writeFileSync(file, lines.join("\r\n"), "utf8");
  return { file, logFile };
}

function psSingleQuote(s) {
  return `'${String(s).replace(/'/g, "''")}'`;
}

function psArgToken(s) {
  const str = String(s);
  const inner = /[\s"]/.test(str) ? `"${str.replace(/"/g, '\\"')}"` : str;
  return psSingleQuote(inner);
}

function launchInNewWindow(title, cmd, preCmd = "") {
  const banner = tabTitleFromBanner(title);

  if (process.platform === "win32") {
    const wt = windowsTerminalPath();
    const cmdExe = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "cmd.exe");
    const { file: scriptPath, logFile } = writeMenuCmdScript(ROOT, cmd, banner, preCmd);

    fs.appendFileSync(
      logFile,
      `[${new Date().toISOString()}] SPAWN wt=${wt || "NONE"} script=${scriptPath}\r\n`,
      "utf8",
    );

    if (wt) {
      const wtArgs = [
        "-w",
        WT_WINDOW_NAME,
        "nt",
        "--title",
        banner,
        "--suppressApplicationTitle",
        cmdExe,
        "/k",
        scriptPath,
      ];
      // Use PowerShell Start-Process (ShellExecuteEx) so wt.exe activates reliably
      // even when launched from IDE integrated terminals (Antigravity / VS Code / Cursor).
      const psCmd = `Start-Process -FilePath ${psSingleQuote(wt)} -ArgumentList @(${wtArgs
        .map(psArgToken)
        .join(",")})`;
      const child = spawn(
        "powershell.exe",
        ["-NoProfile", "-WindowStyle", "Hidden", "-Command", psCmd],
        {
          stdio: "ignore",
          windowsHide: true,
          detached: true,
          env: process.env,
        },
      );
      child.on("error", (err) => {
        fs.appendFileSync(
          logFile,
          `[${new Date().toISOString()}] WT_PS_ERR: ${err.message}\r\n`,
          "utf8",
        );
      });
      child.unref();
      return logFile;
    }

    spawn(cmdExe, ["/c", "start", "", cmdExe, "/k", scriptPath], {
      stdio: "ignore",
      windowsHide: false,
      env: process.env,
    }).unref();
    return logFile;
  }

  if (process.platform === "darwin") {
    const escaped = `cd '${ROOT.replace(/'/g, "'\\''")}' && ${cmd}`;
    spawn(
      "osascript",
      ["-e", `tell application "Terminal" to do script "${escaped}"`],
      { detached: true, stdio: "ignore", env: process.env },
    ).unref();
    return;
  }

  const linuxCmd = `cd ${quoteArg(ROOT)} && ${cmd}; exec bash`;
  const terms = [
    ["x-terminal-emulator", ["-e", "bash", "-lc", linuxCmd]],
    ["gnome-terminal", ["--", "bash", "-lc", linuxCmd]],
    ["konsole", ["-e", "bash", "-lc", linuxCmd]],
    ["xterm", ["-e", "bash", "-lc", linuxCmd]],
  ];
  for (const [bin, args] of terms) {
    if (spawnSync("which", [bin], { stdio: "ignore" }).status === 0) {
      spawn(bin, args, { detached: true, stdio: "ignore", env: process.env }).unref();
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
      const answer = (await rl.question(color("  Select / 选择 > ", "1;36")))
        .trim()
        .toLowerCase();
      if (!answer || answer === "q" || answer === "exit") {
        break;
      }
      const item = allItems().find((it) => it.key === answer);
      if (!item) {
        statusLine = color(`Invalid / 无效选项: ${answer}`, "31");
        continue;
      }
      launchInNewWindow(`AI Accounts Manager - ${item.label}`, item.cmd, item.preCmd || "");
      statusLine = color(`✔ Launched / 已在新窗口启动: ${item.label}`, "32");
    }
  } finally {
    rl.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
