#!/usr/bin/env node
/**
 * Build a Windows portable QuotoAI exe (no installer) named:
 *   QuotoAI v{version} {YYYYMMDD}.exe
 *
 * Usage: npm run package:portable
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const { version } = require(path.join(root, "package.json"));

function stamp() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}${m}${day}`;
}

function run(cmd, args) {
  const result = spawnSync(cmd, args, {
    cwd: root,
    stdio: "inherit",
    shell: true,
    env: process.env,
  });
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

// A leftover TAURI_CONFIG from another project's `tauri dev/build` in the same
// shell can pollute Windows ProductName/FileDescription (seen as 欢乐-工作台).
delete process.env.TAURI_CONFIG;

const npm = process.platform === "win32" ? "npm.cmd" : "npm";
console.log("Building release portable binary (no installer)...");
run(npm, ["run", "tauri", "--", "build", "--no-bundle", "--ci"]);

const built = path.join(root, "src-tauri", "target", "release", "quotoai.exe");
if (!fs.existsSync(built)) {
  console.error(`Missing build output: ${built}`);
  process.exit(1);
}

if (process.platform === "win32") {
  const check = spawnSync(
    "powershell",
    [
      "-NoProfile",
      "-Command",
      `$vi=[Diagnostics.FileVersionInfo]::GetVersionInfo('${built.replace(/'/g, "''")}'); if ($vi.ProductName -notlike 'QuotoAI*') { Write-Error ("Bad ProductName: " + $vi.ProductName); exit 1 }; Write-Host ("ProductName=" + $vi.ProductName)`,
    ],
    { cwd: root, encoding: "utf8", shell: false },
  );
  if (check.status !== 0) {
    console.error(
      check.stderr || check.stdout || "ProductName verification failed",
    );
    process.exit(check.status ?? 1);
  }
}

const outDir = path.join(root, "artifacts");
fs.mkdirSync(outDir, { recursive: true });

const fileName = `QuotoAI v${version} ${stamp()}.exe`;
const dest = path.join(outDir, fileName);
fs.copyFileSync(built, dest);

const sizeMb = (fs.statSync(dest).size / (1024 * 1024)).toFixed(2);
console.log(`\nPortable package ready (${sizeMb} MB):\n  ${dest}`);

if (process.platform === "win32") {
  spawnSync("explorer", [outDir], { shell: true });
} else if (process.platform === "darwin") {
  spawnSync("open", [outDir]);
} else {
  spawnSync("xdg-open", [outDir]);
}
