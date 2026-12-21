import { Queue } from 'bullmq';
import IORedis from 'ioredis';
import { env } from '../config/env';
import { logger } from '../utils/logger';
import type { UserNotification } from '../modules/users/users.types';

export const NOTIFICATION_QUEUE_NAME = 'notifications';

export interface NotificationJobData {
  userId: number;
  notification: UserNotification;
}

let notificationQueue: Queue<NotificationJobData> | null = null;
let queueConnection: IORedis | null = null;

function getNotificationQueue(): Queue<NotificationJobData> {
  if (!notificationQueue) {
    queueConnection = new IORedis(env.REDIS_URL, {
      maxRetriesPerRequest: 1,
      enableReadyCheck: false,
      retryStrategy: (times: number) => (times > 3 ? null : 200),
    });
    queueConnection.on('error', (error: Error) => {
      logger.error({ err: error }, 'Notification queue Redis error');
    });
    notificationQueue = new Queue<NotificationJobData>(NOTIFICATION_QUEUE_NAME, {
      connection: queueConnection,
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: 'exponential', delay: 1000 },
        removeOnComplete: 100,
        removeOnFail: 500,
      },
    });
  }
  return notificationQueue;
}

export async function enqueueNotificationJob(
  data: NotificationJobData,
  jobId?: string,
): Promise<void> {
  await getNotificationQueue().add('user-notification', data, jobId ? { jobId } : {});
}

export async function closeNotificationQueue(): Promise<void> {
  try {
    if (notificationQueue) {
      await notificationQueue.close();
      notificationQueue = null;
    }
  } finally {
    if (queueConnection) {
      queueConnection.disconnect();
      queueConnection = null;
    }
  }
}
