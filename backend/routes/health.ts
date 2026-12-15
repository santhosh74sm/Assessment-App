import express from 'express';
import { getMongoConnectionInfo } from '../database.ts';

type MongoConnectionInfo = ReturnType<typeof getMongoConnectionInfo>;

export function createHealthRouter(getConnectionInfo = getMongoConnectionInfo) {
  const router = express.Router();

  router.get('/health', (_req, res) => {
    res.status(200).json({ status: 'ok', service: 'Puzzles Assessment Engine' });
  });

  router.get('/api/health', (_req, res) => {
    const info: MongoConnectionInfo = getConnectionInfo();
    res.status(info.isConnected ? 200 : 503).json({
      status: info.isConnected ? 'ok' : 'not_ready',
      service: 'Puzzles Assessment Engine (Node.js + Express)',
      uptime: process.uptime(),
      database: {
        status: info.isConnected ? 'connected' : 'disconnected',
        readyState: info.readyState,
      },
    });
  });

  // Keep this sanitized diagnostic endpoint's response behavior unchanged.
  router.get('/api/database/status', (_req, res) => {
    const info: MongoConnectionInfo = getConnectionInfo();
    res.json({
      status: info.isConnected ? 'connected' : 'disconnected',
      readyState: info.readyState,
    });
  });

  return router;
}
