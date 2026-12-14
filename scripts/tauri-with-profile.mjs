#!/usr/bin/env node
/**
 * Injects the dev config overlay for `tauri dev` so debug builds use a
 * separate identifier / deep-link scheme from release packages.
 */
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const isDev = args[0] === "dev";
const hasConfig = args.includes("--config") || args.includes("-c");

if (isDev && !hasConfig) {
  args.splice(
    1,
    0,
    "--config",
    path.join("src-tauri", "tauri.dev.conf.json"),
  );
}

const bin = process.platform === "win32" ? "tauri.cmd" : "tauri";
const child = spawn(bin, args, {
  cwd: root,
  stdio: "inherit",
  shell: true,
  env: process.env,
});

child.on("exit", (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 1);
});
