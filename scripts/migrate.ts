/**
 * Migration CLI.
 *
 * Connects through the same factory the app uses, so the schema this prints is
 * exactly the schema the application will run against. Exits non-zero on
 * failure so CI and deploy scripts can gate on it.
 */
import { createDataLayer } from '../src/db';
import { migrate } from '../src/db/migrate';

interface TableRow {
  table_name: string;
}

async function main(): Promise<void> {
  const layer = await createDataLayer();
  const applied = await migrate(layer.db, layer.dialect);

  const tables = await layer.db.query<TableRow>(
    `select table_name
       from information_schema.tables
      where table_schema = 'public' and table_type = 'BASE TABLE'
      order by table_name`,
  );

  process.stdout.write(`dialect: ${layer.dialect.name}\n`);
  process.stdout.write(`migrations applied: ${applied.join(', ') || '(none)'}\n`);
  process.stdout.write(`tables (${tables.rows.length}):\n`);
  for (const row of tables.rows) {
    process.stdout.write(`  - ${row.table_name}\n`);
  }

  await layer.db.close();
}

main().catch((error: unknown) => {
  process.stderr.write(
    `migration failed: ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exitCode = 1;
});
