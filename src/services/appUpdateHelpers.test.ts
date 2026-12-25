import { BundleType } from "@tauri-apps/api/app";
import { describe, expect, it } from "vitest";
import {
  buildReleaseUrl,
  computeDownloadPercent,
  isManualInstallBundle,
  resolveUpdateActionKind,
} from "./appUpdateHelpers";

describe("appUpdateHelpers", () => {
  it("builds encoded GitHub release tag URLs", () => {
    expect(buildReleaseUrl("1.0.4")).toBe(
      "https://github.com/neverwork-lab/QuotoAI/releases/tag/v1.0.4",
    );
  });

  it("allows in-app upgrade flow in dev mode and supported production bundles", () => {
    expect(isManualInstallBundle(null, true)).toBe(false);
    expect(isManualInstallBundle(undefined, true)).toBe(false);
    expect(isManualInstallBundle(BundleType.Nsis, false)).toBe(false);
    expect(isManualInstallBundle(BundleType.App, false)).toBe(false);
    expect(isManualInstallBundle(BundleType.AppImage, false)).toBe(false);
    expect(isManualInstallBundle(null, false)).toBe(true);
    expect(isManualInstallBundle(BundleType.Deb, false)).toBe(true);
  });

  it("computes bounded download percentages", () => {
    expect(computeDownloadPercent(0, 0)).toBeNull();
    expect(computeDownloadPercent(-1, 100)).toBeNull();
    expect(computeDownloadPercent(25, 100)).toBe(25);
    expect(computeDownloadPercent(150, 100)).toBe(100);
  });

  it("resolves UI action kind across the full upgrade lifecycle", () => {
    expect(
      resolveUpdateActionKind({
        hasUpdate: false,
        manualInstall: false,
        phase: "available",
        checkStatus: "idle",
      }),
    ).toBe("check");

    expect(
      resolveUpdateActionKind({
        hasUpdate: false,
        manualInstall: false,
        phase: "available",
        checkStatus: "checking",
      }),
    ).toBe("checking");

    expect(
      resolveUpdateActionKind({
        hasUpdate: true,
        manualInstall: true,
        phase: "available",
        checkStatus: "idle",
      }),
    ).toBe("openRelease");

    expect(
      resolveUpdateActionKind({
        hasUpdate: true,
        manualInstall: false,
        phase: "available",
        checkStatus: "idle",
      }),
    ).toBe("upgrade");

    expect(
      resolveUpdateActionKind({
        hasUpdate: true,
        manualInstall: false,
        phase: "downloading",
        checkStatus: "idle",
      }),
    ).toBe("downloading");

    expect(
      resolveUpdateActionKind({
        hasUpdate: true,
        manualInstall: false,
        phase: "downloaded",
        checkStatus: "idle",
      }),
    ).toBe("install");

    expect(
      resolveUpdateActionKind({
        hasUpdate: true,
        manualInstall: false,
        phase: "downloadFailed",
        checkStatus: "idle",
      }),
    ).toBe("retryDownload");

    expect(
      resolveUpdateActionKind({
        hasUpdate: true,
        manualInstall: false,
        phase: "installFailed",
        checkStatus: "idle",
      }),
    ).toBe("retryInstall");

    expect(
      resolveUpdateActionKind({
        hasUpdate: true,
        manualInstall: false,
        phase: "restartFailed",
        checkStatus: "idle",
      }),
    ).toBe("restart");
  });
});
