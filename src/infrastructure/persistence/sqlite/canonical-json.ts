/**
 * Encodes JSON-safe values with recursively sorted object keys.
 * Arrays retain their order. Unsupported values are rejected instead of being
 * silently omitted or coerced by JSON.stringify.
 */
export function canonicalJson(value: unknown): string {
  return encode(value, new Set<object>(), 0);
}

const MAX_DEPTH = 100;

function encode(value: unknown, ancestors: Set<object>, depth: number): string {
  if (depth > MAX_DEPTH) {
    throw new TypeError('Canonical JSON value exceeds the maximum nesting depth.');
  }

  if (value === null) {
    return 'null';
  }

  if (typeof value === 'string') {
    return JSON.stringify(value);
  }

  if (typeof value === 'boolean') {
    return value ? 'true' : 'false';
  }

  if (typeof value === 'number') {
    if (!Number.isFinite(value) || Object.is(value, -0)) {
      throw new TypeError('Canonical JSON numbers must be finite and cannot be negative zero.');
    }

    return JSON.stringify(value);
  }

  if (typeof value !== 'object') {
    throw new TypeError('Canonical JSON does not support this value.');
  }

  if (ancestors.has(value)) {
    throw new TypeError('Canonical JSON does not support cyclic values.');
  }

  ancestors.add(value);

  try {
    if (Array.isArray(value)) {
      return encodeArray(value, ancestors, depth);
    }

    return encodeObject(value, ancestors, depth);
  } finally {
    ancestors.delete(value);
  }
}

function encodeArray(value: readonly unknown[], ancestors: Set<object>, depth: number): string {
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string') {
      throw new TypeError('Canonical JSON arrays cannot contain symbol properties.');
    }

    if (key === 'length') {
      continue;
    }

    if (!/^(0|[1-9]\d*)$/.test(key) || Number(key) >= value.length) {
      throw new TypeError('Canonical JSON arrays cannot contain extra properties.');
    }
  }

  const elements: string[] = [];

  for (let index = 0; index < value.length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));

    if (descriptor === undefined || !descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) {
      throw new TypeError('Canonical JSON arrays cannot contain holes or accessors.');
    }

    elements.push(encode(descriptor.value, ancestors, depth + 1));
  }

  return `[${elements.join(',')}]`;
}

function encodeObject(value: object, ancestors: Set<object>, depth: number): string {
  const prototype = Object.getPrototypeOf(value);

  if (prototype !== Object.prototype && prototype !== null) {
    throw new TypeError('Canonical JSON objects must be plain objects.');
  }

  const keys = Reflect.ownKeys(value);

  if (keys.some((key) => typeof key !== 'string')) {
    throw new TypeError('Canonical JSON objects cannot contain symbol properties.');
  }

  const entries = (keys as string[]).sort().map((key) => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);

    if (descriptor === undefined || !descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) {
      throw new TypeError('Canonical JSON objects cannot contain hidden properties or accessors.');
    }

    return `${JSON.stringify(key)}:${encode(descriptor.value, ancestors, depth + 1)}`;
  });

  return `{${entries.join(',')}}`;
}
