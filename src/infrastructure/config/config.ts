import { resolve } from 'node:path';
import * as z from 'zod';
import { ConfigurationError } from '../errors/configuration-error.js';

const configurationSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'silent']).default('info'),
  DATABASE_PATH: z.string().trim().min(1).default('./data/social-discovery.sqlite'),
});

export type AppConfig = z.infer<typeof configurationSchema> & {
  readonly DATABASE_PATH: string;
};

export function loadConfig(environment: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = configurationSchema.safeParse(environment);

  if (!parsed.success) {
    throw new ConfigurationError(
      `Invalid application configuration:\n${z.prettifyError(parsed.error)}`,
      { cause: parsed.error },
    );
  }

  return {
    ...parsed.data,
    DATABASE_PATH:
      parsed.data.DATABASE_PATH === ':memory:'
        ? parsed.data.DATABASE_PATH
        : resolve(parsed.data.DATABASE_PATH),
  };
}
