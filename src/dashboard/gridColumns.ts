import type { CardTheme } from "./cardAppearance";

const MAX_RELAXED_CARD_WIDTH = 460;

/**
 * Computes balanced grid columns for the ungrouped account view so cards stay
 * compact and consistent across narrow windows, 1080p, 1440p, and 4K viewports
 * without stretching cards excessively when counts are small or uneven.
 */
export function resolveSymmetricColumns(
  count: number,
  containerWidth: number,
  cardTheme: CardTheme,
): number {
  const minCardWidth =
    containerWidth < 680
      ? 224
      : containerWidth < 1360
        ? 256
        : cardTheme === "modern" || containerWidth >= 1900
          ? 305
          : 268;
  const gap = containerWidth < 680 ? 10 : 14;
  const colCap = 6;
  const maxCols = Math.max(
    1,
    Math.min(colCap, Math.floor((containerWidth + gap) / (minCardWidth + gap))),
  );
  if (count <= 1) return 1;
  // Keep normal card widths (like grouped auto-fill) when fewer cards than maxCols exist.
  if (count <= maxCols) return maxCols;

  const maxRemainder = count % maxCols;
  if (maxRemainder === 0) return maxCols;

  // Consider stepping down by at most 1 column (only when maxCols >= 4 so
  // compact 3-column windows never collapse into 2 wide cards).
  if (maxCols >= 4) {
    const altCols = maxCols - 1;
    const altCardWidth = (containerWidth - gap * (altCols - 1)) / altCols;
    if (altCardWidth <= MAX_RELAXED_CARD_WIDTH) {
      const altRemainder = count % altCols;
      if (altRemainder === 0) return altCols;
      if (maxRemainder === 1 && altRemainder > maxRemainder) return altCols;
    }
  }

  return maxCols;
}
