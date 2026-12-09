import { fileURLToPath } from 'node:url';
import { isAbsolute, resolve } from 'node:path';

const repoRoot = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../..');

export function requireEnv(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`environment variable ${name} is required (see .env.example)`);
  return v;
}

/** Env var holding a path; relative paths are resolved against the repo root. */
export function requirePathEnv(name: string): string {
  const v = requireEnv(name);
  return isAbsolute(v) ? v : resolve(repoRoot, v);
}
