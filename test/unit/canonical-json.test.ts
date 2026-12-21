import { describe, expect, it } from 'vitest';
import { canonicalJson } from '../../src/infrastructure/persistence/sqlite/canonical-json.js';

describe('canonicalJson', () => {
  it('sorts object keys recursively while preserving array order', () => {
    expect(
      canonicalJson({
        z: [{ b: 2, a: 1 }],
        a: 'value',
      }),
    ).toBe('{"a":"value","z":[{"a":1,"b":2}]}');

    expect(canonicalJson(['first', 'second'])).not.toBe(canonicalJson(['second', 'first']));
  });

  it('treats objects with different property insertion order as equivalent', () => {
    const first = { outer: { second: 2, first: 1 }, values: [1, 2] };
    const second = { values: [1, 2], outer: { first: 1, second: 2 } };

    expect(canonicalJson(first)).toBe(canonicalJson(second));
  });

  it.each([
    ['undefined', undefined],
    ['bigint', 1n],
    ['function', () => 'value'],
    ['symbol', Symbol('value')],
    ['NaN', Number.NaN],
    ['infinity', Number.POSITIVE_INFINITY],
    ['negative zero', -0],
    ['date instance', new Date('2026-01-01T00:00:00.000Z')],
  ])('rejects unsupported %s values', (_label, value) => {
    expect(() => canonicalJson(value)).toThrow(TypeError);
  });

  it('rejects cycles, sparse arrays, accessors, and symbol properties', () => {
    const cyclic: { self?: unknown } = {};
    cyclic.self = cyclic;

    const sparse: unknown[] = [];
    sparse.length = 1;

    const accessor = Object.defineProperty({}, 'value', {
      enumerable: true,
      get: () => 'not deterministic',
    });
    const symbolProperty = { value: 'ok', [Symbol('hidden')]: 'not JSON' };

    expect(() => canonicalJson(cyclic)).toThrow(TypeError);
    expect(() => canonicalJson(sparse)).toThrow(TypeError);
    expect(() => canonicalJson(accessor)).toThrow(TypeError);
    expect(() => canonicalJson(symbolProperty)).toThrow(TypeError);
  });

  it('does not invoke a toJSON method or silently omit extra array properties', () => {
    let toJsonWasCalled = false;
    const object = Object.defineProperty({}, 'toJSON', {
      enumerable: true,
      value: () => {
        toJsonWasCalled = true;
        return 'coerced';
      },
    });
    const array: unknown[] & { extra?: string } = [];
    array.extra = 'not JSON';

    expect(() => canonicalJson(object)).toThrow(TypeError);
    expect(toJsonWasCalled).toBe(false);
    expect(() => canonicalJson(array)).toThrow(TypeError);
  });
});
