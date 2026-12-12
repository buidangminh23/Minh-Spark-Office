import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
const root = dirname(require.resolve('xlsx'));
const original = 'var mantissa = value / Math.pow(10, exp - 6176);';
const corrected = 'var mantissa = Math.abs(value) / Math.pow(10, exp - 6176);';

for (const name of ['xlsx.js', 'xlsx.mjs']) {
  const file = join(root, name);
  const source = readFileSync(file, 'utf8');
  const start = source.indexOf('function writeDecimal128LE(');
  const end = source.indexOf('\n}', start);
  const body = source.slice(start, end);
  if (start < 0 || end < 0 || !body.includes(original) && !body.includes(corrected)) {
    throw new Error(`Review SheetJS decimal encoding in ${file}`);
  }
  if (body.includes(original)) writeFileSync(file, source.slice(0, start) + body.replace(original, corrected) + source.slice(end));
}
