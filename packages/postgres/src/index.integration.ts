import assert from 'node:assert';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { before, after, beforeEach, describe, it } from 'node:test';
import postgres, { type Sql } from 'postgres';
import type { MigrationMetadata } from '@emigrate/types';
import { startDatabase, stopDatabase } from './tests/database.js';
import { createPostgresLoader } from './index.js';

let db: { port: number; host: string };
let sql: Sql;
let cwd: string;

const directory = 'migrations';

const connection = () => ({
  host: db.host,
  port: db.port,
  user: 'emigrate',
  password: 'emigrate',
  database: 'emigrate',
});

describe('emigrate-postgres', async () => {
  before(
    async () => {
      db = await startDatabase();
      sql = postgres({ ...connection(), onnotice: () => undefined });
      cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'emigrate-postgres-'));
      await fs.mkdir(path.join(cwd, directory));
    },
    { timeout: 60_000 },
  );

  after(
    async () => {
      await sql?.end();
      await fs.rm(cwd, { recursive: true, force: true });
      await stopDatabase();
    },
    { timeout: 10_000 },
  );

  beforeEach(async () => {
    await sql`DROP TABLE IF EXISTS users`;
  });

  const tableExists = async (table: string) => {
    const [row] = await sql<Array<{ exists: boolean }>>`SELECT to_regclass(${table}) IS NOT NULL AS exists`;

    return row?.exists;
  };

  const countUsers = async () => {
    const [row] = await sql<Array<{ count: number }>>`SELECT count(*)::int AS count FROM users`;

    return row?.count;
  };

  const runMigration = async (name: string, content: string, options: { transaction?: boolean } = {}) => {
    const migration = toMigration(cwd, directory, name);
    await fs.writeFile(migration.filePath, content);

    const loader = createPostgresLoader({ connection: connection(), ...options });
    const run = await loader.loadMigration(migration);

    assert.ok(run, 'The migration should be loadable by the postgres loader');

    await run();
  };

  const failingMigration = `
/** @param {import('@emigrate/postgres').Sql} sql */
export const up = async (sql) => {
  await sql\`CREATE TABLE users (id int primary key)\`;
  await sql\`INSERT INTO users (id) VALUES (1), (1)\`;
};
`;

  describe('loader transactions', async () => {
    it('rolls back every statement of a failing migration', async () => {
      await assert.rejects(runMigration('001_failing.js', failingMigration), /duplicate key value/);

      assert.strictEqual(await tableExists('users'), false, 'No partial changes should be left behind');
    });

    it('commits the statements of a successful migration', async () => {
      await runMigration(
        '002_successful.js',
        `
/** @param {import('@emigrate/postgres').Sql} sql */
export const up = async (sql) => {
  await sql\`CREATE TABLE users (id int primary key)\`;
  await sql\`INSERT INTO users (id) VALUES (1), (2)\`;
};
`,
      );

      assert.strictEqual(await countUsers(), 2);
    });

    it('lets a migration opt out of the transaction by exporting transaction = false', async () => {
      await runMigration(
        '003_concurrently.js',
        `
export const transaction = false;

/** @param {import('@emigrate/postgres').Sql} sql */
export const up = async (sql) => {
  await sql\`CREATE TABLE users (id int)\`;
  await sql\`CREATE INDEX CONCURRENTLY users_id_idx ON users (id)\`;
};
`,
      );

      assert.strictEqual(await tableExists('users_id_idx'), true);
    });

    it('rejects statements that cannot run in a transaction unless the migration opts out', async () => {
      await assert.rejects(
        runMigration(
          '004_concurrently.js',
          `
/** @param {import('@emigrate/postgres').Sql} sql */
export const up = async (sql) => {
  await sql\`CREATE TABLE users (id int)\`;
  await sql\`CREATE INDEX CONCURRENTLY users_id_idx ON users (id)\`;
};
`,
        ),
        /cannot run inside a transaction block/,
      );

      assert.strictEqual(await tableExists('users'), false);
    });

    it('keeps the previous behavior when the transaction option is disabled', async () => {
      await assert.rejects(runMigration('005_failing.js', failingMigration, { transaction: false }), /duplicate key/);

      assert.strictEqual(await tableExists('users'), true, 'The first statement is not rolled back');
    });

    it('supports migrations that call sql.begin() themselves', async () => {
      await runMigration(
        '006_begin.js',
        `
/** @param {import('@emigrate/postgres').Sql} sql */
export const up = async (sql) => {
  await sql.begin(async (sql) => {
    await sql\`CREATE TABLE users (id int primary key)\`;
    await sql\`INSERT INTO users (id) VALUES (1)\`;
  });
};
`,
      );

      assert.strictEqual(await countUsers(), 1);
    });

    it('rolls back an inner sql.begin() block when the migration fails afterwards', async () => {
      await assert.rejects(
        runMigration(
          '007_begin_failing.js',
          `
/** @param {import('@emigrate/postgres').Sql} sql */
export const up = async (sql) => {
  await sql.begin(async (sql) => {
    await sql\`CREATE TABLE users (id int primary key)\`;
  });
  await sql\`INSERT INTO users (id) VALUES (1), (1)\`;
};
`,
        ),
        /duplicate key value/,
      );

      assert.strictEqual(await tableExists('users'), false);
    });

    it('explains how to opt out when sql.begin() is called with options', async () => {
      await assert.rejects(
        runMigration(
          '008_begin_options.js',
          `
/** @param {import('@emigrate/postgres').Sql} sql */
export const up = async (sql) => {
  await sql.begin('isolation level serializable', async (sql) => {
    await sql\`CREATE TABLE users (id int primary key)\`;
  });
};
`,
        ),
        /export `transaction = false`/,
      );

      assert.strictEqual(await tableExists('users'), false);
    });

    it('runs .sql migrations atomically', async () => {
      await assert.rejects(
        runMigration(
          '009_failing.sql',
          'CREATE TABLE users (id int primary key);\nINSERT INTO users (id) VALUES (1), (1);\n',
        ),
        /duplicate key value/,
      );

      assert.strictEqual(await tableExists('users'), false);
    });
  });
});

function toMigration(cwd: string, directory: string, name: string): MigrationMetadata {
  return {
    name,
    filePath: `${cwd}/${directory}/${name}`,
    relativeFilePath: `${directory}/${name}`,
    extension: path.extname(name),
    directory,
    cwd,
  };
}
