export type NetworkProxyMode = "system" | "direct" | "manual";

export interface NetworkProxyConfig {
  mode: NetworkProxyMode;
  url: string;
}

export const DEFAULT_NETWORK_PROXY: NetworkProxyConfig = {
  mode: "system",
  url: "",
};

export function sanitizeNetworkProxy(
  raw: Partial<NetworkProxyConfig> | null | undefined,
): NetworkProxyConfig {
  const mode: NetworkProxyMode =
    raw?.mode === "direct" || raw?.mode === "manual" || raw?.mode === "system"
      ? raw.mode
      : "system";
  const url = typeof raw?.url === "string" ? raw.url.trim() : "";
  return { mode, url };
}

export function isNetworkProxyEqual(
  a: NetworkProxyConfig,
  b: NetworkProxyConfig,
): boolean {
  return a.mode === b.mode && a.url.trim() === b.url.trim();
}

/**
 * Normalizes a manual proxy URL to `http://` or `https://` and returns null when invalid.
 */
export function normalizeManualProxyUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const withScheme = trimmed.includes("://") ? trimmed : `http://${trimmed}`;
  try {
    const parsed = new URL(withScheme);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    if (!parsed.hostname) return null;
    return parsed.toString().replace(/\/+$/, "");
  } catch {
    return null;
  }
}

/**
 * Resolves the optional `proxy` URL passed to `@tauri-apps/plugin-updater`.
 * In `system` mode we omit `proxy` so the updater uses the OS proxy automatically.
 */
export function resolveUpdaterProxy(
  config: NetworkProxyConfig,
): string | undefined {
  if (config.mode !== "manual") return undefined;
  return normalizeManualProxyUrl(config.url) ?? undefined;
}
