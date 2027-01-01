import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import { db, utcNowIso } from './server/db';
import { closeMysqlFeeRepository } from './server/services/mysqlFeeRepository';
import apiRouter from './server/routes/api';
import documentsV2Router from './server/routes/documentsV2';
import feesRouter from './server/routes/fees';
import progressionRouter from './server/routes/progression';
import { runPendingMigrations } from './server/services/migrations'; /* SERVER_MIGRATIONS_PATCH_V1 */
import { validateProductionEnvironment } from './server/productionReadiness';
import { financeMutationGuard } from './server/financeMutationGuard';
import { publicSettingsGuard } from './server/publicApiGuard';
import { publicRequestRateLimit } from './server/requestRateLimit';
import paystackRouter from './server/routes/paystack';
import studentClearanceRouter from './server/routes/studentClearance';
import {
  completePaystackTestMockCheckout,
  getPaystackTestMockCheckout,
  isPaystackTestMockEnabled,
  validatePaystackTestMockEnvironment,
} from './server/services/paystackTestMock';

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

  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (IS_PRODUCTION) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    next();
  });

  const corsOriginsRaw = (process.env.CORS_ORIGIN || '').trim();
  const allowedOrigins = productionConfig?.corsOrigins || (corsOriginsRaw
    ? corsOriginsRaw.split(',').map((o) => o.trim()).filter(Boolean)
    : null);

  app.use((req: Request, res: Response, next: NextFunction) => {
    const origin = req.headers.origin;
    if (!allowedOrigins && !IS_PRODUCTION) {
      res.setHeader('Access-Control-Allow-Origin', origin || '*');
    } else if (origin && allowedOrigins && allowedOrigins.includes(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    }
    if (origin && allowedOrigins && !allowedOrigins.includes(origin)) {
      if (req.method === 'OPTIONS') return res.status(403).end();
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, Idempotency-Key');
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  // Read-only inspection: allow frontend assets, block every API endpoint.
  app.use((req: Request, res: Response, next: NextFunction) => {
    const isApiRequest = /^\/api(?:\/|$)/i.test(req.path);

    const isHealthRequest = req.path.toLowerCase() === '/api/health';

    if (
      process.env.EDOCASTI_READ_ONLY_DATA === 'true' &&
      isApiRequest &&
      !isHealthRequest &&
      req.method.toUpperCase() !== 'OPTIONS'
    ) {
      return res.status(403).json({
        success: false,
        message: 'API access is disabled in read-only inspection mode.',
      });
    }

    next();
  });

  app.use(express.json({
    limit: '16mb',
    verify: (req, _res, buffer) => {
      (req as Request & { rawBody?: Buffer }).rawBody = Buffer.from(buffer);
    },
  }));
  app.use(express.urlencoded({ extended: true, limit: '16mb' }));

  // Enforce server-controlled invoice settlement fields and immutable payment history.
  app.use(publicRequestRateLimit);
  app.use(publicSettingsGuard);
  app.use(financeMutationGuard);

  // EDOCASTI_RESPONSE_DURABILITY_GUARD
  // Do not report a successful mutation until queued durable writes are confirmed.
  app.use((req: Request, res: Response, next: NextFunction) => {
    const isMutation = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(
      req.method.toUpperCase()
    );

    if (
      !isMutation ||
      !db.requiresWriteFlush()
    ) {
      next();
      return;
    }

    const originalJson = res.json.bind(res);
    let responseStarted = false;

    res.json = ((body: any) => {
      if (responseStarted) return res;
      responseStarted = true;

      // Preserve validation, authorization and other unsuccessful responses.
      if (res.statusCode >= 400) {
        originalJson(body);
        return res;
      }

      void db.flushPendingWrites()
        .then(() => {
          if (!res.headersSent && !res.writableEnded) {
            originalJson(body);
          }
        })
        .catch((error: unknown) => {
          console.error(
            '[EDOCASTI] Mutation response withheld because persistence could not be confirmed:',
            error instanceof Error ? error.message : 'Unknown persistence error'
          );

          if (!res.headersSent && !res.writableEnded) {
            res.statusCode = 503;
            originalJson({
              success: false,
              message: 'The operation could not be confirmed as persisted. Please check the current record before retrying.',
            });
          } else if (!res.writableEnded) {
            res.end();
          }
        });

      return res;
    }) as Response['json'];

    next();
  });
  app.get('/api/health', async (_req: Request, res: Response) => {
    const readOnlyInspection = process.env.EDOCASTI_READ_ONLY_DATA === 'true';
    const databaseAdapter = db.getDatabaseAdapter();
    const databaseConnected = readOnlyInspection ? false : await db.testDatabaseConnection();
    const persistentStateReady = db.isPersistentStoreReady();
    const ready = !readOnlyInspection && databaseConnected && persistentStateReady;
    const databaseStatus = readOnlyInspection
      ? 'READ_ONLY_INSPECTION'
      : databaseConnected
        ? `${databaseAdapter.toUpperCase()}_CONNECTED`
        : `${databaseAdapter.toUpperCase()}_UNAVAILABLE`;

    res.status(ready ? 200 : 503).json({
      status: ready ? 'UP' : 'NOT_READY',
      database: databaseStatus,
      persistentStateReady,
      service: 'EDOCASTI College Portal API',
      timestamp: utcNowIso(),
    });
  });

  if (isPaystackTestMockEnabled()) {
    app.get('/__e2e/paystack/checkout', (req: Request, res: Response) => {
      const reference = String(req.query.reference || '');
      const attempt = getPaystackTestMockCheckout(reference);
      if (!attempt) return res.status(404).send('Test checkout not found.');
      const safeReference = reference.replace(/[&<>"']/g, (char) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
      })[char] || char);
      const safeEmail = attempt.email.replace(/[&<>"']/g, (char) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
      })[char] || char);
      return res.type('html').send(`<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Paystack Test Checkout</title></head>
<body style="font-family:Arial,sans-serif;background:#f1f5f9;padding:32px;color:#0f172a">
<main style="max-width:480px;margin:40px auto;background:white;padding:28px;border-radius:16px">
<h1>Paystack Test Checkout (Mock)</h1>
<p>This isolated test provider does not charge money and is not a real Paystack page.</p>
<p><strong>Email:</strong> ${safeEmail}</p>
<p><strong>Amount:</strong> NGN ${(attempt.amountKobo / 100).toLocaleString('en-NG')}</p>
<p><strong>Reference:</strong> ${safeReference}</p>
<form method="post" action="/__e2e/paystack/checkout/complete">
<input type="hidden" name="reference" value="${safeReference}">
<button type="submit" style="padding:12px 18px;background:#065f46;color:white;border:0;border-radius:8px;font-weight:bold">Complete test payment</button>
</form>
</main></body></html>`);
    });
    app.post('/__e2e/paystack/checkout/complete', (req: Request, res: Response) => {
      const reference = String(req.body?.reference || '');
      if (!completePaystackTestMockCheckout(reference)) {
        return res.status(404).send('Test checkout not found.');
      }
      return res.redirect(303, `/?portal=admissions&reference=${encodeURIComponent(reference)}`);
    });
  }

  app.use('/api/v1/paystack', paystackRouter);
  app.use('/api/v1/student/clearance', studentClearanceRouter);
  app.use('/api/v1/academic-progression', progressionRouter);
  app.use('/api/v1/documents-v2', documentsV2Router);
  app.use('/api/v1/fees', feesRouter);
  app.use('/api/v1', apiRouter);

  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({
      success: false,
      message: 'API endpoint not found.',
    });
  });

  if (!IS_PRODUCTION) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    const indexHtml = path.join(distDir, 'index.html');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir, { index: false }));
    }
    app.get('*', (_req: Request, res: Response) => {
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(404).send('Frontend build not found.');
      }
    });
  }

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

