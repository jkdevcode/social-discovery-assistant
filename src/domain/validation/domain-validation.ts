/**
 * Normalizes a valid date-time string to UTC ISO-8601.
 * Returns undefined when the value is not a valid date.
 */
export function normalizeIsoTimestamp(value: string): string | undefined {
  const milliseconds = Date.parse(value);

  return Number.isFinite(milliseconds) ? new Date(milliseconds).toISOString() : undefined;
}

/**
 * Trims required text and rejects empty values, excessive length, and control characters.
 * Returns undefined when the value is invalid.
 */
export function normalizeRequiredText(value: string, maxLength: number): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }

  const normalized = value.trim();

  if (
    normalized.length === 0 ||
    normalized.length > maxLength ||
    containsControlCharacters(normalized)
  ) {
    return undefined;
  }

  return normalized;
}

export function containsControlCharacters(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);

    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }

  return false;
}

export function isStringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}
