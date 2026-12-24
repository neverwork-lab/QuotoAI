import { describe, expect, it } from "vitest";
import { en } from "./en";
import { resolveEffectiveLanguage } from "./index";
import { zhCN } from "./zh-CN";

function collectLeafKeys(obj: Record<string, unknown>, prefix = ""): string[] {
  const keys: string[] = [];
  for (const [key, value] of Object.entries(obj)) {
    const full = prefix ? `${prefix}.${key}` : key;
    if (value && typeof value === "object" && !Array.isArray(value)) {
      keys.push(...collectLeafKeys(value as Record<string, unknown>, full));
    } else {
      keys.push(full);
    }
  }
  return keys.sort();
}

describe("i18n resources", () => {
  it("keeps zh-CN and en translation keys strictly in sync", () => {
    const zhKeys = collectLeafKeys(zhCN.translation);
    const enKeys = collectLeafKeys(en.translation);
    expect(zhKeys).toEqual(enKeys);
  });

  it("resolves explicit language preferences directly", () => {
    expect(resolveEffectiveLanguage("zh-CN")).toBe("zh-CN");
    expect(resolveEffectiveLanguage("en")).toBe("en");
  });
});
