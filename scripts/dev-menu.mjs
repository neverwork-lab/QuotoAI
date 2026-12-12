#!/usr/bin/env node
/**
 * AI Accounts Manager — Interactive Dev Menu
 *
 * Usage: npm run c  |  yarn c  |  npm run menu
 */
import { spawnSync } from "node:child_process";
import { createInterface } from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const ANSI_RE = /\x1b\[[0-9;]*m/g;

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

const SECTIONS = [
  {
    key: "dev",
    icon: "🚀",
    title: "开发 (Dev)",
    hint: "热更新",
    color: "32",
    items: [
      { key: "1", label: "Tauri 桌面开发", desc: "npm run tauri dev", cmd: "npm run tauri dev" },
      { key: "2", label: "Web 前端开发", desc: "Vite :1420", cmd: "npm run dev" },
      { key: "3", label: "Web 构建预览", desc: "vite preview", cmd: "npm run preview" },
    ],
  },
  {
    key: "build",
    icon: "🔨",
    title: "构建 (Build)",
    hint: "打包产物",
    color: "33",
    items: [
      { key: "4", label: "Tauri 完整打包", desc: "exe / dmg / deb", cmd: "npm run tauri build" },
      {
        key: "5",
        label: "Rust Release",
        desc: "cargo build --release",
        cmd: "cargo build --manifest-path src-tauri/Cargo.toml --release",
      },
      { key: "6", label: "前端生产构建", desc: "tsc && vite build", cmd: "npm run build" },
    ],
  },
  {
    key: "tools",
    icon: "🧰",
    title: "测试与工具",
    hint: "质检 / 维护",
    color: "35",
    items: [
      {
        key: "t",
        label: "Rust 单元测试",
        desc: "cargo test",
        cmd: "cargo test --manifest-path src-tauri/Cargo.toml",
      },
      {
        key: "c",
        label: "Cargo 快速检查",
        desc: "cargo check",
        cmd: "cargo check --manifest-path src-tauri/Cargo.toml",
      },
      { key: "i", label: "安装前端依赖", desc: "npm install", cmd: "npm install" },
      { key: "g", label: "Git 状态", desc: "git status -sb", cmd: "git status -sb" },
    ],
  },
];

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
    dim("─".repeat(Math.min(colWidth, 24))),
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

function renderMenu() {
  clearScreen();
  const cols = Math.max(output.columns || 100, 84);
  const colWidth = Math.floor((cols - 8) / 3);

  output.write("\n");
  output.write(
    `  ${bold(color("AI Accounts Manager", "36"))}  ${dim("— 开发控制台 (npm run c / yarn c)")}\n`,
  );
  output.write(`  ${dim("─".repeat(Math.min(cols - 4, 88)))}\n\n`);

  const columns = SECTIONS.map((s) => buildColumnLines(s, colWidth));
  const maxRows = Math.max(...columns.map((c) => c.length));

  for (let r = 0; r < maxRows; r++) {
    const row = columns
      .map((col) => padDisplay(col[r] ?? "", colWidth))
      .join("  ");
    output.write(`  ${row}\n`);
  }

  output.write(`\n  ${dim("─".repeat(Math.min(cols - 4, 88)))}\n`);
  output.write(`  ${dim("输入编号运行命令，输入 q 或 Ctrl+C 退出")}\n\n`);
}

function runCommand(cmd) {
  output.write(`\n${color("▶ 执行:", "1;36")} ${bold(cmd)}\n\n`);
  const res = spawnSync(cmd, {
    cwd: ROOT,
    stdio: "inherit",
    shell: true,
  });
  output.write(
    `\n${res.status === 0 ? color("✔ 完成", "1;32") : color(`✘ 退出码 ${res.status}`, "1;31")}\n`,
  );
}

async function main() {
  if (process.argv.includes("--check")) {
    console.log("dev-menu syntax ok");
    return;
  }

  const rl = createInterface({ input, output });
  try {
    while (true) {
      renderMenu();
      const answer = (await rl.question(color("  请选择 > ", "1;36"))).trim().toLowerCase();
      if (!answer || answer === "q" || answer === "exit") {
        break;
      }
      const item = allItems().find((it) => it.key === answer);
      if (!item) {
        output.write(color(`  无效选项: ${answer}\n`, "31"));
        await rl.question(dim("  按回车继续..."));
        continue;
      }
      runCommand(item.cmd);
      await rl.question(dim("\n  按回车返回菜单..."));
    }
  } finally {
    rl.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
