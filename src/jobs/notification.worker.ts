import { Worker } from 'bullmq';
import IORedis from 'ioredis';
import { env } from '../config/env';
import { logger } from '../utils/logger';
import * as usersService from '../modules/users/users.service';
import { NOTIFICATION_QUEUE_NAME, type NotificationJobData } from './index';

let worker: Worker<NotificationJobData> | null = null;
let workerConnection: IORedis | null = null;

export function startNotificationWorker(): Worker<NotificationJobData> {
  if (worker) {
    return worker;
  }

  workerConnection = new IORedis(env.REDIS_URL, {
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
    retryStrategy: (times: number) => Math.min(200 * 2 ** times, 5000),
  });
  workerConnection.on('error', (error: Error) => {
    logger.error({ err: error }, 'Notification worker Redis error');
  });

  worker = new Worker<NotificationJobData>(
    NOTIFICATION_QUEUE_NAME,
    async (job) => {
      const { userId, notification } = job.data;
      await usersService.appendNotification(userId, notification);
      logger.info({ jobId: job.id, userId }, 'Processed user notification job');
    },
    { connection: workerConnection, concurrency: 5 },
  );

  worker.on('failed', (job, error) => {
    logger.error(
      { err: error, jobId: job?.id, attemptsMade: job?.attemptsMade },
      'Notification job failed',
    );
  });
  worker.on('error', (error) => {
    logger.error({ err: error }, 'Notification worker error');
  });

  return worker;
}

export async function stopNotificationWorker(): Promise<void> {
  try {
    if (worker) {
      await worker.close();
      worker = null;
    }
  } finally {
    if (workerConnection) {
      workerConnection.disconnect();
      workerConnection = null;
    }
  }
}
