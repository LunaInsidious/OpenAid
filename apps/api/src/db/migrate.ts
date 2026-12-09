import { readFileSync } from 'node:fs';
import { sql } from './client.js';

await sql.unsafe(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'));
console.log('aid DB schema applied');
await sql.end();
