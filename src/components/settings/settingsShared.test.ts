import { describe, expect, it } from "vitest";
import {
  buildTrayPreviewAccounts,
  collectQuotaKeys,
  exampleAccount,
  isAntigravityMissingWeekly,
  navFromTab,
  parseCardProvider,
  parseTrayProvider,
  SETTINGS_PROVIDERS,
} from "./settingsShared";

describe("settingsShared", () => {
  it("excludes muse from settings sidebar providers", () => {
    expect(SETTINGS_PROVIDERS).not.toContain("muse");
    expect(SETTINGS_PROVIDERS).toContain("codex");
    expect(SETTINGS_PROVIDERS).toContain("antigravity");
  });

  it("maps settings tabs to default nav ids and parses provider navs", () => {
    expect(navFromTab("general")).toBe("general");
    expect(navFromTab("auth")).toBe("auth");
    expect(navFromTab("card")).toBe("card-common");
    expect(navFromTab("tray")).toBe("tray-common");

    expect(parseCardProvider("card:codex")).toBe("codex");
    expect(parseCardProvider("card-theme")).toBeNull();
    expect(parseCardProvider("card-common")).toBeNull();
    expect(parseCardProvider("tray:codex")).toBeNull();

    expect(parseTrayProvider("tray:antigravity")).toBe("antigravity");
    expect(parseTrayProvider("tray-common")).toBeNull();
    expect(parseTrayProvider("card:antigravity")).toBeNull();
  });

  it("detects Antigravity accounts missing weekly quota windows", () => {
    const now = Date.parse("2026-12-24T00:00:00Z");
    const only5h = exampleAccount("antigravity", ["agGemini5h"], now, "ag-1");
    const withWeekly = exampleAccount(
      "antigravity",
      ["agGemini5h", "agGeminiWeekly"],
      now,
      "ag-2",
    );
    const expired = { ...only5h, authExpired: true };

    expect(isAntigravityMissingWeekly(only5h)).toBe(true);
    expect(isAntigravityMissingWeekly(withWeekly)).toBe(false);
    expect(isAntigravityMissingWeekly(expired)).toBe(false);
    expect(isAntigravityMissingWeekly(undefined)).toBe(false);
  });

  it("collects configurable quota keys including custom account bars", () => {
    const now = Date.parse("2026-12-24T00:00:00Z");
    const acc = exampleAccount("codex", ["window5h", "ExtraPool"], now, "c1");
    const keys = collectQuotaKeys("codex", [acc]);
    expect(keys).toContain("window5h");
    expect(keys).toContain("windowWeekly");
    expect(keys).toContain("ExtraPool");
  });

  it("builds static tray preview accounts for overall and per-provider pages", () => {
    const now = Date.parse("2026-12-24T00:00:00Z");
    const overall = buildTrayPreviewAccounts(null, now);
    expect(overall.length).toBe(4);
    expect(overall.map((a) => a.provider)).toEqual([
      "codex",
      "codex",
      "antigravity",
      "claude",
    ]);

    const cursorOnly = buildTrayPreviewAccounts("cursor", now);
    expect(cursorOnly.length).toBe(2);
    expect(cursorOnly.every((a) => a.provider === "cursor")).toBe(true);
  });
});
