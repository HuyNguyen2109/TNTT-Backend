import type { Request, Response } from 'express';
import * as healthService from './health.service';

export async function getHealth(_req: Request, res: Response): Promise<void> {
  const health = await healthService.getHealth();
  const isHealthy = health.status === 'ok';
  res.status(isHealthy ? 200 : 503).json({ success: isHealthy, data: health });
}
