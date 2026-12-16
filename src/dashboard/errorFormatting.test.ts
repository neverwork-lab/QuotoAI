import { describe, expect, it } from "vitest";
import { formatErrorMessage } from "./errorFormatting";

describe("formatErrorMessage", () => {
  it("extracts Error.message", () => {
    expect(formatErrorMessage(new Error("Network timeout"))).toBe(
      "Network timeout",
    );
  });

  it("strips redundant Invalid credential or state prefix", () => {
    expect(
      formatErrorMessage(
        "Invalid credential or state: Codex Desktop is still running.",
      ),
    ).toBe("Codex Desktop is still running.");
    expect(
      formatErrorMessage(
        new Error("invalid credential or state:   Something went wrong  "),
      ),
    ).toBe("Something went wrong");
  });

  it("preserves plain strings and falls back when only prefix exists", () => {
    expect(formatErrorMessage("  Plain failure  ")).toBe("Plain failure");
    expect(formatErrorMessage("Invalid credential or state:")).toBe(
      "Invalid credential or state:",
    );
  });
});
