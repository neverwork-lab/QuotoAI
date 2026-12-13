import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const readJson = (path) =>
  JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
const manifest = readJson("../package.json");
const npmLock = readJson("../package-lock.json");
const app = readJson("../src-tauri/tauri.conf.json");
const metadata = JSON.parse(
  execFileSync(
    "cargo",
    [
      "metadata",
      "--locked",
      "--no-deps",
      "--format-version",
      "1",
      "--manifest-path",
      "src-tauri/Cargo.toml",
    ],
    { cwd: new URL("../", import.meta.url), encoding: "utf8" },
  ),
);
const rustPackage = metadata.packages.find(
  ({ name }) => name === manifest.name,
);
const tag = process.argv[2];
const version = manifest.version;
const versions = {
  "package-lock.json": npmLock.version,
  "package-lock.json root package": npmLock.packages[""].version,
  "src-tauri/tauri.conf.json": app.version,
  "src-tauri/Cargo.toml": rustPackage?.version,
};

for (const [file, value] of Object.entries(versions)) {
  if (value !== version) {
    throw new Error(
      `${file} has version ${value}. Expected ${version} from package.json.`,
    );
  }
}

if (
  tag &&
  (!/^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.test(tag) ||
    tag !== `v${version}`)
) {
  throw new Error(
    `Release tag must be v${version} (a stable vMAJOR.MINOR.PATCH tag). Received ${tag}.`,
  );
}

console.log(`QuotoAI release version verified (${version}).`);
