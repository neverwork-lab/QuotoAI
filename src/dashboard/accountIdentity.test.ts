import { describe, expect, it } from "vitest";
import {
  maskAccountLabel,
  resolveAccountPrefix,
  resolveMailboxBrand,
} from "./accountIdentity";

describe("resolveMailboxBrand", () => {
  it("labels Apple private relay and iCloud", () => {
    expect(resolveMailboxBrand("a@privaterelay.appleid.com")).toBe("Apple");
    expect(resolveMailboxBrand("a@icloud.com")).toBe("Apple");
  });

  it("labels Gmail and Outlook", () => {
    expect(resolveMailboxBrand("user@gmail.com")).toBe("Gmail");
    expect(resolveMailboxBrand("user@googlemail.com")).toBe("Gmail");
    expect(resolveMailboxBrand("user@outlook.com")).toBe("Outlook");
    expect(resolveMailboxBrand("user@hotmail.com")).toBe("Outlook");
  });

  it("extracts other mailbox brands", () => {
    expect(resolveMailboxBrand("user@qq.com")).toBe("QQ");
    expect(resolveMailboxBrand("user@yahoo.com")).toBe("Yahoo");
  });
});

describe("resolveAccountPrefix", () => {
  it("prefers account name and keeps mailbox brand", () => {
    expect(resolveAccountPrefix("brightlin", "brightlin@gmail.com")).toEqual({
      label: "brightlin",
      brand: "Gmail",
    });
  });

  it("falls back to email local part", () => {
    expect(resolveAccountPrefix("", "candy@outlook.com")).toEqual({
      label: "candy",
      brand: "Outlook",
    });
  });
});

describe("maskAccountLabel", () => {
  it("keeps ends and stars the middle", () => {
    expect(maskAccountLabel("brightlin008")).toBe("b**********8");
    expect(maskAccountLabel("ab")).toBe("a*");
    expect(maskAccountLabel("a")).toBe("*");
  });
});
