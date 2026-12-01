import pkg from 'pg';
const { Pool } = pkg;
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.join(__dirname, '../.env') });

const isServerless = Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME);
const databaseUrl = process.env.DATABASE_URL?.trim();
const isLocalUrl = Boolean(databaseUrl && (databaseUrl.includes('localhost') || databaseUrl.includes('127.0.0.1')));
const hasSslParam = Boolean(databaseUrl && /[?&](sslmode|ssl)=/i.test(databaseUrl));

const poolConfig = databaseUrl
  ? {
      connectionString: databaseUrl,
      ...(hasSslParam
        ? {}
        : { ssl: isLocalUrl ? false : { rejectUnauthorized: false } }),
      max: isServerless ? 5 : 20,
      idleTimeoutMillis: isServerless ? 10000 : 30000,
      connectionTimeoutMillis: 10000,
    }
  : {
      host: process.env.PGHOST || '127.0.0.1',
      port: parseInt(process.env.PGPORT || '5433', 10),
      user: process.env.PGUSER || 'postgres',
      password: process.env.PGPASSWORD || '',
      database: process.env.PGDATABASE || 'postgres',
      max: isServerless ? 5 : 20,
      idleTimeoutMillis: isServerless ? 10000 : 30000,
      connectionTimeoutMillis: 5000,
    };

// Reuse pool across warm serverless invocations
const globalForPg = globalThis;
export const pool = globalForPg.__aplPgPool || new Pool(poolConfig);
if (!globalForPg.__aplPgPool) {
  globalForPg.__aplPgPool = pool;
  pool.on('error', (err) => {
    console.error('Unexpected error on idle PostgreSQL client', err);
  });
}

export const query = (text, params) => pool.query(text, params);
