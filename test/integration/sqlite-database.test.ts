import { describe, expect, it } from 'vitest';
import { openSqliteDatabase } from '../../src/infrastructure/persistence/sqlite/database.js';
import { createSqliteTestContext } from '../helpers/sqlite-test-context.js';

describe('SQLite connection configuration', () => {
  it('confirms WAL mode for a file database and memory mode for an in-memory database', () => {
    const context = createSqliteTestContext();
    const memoryDatabase = openSqliteDatabase(':memory:');

    try {
      expect(context.database.pragma('journal_mode', { simple: true })).toBe('wal');
      expect(memoryDatabase.pragma('journal_mode', { simple: true })).toBe('memory');
      expect(context.database.pragma('foreign_keys', { simple: true })).toBe(1);
      expect(context.database.pragma('synchronous', { simple: true })).toBe(2);
    } finally {
      memoryDatabase.close();
      context.dispose();
    }
  });
});
