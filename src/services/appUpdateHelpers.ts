import { BundleType } from "@tauri-apps/api/app";

export const RELEASES_BASE_URL =
  "https://github.com/neverwork-lab/QuotoAI/releases";

export type UpdateCheckStatus = "idle" | "checking" | "current" | "checkFailed";

export type UpdatePhase =
  | "available"
  | "downloading"
  | "downloaded"
  | "installing"
  | "restarting"
  | "downloadFailed"
  | "installFailed"
  | "restartFailed";

export type UpdateActionKind =
  | "check"
  | "checking"
  | "upgrade"
  | "openRelease"
  | "downloading"
  | "install"
  | "installing"
  | "restarting"
  | "retryDownload"
  | "retryInstall"
  | "restart";

export function buildReleaseUrl(version: string): string {
  return `${RELEASES_BASE_URL}/tag/v${encodeURIComponent(version)}`;
}

export function isManualInstallBundle(
  bundle: BundleType | null | undefined,
  isDev: boolean,
): boolean {
  if (isDev) return false;
  return (
    bundle !== BundleType.Nsis &&
    bundle !== BundleType.App &&
    bundle !== BundleType.AppImage
  );
}

export function computeDownloadPercent(
  downloaded: number,
  contentLength: number,
): number | null {
  if (contentLength <= 0 || downloaded < 0) return null;
  return Math.min(100, Math.floor((downloaded / contentLength) * 100));
}

export function resolveUpdateActionKind(input: {
  hasUpdate: boolean;
  manualInstall: boolean;
  phase: UpdatePhase;
  checkStatus: UpdateCheckStatus;
}): UpdateActionKind {
  if (!input.hasUpdate) {
    return input.checkStatus === "checking" ? "checking" : "check";
  }
  if (input.manualInstall) {
    return "openRelease";
  }
  switch (input.phase) {
    case "available":
      return "upgrade";
    case "downloading":
      return "downloading";
    case "downloaded":
      return "install";
    case "installing":
      return "installing";
    case "restarting":
      return "restarting";
    case "downloadFailed":
      return "retryDownload";
    case "installFailed":
      return "retryInstall";
    case "restartFailed":
      return "restart";
  }
}
