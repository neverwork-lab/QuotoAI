import { describe, expect, it } from "vitest";
import { resolveSymmetricColumns } from "./gridColumns";

describe("resolveSymmetricColumns", () => {
  it("uses 3 columns in compact ~820px windows instead of 2 wide cards", () => {
    expect(resolveSymmetricColumns(10, 820, "modern")).toBe(3);
  });

  it("uses 5 columns for 10 cards on a 1920px desktop viewport instead of collapsing to 2", () => {
    expect(resolveSymmetricColumns(10, 1702, "modern")).toBe(5);
  });

  it("uses 4 columns for 10 cards on a 1440px viewport instead of collapsing to 2", () => {
    expect(resolveSymmetricColumns(10, 1376, "modern")).toBe(4);
  });

  it("steps down by 1 column for even rows when card width stays reasonable", () => {
    expect(resolveSymmetricColumns(8, 1702, "modern")).toBe(4);
    expect(resolveSymmetricColumns(10, 2300, "modern")).toBe(5);
  });

  it("keeps normal card widths instead of stretching when filtered count is small", () => {
    expect(resolveSymmetricColumns(1, 1702, "modern")).toBe(1);
    expect(resolveSymmetricColumns(3, 1702, "modern")).toBe(5);
    expect(resolveSymmetricColumns(6, 520, "modern")).toBe(2);
  });
});
