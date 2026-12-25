import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

const [directory, repository, tag, scope = "all"] = process.argv.slice(2);
if (
  !directory ||
  !/^[\w.-]+\/[\w.-]+$/.test(repository) ||
  !/^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.test(tag) ||
  (scope !== "all" && scope !== "windows")
) {
  throw new Error(
    "Usage: create-update-manifest.mjs <artifacts> <owner/repo> <vX.Y.Z> [all|windows]",
  );
}

const allTargets = [
  ["windows-x86_64", "x86_64-pc-windows-msvc", "-setup.exe"],
  ["windows-aarch64", "aarch64-pc-windows-msvc", "-setup.exe"],
  ["darwin-x86_64", "x86_64-apple-darwin", ".app.tar.gz"],
  ["darwin-aarch64", "aarch64-apple-darwin", ".app.tar.gz"],
  ["linux-x86_64", "x86_64-unknown-linux-gnu", ".AppImage"],
  ["linux-aarch64", "aarch64-unknown-linux-gnu", ".AppImage"],
];

const targets =
  scope === "windows"
    ? allTargets.filter(([platform]) => platform.startsWith("windows-"))
    : allTargets;

const baseUrl = `https://github.com/${repository}/releases/download/${tag}`;
const platforms = {};
for (const [platform, target, suffix] of targets) {
  const files = await readdir(join(directory, `quotoai-${target}`), {
    recursive: true,
    withFileTypes: true,
  });
  const packages = files.filter(
    (file) => file.isFile() && file.name.endsWith(suffix),
  );
  if (packages.length !== 1) {
    throw new Error(
      `Expected one updater package for ${target}, found ${packages.length}.`,
    );
  }

  const [{ parentPath, name }] = packages;
  const packagePath = join(parentPath, name);
  const signature = (await readFile(`${packagePath}.sig`, "utf8")).trim();
  if (!signature || !(await stat(packagePath)).size) {
    throw new Error(`Empty updater package or signature for ${target}.`);
  }
  platforms[platform] = {
    url: `${baseUrl}/${encodeURIComponent(name)}`,
    signature,
  };
}

await writeFile(
  join(directory, "latest.json"),
  `${JSON.stringify({ version: tag.slice(1), platforms }, null, 2)}\n`,
);
