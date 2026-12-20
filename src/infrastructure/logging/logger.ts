import { randomUUID } from 'node:crypto';
import pino, { type DestinationStream, type Logger } from 'pino';
import type { AppConfig } from '../config/config.js';

const SENSITIVE_LOG_FIELD_NAMES = [
  'password',
  'Password',
  'PASSWORD',
  'passphrase',
  'Passphrase',
  'PASSPHRASE',
  'token',
  'Token',
  'TOKEN',
  'accessToken',
  'AccessToken',
  'access_token',
  'ACCESS_TOKEN',
  'refreshToken',
  'RefreshToken',
  'refresh_token',
  'REFRESH_TOKEN',
  'apiKey',
  'ApiKey',
  'api_key',
  'API_KEY',
  'clientSecret',
  'ClientSecret',
  'client_secret',
  'CLIENT_SECRET',
  'secret',
  'secretKey',
  'secret_key',
  'SECRET',
  'SECRET_KEY',
  'authorization',
  'Authorization',
  'AUTHORIZATION',
  'cookie',
  'Cookie',
  'COOKIE',
  'cookies',
  'Cookies',
  'COOKIES',
  'session',
  'Session',
  'SESSION',
  'sessionId',
  'SessionId',
  'session_id',
  'SESSION_ID',
] as const;

const MAX_NESTED_CONTAINERS = 3;

function createRedactionPaths(): string[] {
  let prefixes = [''];
  const paths: string[] = [];

  for (let depth = 0; depth <= MAX_NESTED_CONTAINERS; depth += 1) {
    for (const prefix of prefixes) {
      for (const fieldName of SENSITIVE_LOG_FIELD_NAMES) {
        paths.push(`${prefix}${fieldName}`);
      }
    }

    prefixes = prefixes.flatMap((prefix) => [`${prefix}*.`, `${prefix}[*].`]);
  }

  return [...new Set(paths)];
}

const REDACTED_FIELDS = createRedactionPaths();

export function createLogger(
  config: AppConfig,
  runId: string = randomUUID(),
  destination?: DestinationStream,
): Logger {
  const options = {
    level: config.LOG_LEVEL,
    timestamp: pino.stdTimeFunctions.isoTime,
    base: { service: 'social-discovery-assistant' },
    redact: {
      paths: REDACTED_FIELDS,
      censor: '[REDACTED]',
    },
  };
  const logger = destination === undefined ? pino(options) : pino(options, destination);

  return logger.child({ module: 'bootstrap', runId });
}
