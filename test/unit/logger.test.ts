import { describe, expect, it } from 'vitest';
import type { DestinationStream } from 'pino';
import { createLogger } from '../../src/infrastructure/logging/logger.js';
import { loadConfig } from '../../src/infrastructure/config/config.js';

describe('createLogger redaction policy', () => {
  it('redacts sensitive fields in nested objects and arrays in serialized output', () => {
    const serializedMessages: string[] = [];
    const destination: DestinationStream = {
      write: (message) => serializedMessages.push(message),
    };
    const logger = createLogger(
      loadConfig({ LOG_LEVEL: 'info' }),
      'redaction-test-run',
      destination,
    );
    const sensitiveValues = [
      'root-password-value',
      'header-authorization-value',
      'header-cookie-value',
      'nested-session-value',
      'array-refresh-token-value',
      'nested-array-token-value',
      'case-variant-api-key-value',
      'client-secret-value',
      'uppercase-token-value',
    ];

    logger.info(
      {
        password: sensitiveValues[0],
        request: {
          headers: {
            Authorization: sensitiveValues[1],
            cookie: sensitiveValues[2],
          },
        },
        context: {
          review: {
            session_id: sensitiveValues[3],
          },
        },
        profiles: [
          {
            credentials: {
              refreshToken: sensitiveValues[4],
            },
          },
        ],
        matrix: [[{ token: sensitiveValues[5] }]],
        metadata: {
          API: {
            apiKey: sensitiveValues[6],
            client_secret: sensitiveValues[7],
          },
        },
        credentials: {
          TOKEN: sensitiveValues[8],
        },
        safeField: 'visible-value',
      },
      'redaction policy check',
    );

    expect(serializedMessages).toHaveLength(1);
    const serializedMessage = serializedMessages[0];

    expect(serializedMessage).toBeDefined();
    for (const value of sensitiveValues) {
      expect(serializedMessage).not.toContain(value);
    }
    expect(serializedMessage).toContain('[REDACTED]');

    const record = JSON.parse(serializedMessage ?? '{}') as {
      readonly password?: string;
      readonly request?: {
        readonly headers?: {
          readonly Authorization?: string;
          readonly cookie?: string;
        };
      };
      readonly context?: { readonly review?: { readonly session_id?: string } };
      readonly profiles?: readonly {
        readonly credentials?: { readonly refreshToken?: string };
      }[];
      readonly matrix?: readonly (readonly { readonly token?: string }[])[];
      readonly metadata?: {
        readonly API?: {
          readonly apiKey?: string;
          readonly client_secret?: string;
        };
      };
      readonly credentials?: { readonly TOKEN?: string };
      readonly safeField?: string;
      readonly runId?: string;
      readonly module?: string;
    };

    expect(record.password).toBe('[REDACTED]');
    expect(record.request?.headers?.Authorization).toBe('[REDACTED]');
    expect(record.request?.headers?.cookie).toBe('[REDACTED]');
    expect(record.context?.review?.session_id).toBe('[REDACTED]');
    expect(record.profiles?.[0]?.credentials?.refreshToken).toBe('[REDACTED]');
    expect(record.matrix?.[0]?.[0]?.token).toBe('[REDACTED]');
    expect(record.metadata?.API?.apiKey).toBe('[REDACTED]');
    expect(record.metadata?.API?.client_secret).toBe('[REDACTED]');
    expect(record.credentials?.TOKEN).toBe('[REDACTED]');
    expect(record.safeField).toBe('visible-value');
    expect(record.runId).toBe('redaction-test-run');
    expect(record.module).toBe('bootstrap');
  });
});
