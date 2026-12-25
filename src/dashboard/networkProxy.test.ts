import { describe, expect, it } from "vitest";
import {
  DEFAULT_NETWORK_PROXY,
  isNetworkProxyEqual,
  normalizeManualProxyUrl,
  resolveUpdaterProxy,
  sanitizeNetworkProxy,
} from "./networkProxy";

describe("networkProxy", () => {
  it("sanitizes unknown or missing configs to system default", () => {
    expect(sanitizeNetworkProxy(undefined)).toEqual(DEFAULT_NETWORK_PROXY);
    expect(
      sanitizeNetworkProxy({
        mode: "manual",
        url: "  http://127.0.0.1:7897 ",
      }),
    ).toEqual({
      mode: "manual",
      url: "http://127.0.0.1:7897",
    });
  });

  it("normalizes bare host:port and rejects unsupported schemes", () => {
    expect(normalizeManualProxyUrl("127.0.0.1:7897")).toBe(
      "http://127.0.0.1:7897",
    );
    expect(normalizeManualProxyUrl("https://127.0.0.1:8443/")).toBe(
      "https://127.0.0.1:8443",
    );
    expect(normalizeManualProxyUrl("   ")).toBeNull();
    expect(normalizeManualProxyUrl("ftp://127.0.0.1:21")).toBeNull();
  });

  it("compares proxy configs ignoring outer whitespace", () => {
    expect(
      isNetworkProxyEqual(
        { mode: "manual", url: "127.0.0.1:7897" },
        { mode: "manual", url: " 127.0.0.1:7897 " },
      ),
    ).toBe(true);
    expect(
      isNetworkProxyEqual(
        { mode: "system", url: "" },
        { mode: "direct", url: "" },
      ),
    ).toBe(false);
  });

  it("resolves updater proxy only for valid manual configs", () => {
    expect(resolveUpdaterProxy({ mode: "system", url: "" })).toBeUndefined();
    expect(
      resolveUpdaterProxy({ mode: "direct", url: "127.0.0.1:7897" }),
    ).toBeUndefined();
    expect(resolveUpdaterProxy({ mode: "manual", url: "127.0.0.1:7897" })).toBe(
      "http://127.0.0.1:7897",
    );
  });
});
