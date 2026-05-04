import type { Application } from 'express';
import { Router } from 'express';
import { z } from 'zod';

import type {
  BessControlPayload,
  ControllerParams,
  ControllerState,
  DataSourceConfiguration,
  DeviceTogglePayload,
  LoadUpdatePayload,
  TopologyLayoutPayload,
  WeatherUpdatePayload,
} from 'shared';

import { SimulationService } from '../services/simulation';

const weatherSchema = z.object({
  irradiance: z.number().min(0).max(1000).optional(),
  windSpeed: z.number().min(0).max(35).optional(),
  temperature: z.number().min(-40).max(60).optional(),
  cloudCover: z.number().min(0).max(1).optional(),
  weatherAuto: z.boolean().optional(),
});

const settingsSchema = z.object({
  weatherAuto: z.boolean().optional(),
  loadAuto: z.boolean().optional(),
});

const loadSchema = z.object({
  load: z.enum(['buildingLoad', 'ccgLoad', 'evLoad']),
  value: z.number().min(0).max(200),
});

const deviceSchema = z.object({
  device: z.enum(['pv1', 'pv2', 'wind', 'diesel']),
  enabled: z.boolean(),
});

const bessSchema = z.object({
  mode: z.enum(['auto', 'idle', 'charge', 'discharge']),
  setpoint: z.number().min(0).max(100).optional(),
});

const controllerSchema = z.object({
  type: z.enum(['pid', 'adaptive', 'mpc', 'rl', 'droop', 'fuzzy', 'hysteresis']).optional(),
  goal: z.enum(['balance', 'economic', 'carbon', 'peak', 'self']).optional(),
  active: z.boolean().optional(),
  params: z.any().optional(),
});

const topologySchema = z.object({
  buses: z.array(z.object({
    id: z.number(),
    name: z.string(),
    voltage: z.number(),
    x: z.number(),
    y: z.number(),
    type: z.enum(['grid', 'main', 'panel', 'transformer', 'generator', 'storage', 'load']),
    voltagePu: z.number().optional(),
  })),
  viewport: z.object({
    zoom: z.number().optional(),
    panX: z.number().optional(),
    panY: z.number().optional(),
  }).partial().optional(),
});

const dataSourceSchema = z.object({
  name: z.string().min(1).optional(),
  mode: z.enum(['simulation', 'external', 'hybrid']).optional(),
  enabled: z.boolean().optional(),
  endpoint: z.string().url().nullable().optional(),
  pollingIntervalMs: z.number().min(1000).max(600000).optional(),
  fieldMap: z.any().optional(),
  headers: z.record(z.string()).optional(),
});

function parseBody<T>(schema: z.ZodSchema<T>, body: unknown): T {
  return schema.parse(body);
}

export function setupRoutes(app: Application, simulationService: SimulationService): void {
  const router = Router();

  router.get('/system/snapshot', (_req, res) => {
    res.json({ success: true, data: simulationService.getSnapshot() });
  });

  router.get('/system/history', async (req, res, next) => {
    try {
      const limit = Number(req.query.limit ?? 120);
      const data = await simulationService.getHistory(limit);
      res.json({ success: true, data });
    } catch (error) {
      next(error);
    }
  });

  router.get('/system/runs', async (req, res, next) => {
    try {
      const limit = Number(req.query.limit ?? 12);
      const data = await simulationService.getRuns(limit);
      res.json({ success: true, data });
    } catch (error) {
      next(error);
    }
  });

  router.get('/system/export.csv', async (req, res, next) => {
    try {
      const limit = Number(req.query.limit ?? 720);
      const csv = await simulationService.exportHistoryCsv(limit);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="microgrid-history.csv"');
      res.send(csv);
    } catch (error) {
      next(error);
    }
  });

  router.post('/simulation/start', async (_req, res, next) => {
    try {
      const data = await simulationService.start();
      res.json({ success: true, data });
    } catch (error) {
      next(error);
    }
  });

  router.post('/simulation/stop', async (_req, res, next) => {
    try {
      const data = await simulationService.stop();
      res.json({ success: true, data });
    } catch (error) {
      next(error);
    }
  });

  router.post('/simulation/reset', async (_req, res, next) => {
    try {
      const data = await simulationService.reset();
      res.json({ success: true, data });
    } catch (error) {
      next(error);
    }
  });

  router.patch('/control/weather', async (req, res, next) => {
    try {
      const payload = parseBody<WeatherUpdatePayload>(weatherSchema, req.body);
      const data = await simulationService.setWeather(payload);
      res.json({ success: true, data });
    } catch (error) {
      next(error);
    }
  });

  router.patch('/control/settings', async (req, res, next) => {
    try {
      const payload = parseBody(settingsSchema, req.body);
      const data = await simulationService.setSettings(payload);
      res.json({ success: true, data });
    } catch (error) {
      next(error);
    }
  });

  router.patch('/control/load', async (req, res, next) => {
    try {
      const payload = parseBody<LoadUpdatePayload>(loadSchema, req.body);
      const data = await simulationService.setLoad(payload);
      res.json({ success: true, data });
    } catch (error) {
      next(error);
    }
  });

  router.patch('/control/device', async (req, res, next) => {
    try {
      const payload = parseBody<DeviceTogglePayload>(deviceSchema, req.body);
      const data = await simulationService.toggleDevice(payload);
      res.json({ success: true, data });
    } catch (error) {
      next(error);
    }
  });

  router.patch('/control/bess', async (req, res, next) => {
    try {
      const payload = parseBody<BessControlPayload>(bessSchema, req.body);
      const data = await simulationService.setBessControl(payload);
      res.json({ success: true, data });
    } catch (error) {
      next(error);
    }
  });

  router.patch('/control/controller', async (req, res, next) => {
    try {
      const payload = parseBody<Partial<ControllerState> & { params?: Partial<ControllerParams> }>(controllerSchema, req.body);
      const data = await simulationService.setController(payload);
      res.json({ success: true, data });
    } catch (error) {
      next(error);
    }
  });

  router.get('/topology', async (_req, res, next) => {
    try {
      const data = await simulationService.getTopology();
      res.json({ success: true, data });
    } catch (error) {
      next(error);
    }
  });

  router.put('/topology', async (req, res, next) => {
    try {
      const payload = parseBody<TopologyLayoutPayload>(topologySchema, req.body);
      const data = await simulationService.setTopology(payload);
      res.json({ success: true, data });
    } catch (error) {
      next(error);
    }
  });

  router.get('/data-source', async (_req, res, next) => {
    try {
      const data = await simulationService.getDataSource();
      res.json({ success: true, data });
    } catch (error) {
      next(error);
    }
  });

  router.put('/data-source', async (req, res, next) => {
    try {
      const payload = parseBody<Partial<DataSourceConfiguration>>(dataSourceSchema, req.body);
      const data = await simulationService.setDataSource(payload);
      res.json({ success: true, data });
    } catch (error) {
      next(error);
    }
  });

  app.use('/api', router);
}
