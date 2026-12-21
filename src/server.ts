import http from 'node:http';
import { app } from './app';
import { checkDatabaseConnection, closeDatabase } from './config/database';
import { env } from './config/env';
import { checkRedisConnection, closeRedis } from './config/redis';
import { closeNotificationQueue } from './jobs';
import { startNotificationWorker, stopNotificationWorker } from './jobs/notification.worker';
import { logger } from './utils/logger';

async function startServer(): Promise<void> {
  await checkDatabaseConnection();
  await checkRedisConnection();
  startNotificationWorker();

  const server = http.createServer(app);
  server.on('error', (error) => {
    logger.fatal({ err: error }, 'HTTP server error');
    process.exit(1);
  });

  let shuttingDown = false;
  const shutdown = (signal: NodeJS.Signals): void => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    logger.info({ signal }, 'Graceful shutdown started');

    const forceTimer = setTimeout(() => {
      logger.error({ timeoutMs: env.SHUTDOWN_TIMEOUT_MS }, 'Graceful shutdown timed out; forcing exit');
      server.closeAllConnections();
      process.exit(1);
    }, env.SHUTDOWN_TIMEOUT_MS);
    forceTimer.unref();

    server.close((closeError) => {
      void (async () => {
        try {
          if (closeError) {
            throw closeError;
          }
          await stopNotificationWorker();
          await closeNotificationQueue();
          await closeDatabase();
          await closeRedis();
          clearTimeout(forceTimer);
          logger.info('Graceful shutdown complete');
          process.exit(0);
        } catch (error) {
          clearTimeout(forceTimer);
          logger.error({ err: error }, 'Error during graceful shutdown');
          process.exit(1);
        }
      })();
    });
    // Stop keep-alive connections from holding the drain open while active
    // requests are given a chance to finish.
    server.closeIdleConnections();
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  server.listen(env.PORT, () => {
    logger.info({ port: env.PORT, nodeEnv: env.NODE_ENV }, 'HTTP server listening');
  });
}

void startServer().catch(async (error: unknown) => {
  logger.fatal({ err: error }, 'Failed to start server');
  await Promise.allSettled([
    stopNotificationWorker(),
    closeNotificationQueue(),
    closeDatabase(),
    closeRedis(),
  ]);
  process.exit(1);
});
