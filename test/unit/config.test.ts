import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/infrastructure/config/config.js';
import { ConfigurationError } from '../../src/infrastructure/errors/configuration-error.js';

describe('loadConfig', () => {
  it('provides validated defaults and normalizes the database path', () => {
    const config = loadConfig({});

    expect(config.NODE_ENV).toBe('development');
    expect(config.LOG_LEVEL).toBe('info');
    expect(config.DATABASE_PATH).toBe(resolve('./data/social-discovery.sqlite'));
  });

  it('normalizes supplied values', () => {
    const config = loadConfig({
      NODE_ENV: 'test',
      LOG_LEVEL: 'debug',
      DATABASE_PATH: '  ./data/test.sqlite  ',
    });

    expect(config.NODE_ENV).toBe('test');
    expect(config.LOG_LEVEL).toBe('debug');
    expect(config.DATABASE_PATH).toBe(resolve('./data/test.sqlite'));
  });

  it('reports invalid values with a configuration-specific error', () => {
    expect(() => loadConfig({ LOG_LEVEL: 'verbose' })).toThrow(ConfigurationError);
    expect(() => loadConfig({ NODE_ENV: 'invalid' })).toThrow(/Invalid application configuration/);
  });
});
