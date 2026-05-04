// ============================================================================
// BACKEND SERVER - Microgrid Digital Twin
// ============================================================================

import cors from 'cors';
import express from 'express';
import { createServer } from 'http';
import { PrismaClient } from '@prisma/client';
import { Server as SocketIOServer } from 'socket.io';

import { setupRoutes } from './routes';
import { SimulationService } from './services/simulation';
import { setupWebSocket } from './services/websocket';

const prisma = new PrismaClient();
const app = express();
const httpServer = createServer(app);
const configuredFrontendOrigin = process.env.FRONTEND_URL || 'http://localhost:5173';

function isAllowedOrigin(origin: string | undefined): boolean {
  if (!origin) {
    return true;
  }

  if (origin === configuredFrontendOrigin) {
    return true;
  }

  return /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
}

const io = new SocketIOServer(httpServer, {
  cors: {
    origin: (origin, callback) => {
      callback(null, isAllowedOrigin(origin));
    },
    methods: ['GET', 'POST', 'PATCH', 'PUT'],
  },
});

app.use(cors({
  origin: (origin, callback) => {
    callback(null, isAllowedOrigin(origin));
  },
}));
app.use(express.json());

const simulationService = new SimulationService(prisma);

app.get('/health', (_req, res) => {
  res.json({
    status: 'ok',
    service: 'microgrid-digital-twin-backend',
    timestamp: new Date().toISOString(),
  });
});

setupRoutes(app, simulationService);
setupWebSocket(io, simulationService);

app.use((error: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error('[backend] unhandled error:', error);
  res.status(500).json({
    success: false,
    error: error.message || 'Unexpected backend error',
  });
});

const PORT = Number(process.env.PORT || 3001);
const HOST = process.env.HOST || '127.0.0.1';

async function main(): Promise<void> {
  try {
    await prisma.$connect();
    await simulationService.initialize();

    httpServer.listen(PORT, HOST, () => {
      console.log(`[backend] listening on http://${HOST}:${PORT}`);
    });
  } catch (error) {
    console.error('[backend] failed to start:', error);
    process.exit(1);
  }
}

async function shutdown(signal: string): Promise<void> {
  console.log(`[backend] received ${signal}, shutting down`);
  simulationService.stopInternalLoop();
  await prisma.$disconnect();
  process.exit(0);
}

process.on('SIGINT', () => {
  void shutdown('SIGINT');
});

process.on('SIGTERM', () => {
  void shutdown('SIGTERM');
});

void main();
