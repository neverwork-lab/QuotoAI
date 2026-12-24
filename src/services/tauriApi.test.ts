import { describe, expect, it } from "vitest";
import {
  DEFAULT_AUTO_REFRESH_AUTH,
  isTauriRuntime,
  sanitizeAutoRefreshAuth,
  supportsDesktopLaunch,
} from "./tauriApi";

describe("tauriApi pure helpers", () => {
  it("reports non-Tauri runtime in node test environment", () => {
    expect(isTauriRuntime()).toBe(false);
  });

  it("sanitizes auto-refresh auth config bounds and defaults", () => {
    expect(sanitizeAutoRefreshAuth(null)).toEqual(DEFAULT_AUTO_REFRESH_AUTH);
    expect(
      sanitizeAutoRefreshAuth({ enabled: false, intervalMinutes: 45 }),
    ).toEqual({ enabled: false, intervalMinutes: 45 });
    expect(
      sanitizeAutoRefreshAuth({ enabled: true, intervalMinutes: 1 }),
    ).toEqual({
      enabled: true,
      intervalMinutes: DEFAULT_AUTO_REFRESH_AUTH.intervalMinutes,
    });
    expect(
      sanitizeAutoRefreshAuth({ enabled: true, intervalMinutes: 9999 }),
    ).toEqual({
      enabled: true,
      intervalMinutes: DEFAULT_AUTO_REFRESH_AUTH.intervalMinutes,
    });
  });

  it("identifies providers supporting desktop client launch", () => {
    expect(supportsDesktopLaunch("codex")).toBe(true);
    expect(supportsDesktopLaunch("antigravity")).toBe(true);
    expect(supportsDesktopLaunch("claude")).toBe(true);
    expect(supportsDesktopLaunch("cursor")).toBe(true);
    expect(supportsDesktopLaunch("copilot")).toBe(true);
    expect(supportsDesktopLaunch("muse")).toBe(false);
  });
});
