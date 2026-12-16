import { describe, expect, it } from "vitest";
import type { AccountRecord } from "../types/account";
import {
  isTrayAccountNameVisible,
  isTrayAppearanceEqual,
  isTrayProviderVisible,
  isTrayQuotaVisible,
  isTrayResetTimeVisible,
  resolveTrayGridColumns,
  resolveTrayPopoverWidth,
  resolveTrayProgressStyle,
  resolveTrayScope,
  sanitizeTrayAppearance,
  selectTrayAccounts,
} from "./trayAppearance";

function makeAccount(
  id: string,
  provider: AccountRecord["provider"],
  name: string,
  isCurrent: boolean,
): AccountRecord {
  return {
    id,
    provider,
    name,
    email: `${name}@example.com`,
    plan: "Plus",
    billing: { currency: "USD", amount: 20, cycle: "monthly" },
    renewalDate: "",
    isCurrent,
    bars: [{ labelKey: "window5h", remainingPct: 75 }],
    resetTimeLabel: "",
    stale: false,
  };
}

describe("trayAppearance", () => {
  it("provides sensible defaults matching the tray popover design", () => {
    expect(resolveTrayScope({})).toBe("all");
    expect(resolveTrayProgressStyle({})).toBe("ring");
    expect(isTrayAccountNameVisible({})).toBe(true);
    expect(isTrayResetTimeVisible({})).toBe(false);
    expect(isTrayProviderVisible("codex", {})).toBe(true);
    expect(isTrayQuotaVisible("antigravity", "agGemini5h", {})).toBe(true);
    expect(isTrayQuotaVisible("antigravity", "geminiPro", {})).toBe(false);
  });

  it("picks grid columns that grow before scrolling", () => {
    expect(resolveTrayGridColumns(0)).toBe(1);
    expect(resolveTrayGridColumns(1)).toBe(1);
    expect(resolveTrayGridColumns(2)).toBe(2);
    expect(resolveTrayGridColumns(4)).toBe(2);
    expect(resolveTrayGridColumns(6)).toBe(2);
    expect(resolveTrayGridColumns(7)).toBe(3);
    expect(resolveTrayGridColumns(9)).toBe(3);
    expect(resolveTrayPopoverWidth(1)).toBe(280);
    expect(resolveTrayPopoverWidth(2)).toBe(488);
    expect(resolveTrayPopoverWidth(3)).toBe(720);
  });

  it("sanitizes persisted payloads and strips invalid values", () => {
    const clean = sanitizeTrayAppearance({
      scope: "all",
      progressStyle: "bar",
      showAccountName: false,
      showResetTime: true,
      hiddenProviders: ["claude", "unknown", "claude"],
      hiddenQuotas: {
        codex: ["window5h", "window5h"],
        antigravity: ["geminiPro", "agClaudeWeekly"],
      },
    });
    expect(clean).toEqual({
      scope: "all",
      progressStyle: "bar",
      showAccountName: false,
      showResetTime: true,
      hiddenProviders: ["claude"],
      hiddenQuotas: {
        codex: ["window5h"],
        antigravity: ["agClaudeWeekly"],
      },
    });
  });

  it("filters and orders accounts by scope, provider visibility, and current flag", () => {
    const accounts = [
      makeAccount("ag-1", "antigravity", "AG Main", true),
      makeAccount("codex-backup", "codex", "Codex Backup", false),
      makeAccount("codex-main", "codex", "Codex Main", true),
      makeAccount("claude-1", "claude", "Claude Main", true),
    ];

    expect(selectTrayAccounts(accounts, {}).map((a) => a.id)).toEqual([
      "codex-main",
      "codex-backup",
      "ag-1",
      "claude-1",
    ]);

    expect(
      selectTrayAccounts(accounts, {
        scope: "active",
        hiddenProviders: ["claude"],
      }).map((a) => a.id),
    ).toEqual(["codex-main", "ag-1"]);
  });

  it("compares normalized appearance equality accurately", () => {
    expect(
      isTrayAppearanceEqual({}, { scope: "all", progressStyle: "ring" }),
    ).toBe(true);
    expect(
      isTrayAppearanceEqual(
        { hiddenProviders: ["codex", "claude"] },
        { hiddenProviders: ["claude", "codex"] },
      ),
    ).toBe(true);
    expect(
      isTrayAppearanceEqual({ showResetTime: false }, { showResetTime: true }),
    ).toBe(false);
  });
});
