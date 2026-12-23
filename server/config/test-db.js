import { test } from 'node:test';

const integrationTestEnabled =
  process.env.RUN_DB_INTEGRATION_TEST === 'true';

test(
  'database connection uses the application secure configuration',
  {
    skip: !integrationTestEnabled
      ? 'Set RUN_DB_INTEGRATION_TEST=true to run the database integration test'
      : false,
  },
  async () => {
    const { pool, connectDB } = await import('./db.js');

    try {
      const connected = await connectDB();

      if (connected !== true) {
        throw new Error('Database connection was not confirmed.');
      }
    } finally {
      await pool.end();
    }
  }
);
