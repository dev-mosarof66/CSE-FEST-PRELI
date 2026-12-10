import { readdirSync } from 'node:fs';

const dir = new URL('.', import.meta.url);
const files = readdirSync(dir)
  .filter((f) => f.endsWith('.test.js'))
  .sort();

for (const file of files) {
  await import(new URL(file, dir).href);
}
