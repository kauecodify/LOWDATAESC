import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Pool } from 'pg';

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error('DATABASE_URL e obrigatorio para rodar as migracoes.');
    process.exit(1);
  }
  const pool = new Pool({ connectionString: url });
  const file = join(__dirname, '..', 'migrations', '001_split_repasse.sql');
  await pool.query(readFileSync(file, 'utf8'));
  console.log('Migracoes aplicadas: ' + file);
  await pool.end();
}

void main();
