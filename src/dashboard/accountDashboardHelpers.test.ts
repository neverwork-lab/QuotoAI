import { describe, expect, it } from "vitest";
import {
  buildSimulatedAccount,
  getDefaultBars,
  resolveReauthorizeMode,
  resolveSwitchI18nKey,
} from "./accountDashboardHelpers";

describe("accountDashboardHelpers", () => {
  it("returns provider-specific default quota bars", () => {
    expect(getDefaultBars("antigravity").map((b) => b.labelKey)).toEqual([
      "agGemini5h",
      "agGeminiWeekly",
    ]);
    expect(getDefaultBars("cursor").map((b) => b.labelKey)).toEqual([
      "fastRequests",
      "monthlyQuota",
    ]);
    expect(getDefaultBars("copilot").map((b) => b.labelKey)).toEqual([
      "premiumRequests",
      "chatCompletions",
    ]);
    expect(getDefaultBars("codex").map((b) => b.labelKey)).toEqual([
      "window5h",
      "windowWeekly",
    ]);
  });

  it("resolves reauthorization mode per provider", () => {
    expect(resolveReauthorizeMode("copilot")).toBe("device-code");
    expect(resolveReauthorizeMode("codex")).toBe("oauth");
    expect(resolveReauthorizeMode("cursor")).toBe("oauth");
    expect(resolveReauthorizeMode("claude")).toBe("local");
  });

  it("resolves desktop switch i18n key", () => {
    expect(resolveSwitchI18nKey("codex")).toBe("codexSwitch");
    expect(resolveSwitchI18nKey("antigravity")).toBe("antigravitySwitch");
    expect(resolveSwitchI18nKey("claude")).toBeNull();
  });

  it("builds a simulated account with current flag on first account only", () => {
    const first = buildSimulatedAccount("codex", 0, "Codex", 1000);
    expect(first.id).toBe("codex-1000");
    expect(first.isCurrent).toBe(true);
    expect(first.email).toBe("codex.01@example.com");

    const second = buildSimulatedAccount("codex", 1, "Codex", 2000);
    expect(second.isCurrent).toBe(false);
    expect(second.email).toBe("codex.02@example.com");
  });
});
