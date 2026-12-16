const REDUNDANT_ERROR_PREFIX = /^invalid credential or state:\s*/i;

export function formatErrorMessage(error: unknown): string {
  const raw = (error instanceof Error ? error.message : String(error)).trim();
  const stripped = raw.replace(REDUNDANT_ERROR_PREFIX, "").trim();
  return stripped || raw;
}
