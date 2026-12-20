import { copyFile, mkdir, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = fileURLToPath(new URL('../', import.meta.url));
const migrationsSource = join(projectRoot, 'migrations');
const migrationsTarget = join(projectRoot, 'dist', 'migrations');

await mkdir(migrationsTarget, { recursive: true });

for (const fileName of await readdir(migrationsSource)) {
  if (fileName.endsWith('.sql')) {
    await copyFile(join(migrationsSource, fileName), join(migrationsTarget, fileName));
  }
}

await copyFile(join(projectRoot, 'package.json'), join(projectRoot, 'dist', 'package.json'));
