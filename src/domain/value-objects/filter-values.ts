const LANGUAGE_TAG_PATTERN = /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/;

/**
 * Normalizes text used by declarative filters without inferring semantics:
 * trims, collapses whitespace, and lowercases.
 */
export function normalizeComparableText(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * Normalizes and validates a BCP-47-like language tag (for example `es` or `en-US`).
 * Returns undefined for malformed tags.
 */
export function normalizeLanguageTag(value: string): string | undefined {
  const normalized = value.trim().toLowerCase();

  return LANGUAGE_TAG_PATTERN.test(normalized) ? normalized : undefined;
}
