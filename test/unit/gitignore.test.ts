import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { describe, expect, it } from 'vitest';

const GITIGNORE_CONTENT = readFileSync(new URL('../../.gitignore', import.meta.url), 'utf8');
const GITIGNORE_PATTERNS = new Set(
  GITIGNORE_CONTENT.split(/\r?\n/).filter((line) => line.startsWith('*')),
);

describe('SQLite sidecar ignore policy', () => {
  it.each([
    ['data/social-discovery.sqlite-wal', '*-wal'],
    ['backups/other-profile-store.sqlite-shm', '*-shm'],
    ['data/social-discovery.sqlite-journal', '*-journal'],
    ['other/secondary.db-wal', '*-wal'],
    ['other/secondary.db-shm', '*-shm'],
    ['other/secondary.db-journal', '*-journal'],
  ])('covers %s with the extension-wide pattern', (filePath, pattern) => {
    const fileName = basename(filePath);

    expect(GITIGNORE_PATTERNS.has(pattern)).toBe(true);
    expect(fileName.endsWith(pattern.slice(1))).toBe(true);
  });
});
