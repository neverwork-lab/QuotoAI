import { describe, expect, it } from "vitest";
import {
  isConfigurableQuota,
  isQuotaVisible,
  resolveCardTheme,
  sanitizeCardAppearance,
} from "./cardAppearance";

describe("cardAppearance", () => {
  it("resolves classic vs modern theme safely", () => {
    expect(resolveCardTheme({})).toBe("modern");
    expect(resolveCardTheme({ theme: "modern" })).toBe("modern");
    expect(resolveCardTheme({ theme: "classic" })).toBe("classic");
  });

  it("restricts antigravity configurable quotas to supported keys", () => {
    expect(isConfigurableQuota("antigravity", "agGemini5h")).toBe(true);
    expect(isConfigurableQuota("antigravity", "agClaudeWeekly")).toBe(true);
    expect(isConfigurableQuota("antigravity", "legacyUnknown")).toBe(false);
    expect(isConfigurableQuota("codex", "anything")).toBe(true);
  });

  it("checks quota visibility against hidden arrays", () => {
    expect(isQuotaVisible("codex", "window5h", {})).toBe(true);
    expect(isQuotaVisible("codex", "window5h", { codex: ["window5h"] })).toBe(
      false,
    );
    expect(isQuotaVisible("antigravity", "legacyUnknown", {})).toBe(false);
  });

  it("sanitizes persisted appearance payloads and strips invalid values", () => {
    expect(sanitizeCardAppearance(null)).toEqual({});
    expect(sanitizeCardAppearance("invalid")).toEqual({});

    const sanitized = sanitizeCardAppearance({
      theme: "classic",
      actions: ["launch", 42, "delete"],
      antigravity: ["agGemini5h", "unknownKey"],
      quotaStyle: {
        codex: { reset: "compact", progress: "ring" },
        claude: { reset: "bogus", progress: "bar" },
      },
    });
    expect(sanitized.theme).toBe("classic");
    expect(sanitized.actions).toEqual(["launch", "delete"]);
    expect(sanitized.antigravity).toEqual(["agGemini5h"]);
    expect(sanitized.quotaStyle?.codex).toEqual({
      reset: "compact",
      progress: "ring",
    });
    expect(sanitized.quotaStyle?.claude).toEqual({
      reset: undefined,
      progress: "bar",
    });

    expect(sanitizeCardAppearance({ theme: "neon" }).theme).toBeUndefined();
  });
});
