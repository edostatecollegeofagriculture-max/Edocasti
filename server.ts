import 'dotenv/config';
import express from 'express';
import { db } from './server/db';
import { closeMysqlFeeRepository } from './server/services/mysqlFeeRepository';
import { runPendingMigrations } from './server/services/migrations'; /* SERVER_MIGRATIONS_PATCH_V1 */
import { validateProductionEnvironment } from './server/productionReadiness';
import { validatePaystackTestMockEnvironment } from './server/services/paystackTestMock';
import { createApp } from './server/app';

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1';
const IS_PRODUCTION = process.env.NODE_ENV === 'production';

async function startServer() {
  validatePaystackTestMockEnvironment();
  const productionConfig = validateProductionEnvironment();
  if (process.env.EDOCASTI_READ_ONLY_DATA !== 'true') {
    if (db.getDatabaseAdapter() === 'postgres') await runPendingMigrations();
    await db.initializePersistentStore();
  } else {
    console.log('[EDOCASTI] Read-only inspection: persistent-store initialization and migrations skipped.');
  }

  const app = await createApp({}, productionConfig);
  const server = app.listen(PORT, HOST, () => {
    console.log(`[EDOCASTI] Server listening on http://${HOST}:${PORT} (${IS_PRODUCTION ? 'production' : 'development'})`);
  });

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[EDOCASTI] ${signal} received; stopping new requests and flushing durable writes.`);

    server.close(async (serverError) => {
      let shutdownFailed = Boolean(serverError);
      if (serverError) {
        console.error('[EDOCASTI] HTTP server shutdown error:', serverError.message);
      }
      try {
        await db.flushPendingWrites();
      } catch (error) {
        shutdownFailed = true;
        console.error(
          '[EDOCASTI] Pending writes could not be confirmed during shutdown:',
          error instanceof Error ? error.message : 'Unknown persistence error'
        );
      }
      try {
        await closeMysqlFeeRepository();
        await db.closePersistentStore();
      } catch (error) {
        shutdownFailed = true;
        console.error(
          '[EDOCASTI] Persistent store close failed:',
          error instanceof Error ? error.message : 'Unknown close error'
        );
      }
      process.exitCode = shutdownFailed ? 1 : 0;
      console.log('[EDOCASTI] Graceful shutdown completed.');
    });
  };

  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT', () => shutdown('SIGINT'));
}

startServer().catch((err) => {
  console.error('[EDOCASTI] Failed to start server:', err);
  process.exit(1);
});
