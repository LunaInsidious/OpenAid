import postgres from 'postgres';
import { requireEnv } from '../env.js';

// numeric columns come back as strings (postgres.js default): money never touches floats.
export const sql = postgres(requireEnv('AID_DATABASE_URL'), { onnotice: () => {} });
export type Sql = typeof sql;
export type Tx = postgres.TransactionSql;
