import { EventEmitter } from 'events';

import {
  ConnectionState,
  ControllerKind,
  ControlProfile,
  DataSource,
  HttpMethod,
  OptimizationGoal,
  Prisma,
  PrismaClient,
  RunStatus,
  SimulationSourceMode,
  TelemetryPoint as PrismaTelemetryPoint,
  TopologyLayout,
} from '@prisma/client';

// Prisma's `InputJsonValue` requires an index signature; named domain types
// don't satisfy it. This shim casts a typed value through `unknown` so we can
// hand domain objects to JSON columns without polluting the call sites.
const asJson = <T>(value: T): Prisma.InputJsonValue =>
  value as unknown as Prisma.InputJsonValue;
import { z } from 'zod';
import {
  DEFAULT_CONTROLLER_PARAMS,
  MicrogridEngine,
  createDefaultDataSourceConfig,
  createDefaultTopology,
  type AlertEvent,
  type BessControlPayload,
  type ControllerParams,
  type ControllerState,
  type DataSourceConfiguration,
  type DataSourceStatus,
  type DeviceTogglePayload,
  type ExternalDataPatch,
  type HistoricalAggregate,
  type LoadUpdatePayload,
  type SimulationRunSummary,
  type SimulationSettings,
  type SimulationSourceMode as SourceMode,
  type SystemSnapshot,
  type TelemetryPoint,
  type TopologyLayoutPayload,
  type WeatherUpdatePayload,
} from 'shared';

type SimulationEvents = 'snapshot' | 'history' | 'alert';

const controllerKindMap: Record<ControllerState['type'], ControllerKind> = {
  pid: ControllerKind.PID,
  adaptive: ControllerKind.ADAPTIVE,
  mpc: ControllerKind.MPC,
  rl: ControllerKind.RL,
  droop: ControllerKind.DROOP,
  fuzzy: ControllerKind.FUZZY,
  hysteresis: ControllerKind.HYSTERESIS,
};

const controllerTypeMap: Record<ControllerKind, ControllerState['type']> = {
  [ControllerKind.PID]: 'pid',
  [ControllerKind.ADAPTIVE]: 'adaptive',
  [ControllerKind.MPC]: 'mpc',
  [ControllerKind.RL]: 'rl',
  [ControllerKind.DROOP]: 'droop',
  [ControllerKind.FUZZY]: 'fuzzy',
  [ControllerKind.HYSTERESIS]: 'hysteresis',
};

const goalEnumMap: Record<ControllerState['goal'], OptimizationGoal> = {
  balance: OptimizationGoal.BALANCE,
  economic: OptimizationGoal.ECONOMIC,
  carbon: OptimizationGoal.CARBON,
  peak: OptimizationGoal.PEAK,
  self: OptimizationGoal.SELF,
};

const goalTypeMap: Record<OptimizationGoal, ControllerState['goal']> = {
  [OptimizationGoal.BALANCE]: 'balance',
  [OptimizationGoal.ECONOMIC]: 'economic',
  [OptimizationGoal.CARBON]: 'carbon',
  [OptimizationGoal.PEAK]: 'peak',
  [OptimizationGoal.SELF]: 'self',
};

const sourceEnumMap: Record<SourceMode, SimulationSourceMode> = {
  simulation: SimulationSourceMode.SIMULATION,
  external: SimulationSourceMode.EXTERNAL,
  hybrid: SimulationSourceMode.HYBRID,
};

const sourceTypeMap: Record<SimulationSourceMode, SourceMode> = {
  [SimulationSourceMode.SIMULATION]: 'simulation',
  [SimulationSourceMode.EXTERNAL]: 'external',
  [SimulationSourceMode.HYBRID]: 'hybrid',
};

const connectionStateMap: Record<DataSourceStatus['connectionState'], ConnectionState> = {
  idle: ConnectionState.IDLE,
  connecting: ConnectionState.CONNECTING,
  connected: ConnectionState.CONNECTED,
  error: ConnectionState.ERROR,
};

const connectionTypeMap: Record<ConnectionState, DataSourceStatus['connectionState']> = {
  [ConnectionState.IDLE]: 'idle',
  [ConnectionState.CONNECTING]: 'connecting',
  [ConnectionState.CONNECTED]: 'connected',
  [ConnectionState.ERROR]: 'error',
};

const externalResponseSchema = z.object({
  timestamp: z.string().optional(),
  weather: z.object({
    irradiance: z.number().optional(),
    windSpeed: z.number().optional(),
    temperature: z.number().optional(),
    cloudCover: z.number().optional(),
  }).partial().optional(),
  loads: z.object({
    building: z.number().optional(),
    ccg: z.number().optional(),
    ev: z.number().optional(),
  }).partial().optional(),
  generation: z.object({
    pv1: z.number().optional(),
    pv2: z.number().optional(),
    wind: z.number().optional(),
    diesel: z.number().optional(),
  }).partial().optional(),
  storage: z.object({
    bessPower: z.number().optional(),
    bessSoc: z.number().optional(),
  }).partial().optional(),
  grid: z.object({
    power: z.number().optional(),
  }).partial().optional(),
}).partial();

function deepGet(input: unknown, path: string): unknown {
  if (!path) return undefined;
  return path.split('.').reduce<unknown>((value, key) => {
    if (!value || typeof value !== 'object') return undefined;
    return (value as Record<string, unknown>)[key];
  }, input);
}

function toNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

function parseExternalData(input: unknown, config: DataSourceConfiguration): ExternalDataPatch {
  const canonical = externalResponseSchema.safeParse(input);
  if (canonical.success) {
    const value = canonical.data;
    return {
      timestamp: value.timestamp,
      weather: value.weather ? {
        irradiance: value.weather.irradiance,
        windSpeed: value.weather.windSpeed,
        temperature: value.weather.temperature,
        cloudCover: value.weather.cloudCover,
      } : undefined,
      loads: value.loads ? {
        buildingLoad: value.loads.building,
        ccgLoad: value.loads.ccg,
        evLoad: value.loads.ev,
      } : undefined,
      generation: value.generation || value.storage || value.grid ? {
        pv1Power: value.generation?.pv1,
        pv2Power: value.generation?.pv2,
        windPower: value.generation?.wind,
        dieselPower: value.generation?.diesel,
        bessPower: value.storage?.bessPower,
        gridPower: value.grid?.power,
      } : undefined,
      bess: value.storage ? {
        soc: value.storage.bessSoc,
      } : undefined,
    };
  }

  return {
    timestamp: typeof deepGet(input, 'timestamp') === 'string' ? String(deepGet(input, 'timestamp')) : undefined,
    weather: {
      irradiance: toNumber(deepGet(input, config.fieldMap.weather.irradiance)),
      windSpeed: toNumber(deepGet(input, config.fieldMap.weather.windSpeed)),
      temperature: toNumber(deepGet(input, config.fieldMap.weather.temperature)),
      cloudCover: toNumber(deepGet(input, config.fieldMap.weather.cloudCover)),
    },
    loads: {
      buildingLoad: toNumber(deepGet(input, config.fieldMap.loads.buildingLoad)),
      ccgLoad: toNumber(deepGet(input, config.fieldMap.loads.ccgLoad)),
      evLoad: toNumber(deepGet(input, config.fieldMap.loads.evLoad)),
    },
    generation: {
      pv1Power: toNumber(deepGet(input, config.fieldMap.devices.pv1Power)),
      pv2Power: toNumber(deepGet(input, config.fieldMap.devices.pv2Power)),
      windPower: toNumber(deepGet(input, config.fieldMap.devices.windPower)),
      dieselPower: toNumber(deepGet(input, config.fieldMap.devices.dieselPower)),
      bessPower: toNumber(deepGet(input, config.fieldMap.devices.bessPower)),
      gridPower: toNumber(deepGet(input, config.fieldMap.devices.gridPower)),
    },
    bess: {
      soc: toNumber(deepGet(input, config.fieldMap.devices.bessSoc)),
    },
  };
}

function mapTelemetryRow(row: PrismaTelemetryPoint): TelemetryPoint {
  return {
    id: row.id,
    runId: row.runId,
    timestamp: row.timestamp.toISOString(),
    sourceMode: sourceTypeMap[row.sourceMode],
    pv1Power: row.pv1Power,
    pv2Power: row.pv2Power,
    windPower: row.windPower,
    dieselPower: row.dieselPower,
    bessPower: row.bessPower,
    bessSoc: row.bessSoc,
    gridPower: row.gridPower,
    buildingLoad: row.buildingLoad,
    ccgLoad: row.ccgLoad,
    evLoad: row.evLoad,
    totalGeneration: row.totalGeneration,
    totalLoad: row.totalLoad,
    renewablePercent: row.renewablePercent,
    selfSufficiency: row.selfSufficiency,
    cost: row.operatingCost,
    carbon: row.carbonEmissions,
  };
}

function parseMaybeJson<T>(value: unknown, fallback: T): T {
  if (value == null) {
    return fallback;
  }

  if (typeof value === 'string') {
    try {
      return JSON.parse(value) as T;
    } catch {
      return fallback;
    }
  }

  return value as T;
}

function normalizeDataSource(record: DataSource): DataSourceConfiguration & DataSourceStatus {
  const defaults = createDefaultDataSourceConfig();
  return {
    id: record.id,
    name: record.name,
    mode: sourceTypeMap[record.mode],
    enabled: record.enabled,
    endpoint: record.endpoint,
    method: record.method as 'GET',
    pollingIntervalMs: record.pollingIntervalMs,
    fieldMap: parseMaybeJson(record.fieldMap, defaults.fieldMap),
    headers: parseMaybeJson(record.headers, undefined as Record<string, string> | undefined),
    connectionState: connectionTypeMap[record.connectionState],
    connected: record.connectionState === ConnectionState.CONNECTED,
    lastSyncAt: record.lastSyncAt ? record.lastSyncAt.toISOString() : null,
    lastError: record.lastError,
    lastLatencyMs: record.lastLatencyMs,
  };
}

function normalizeTopology(layout: TopologyLayout): TopologyLayoutPayload {
  const defaults = createDefaultTopology();
  const buses = parseMaybeJson(layout.buses, defaults.buses);
  const viewport = parseMaybeJson(layout.viewport, defaults.viewport);

  return {
    buses: Array.isArray(buses) ? buses as TopologyLayoutPayload['buses'] : defaults.buses,
    viewport: viewport ?? undefined,
  };
}

export class SimulationService extends EventEmitter {
  private readonly engine = new MicrogridEngine();
  private tickHandle: NodeJS.Timeout | null = null;
  private currentRunId: string | null = null;
  private lastStatusLevel: SystemSnapshot['status']['level'] = this.engine.getSnapshot().status.level;

  constructor(private readonly prisma: PrismaClient) {
    super();
  }

  async initialize(): Promise<void> {
    await this.ensureDefaults();
    await this.loadPersistedDefaults();
    await this.persistSnapshot(this.engine.getSnapshot());
  }

  private async ensureDefaults(): Promise<void> {
    const snapshot = this.engine.getSnapshot();

    const defaultLayout = await this.prisma.topologyLayout.findFirst({ where: { isDefault: true } });
    if (!defaultLayout) {
      await this.prisma.topologyLayout.create({
        data: {
          name: 'Default NRC Layout',
          buses: asJson(snapshot.topology.buses),
          lines: asJson(snapshot.topology.lines),
          viewport: asJson(snapshot.topology.viewport),
          isDefault: true,
        },
      });
    }

    const defaultDataSource = await this.prisma.dataSource.findFirst({ where: { isDefault: true } });
    if (!defaultDataSource) {
      const source = createDefaultDataSourceConfig();
      await this.prisma.dataSource.create({
        data: {
          name: source.name,
          mode: sourceEnumMap[source.mode],
          enabled: source.enabled,
          endpoint: source.endpoint,
          method: HttpMethod.GET,
          pollingIntervalMs: source.pollingIntervalMs,
          fieldMap: asJson(source.fieldMap),
          headers: source.headers ?? undefined,
          connectionState: ConnectionState.IDLE,
          isDefault: true,
        },
      });
    }

    const defaultControlProfile = await this.prisma.controlProfile.findFirst({ where: { isDefault: true } });
    if (!defaultControlProfile) {
      await this.prisma.controlProfile.create({
        data: {
          name: 'Default Balance Controller',
          controller: controllerKindMap[snapshot.controller.type],
          goal: goalEnumMap[snapshot.controller.goal],
          active: snapshot.controller.active,
          params: asJson(snapshot.controller.params),
          isDefault: true,
        },
      });
    }

    const defaultSystemConfig = await this.prisma.systemConfig.findFirst({ where: { isDefault: true } });
    if (!defaultSystemConfig) {
      await this.prisma.systemConfig.create({
        data: {
          name: 'Default Runtime Config',
          config: asJson({
            settings: snapshot.settings,
            weather: snapshot.weather,
            loads: {
              buildingLoad: snapshot.devices.buildingLoad.powerKw,
              ccgLoad: snapshot.devices.ccgLoad.powerKw,
              evLoad: snapshot.devices.evLoad.powerKw,
            },
          }),
          isDefault: true,
        },
      });
    }
  }

  private async loadPersistedDefaults(): Promise<void> {
    const [layout, dataSource, controlProfile] = await Promise.all([
      this.prisma.topologyLayout.findFirst({ where: { isDefault: true } }),
      this.prisma.dataSource.findFirst({ where: { isDefault: true } }),
      this.prisma.controlProfile.findFirst({ where: { isDefault: true } }),
    ]);

    if (layout) {
      this.engine.setTopology(normalizeTopology(layout));
    }

    if (dataSource) {
      const normalized = normalizeDataSource(dataSource);
      this.engine.setSourceConfig(normalized);
      this.engine.setSourceStatus({
        connectionState: normalized.connectionState,
        connected: normalized.connected,
        lastSyncAt: normalized.lastSyncAt,
        lastError: normalized.lastError,
        lastLatencyMs: normalized.lastLatencyMs,
      });
    }

    if (controlProfile) {
      this.engine.setController({
        type: controllerTypeMap[controlProfile.controller],
        goal: goalTypeMap[controlProfile.goal],
        active: controlProfile.active,
        params: parseMaybeJson(controlProfile.params, DEFAULT_CONTROLLER_PARAMS.pid) as ControllerParams,
      });
    }
  }

  private emitSnapshot(snapshot: SystemSnapshot): void {
    this.emit('snapshot' satisfies SimulationEvents, snapshot);
  }

  private emitHistory(points: TelemetryPoint[]): void {
    this.emit('history' satisfies SimulationEvents, points);
  }

  private emitAlert(alert: AlertEvent): void {
    this.emit('alert' satisfies SimulationEvents, alert);
  }

  onSnapshot(listener: (snapshot: SystemSnapshot) => void): void {
    this.on('snapshot', listener);
  }

  onHistory(listener: (points: TelemetryPoint[]) => void): void {
    this.on('history', listener);
  }

  onAlert(listener: (alert: AlertEvent) => void): void {
    this.on('alert', listener);
  }

  getSnapshot(): SystemSnapshot {
    return this.engine.getSnapshot();
  }

  async getHistory(limit = 120): Promise<HistoricalAggregate> {
    const rows = await this.prisma.telemetryPoint.findMany({
      orderBy: { timestamp: 'desc' },
      take: limit,
    });
    const points = rows.reverse().map(mapTelemetryRow);
    return {
      latest: points.at(-1) ?? null,
      points,
    };
  }

  async getRuns(limit = 12): Promise<SimulationRunSummary[]> {
    const runs = await this.prisma.simulationRun.findMany({
      orderBy: { startedAt: 'desc' },
      take: limit,
    });
    return runs.map((run) => ({
      id: run.id,
      sourceMode: sourceTypeMap[run.sourceMode],
      startedAt: run.startedAt.toISOString(),
      endedAt: run.endedAt ? run.endedAt.toISOString() : null,
      status: run.status === RunStatus.RUNNING ? 'running' : run.status === RunStatus.STOPPED ? 'stopped' : 'reset',
    }));
  }

  async exportHistoryCsv(limit = 720): Promise<string> {
    const history = await this.getHistory(limit);
    const rows = [
      ['timestamp', 'sourceMode', 'pv1Power', 'pv2Power', 'windPower', 'dieselPower', 'bessPower', 'bessSoc', 'gridPower', 'buildingLoad', 'ccgLoad', 'evLoad', 'totalGeneration', 'totalLoad', 'renewablePercent', 'selfSufficiency', 'operatingCost', 'carbonEmissions'],
      ...history.points.map((point) => [
        point.timestamp, point.sourceMode, point.pv1Power, point.pv2Power, point.windPower, point.dieselPower,
        point.bessPower, point.bessSoc, point.gridPower, point.buildingLoad, point.ccgLoad, point.evLoad,
        point.totalGeneration, point.totalLoad, point.renewablePercent, point.selfSufficiency, point.cost, point.carbon,
      ]),
    ];
    return rows.map((row) => row.join(',')).join('\n');
  }

  async start(): Promise<SystemSnapshot> {
    if (this.tickHandle) return this.engine.getSnapshot();

    const run = await this.prisma.simulationRun.create({
      data: {
        sourceMode: sourceEnumMap[this.engine.getSnapshot().sourceMode],
        status: RunStatus.RUNNING,
      },
    });
    this.currentRunId = run.id;
    const snapshot = this.engine.setRunning(true);
    await this.persistSnapshot(snapshot);
    this.startInternalLoop();
    return snapshot;
  }

  async stop(): Promise<SystemSnapshot> {
    this.stopInternalLoop();
    const snapshot = this.engine.setRunning(false);
    if (this.currentRunId) {
      await this.prisma.simulationRun.update({
        where: { id: this.currentRunId },
        data: { endedAt: new Date(), status: RunStatus.STOPPED },
      });
      this.currentRunId = null;
    }
    await this.persistSnapshot(snapshot);
    return snapshot;
  }

  async reset(): Promise<SystemSnapshot> {
    this.stopInternalLoop();
    if (this.currentRunId) {
      await this.prisma.simulationRun.update({
        where: { id: this.currentRunId },
        data: { endedAt: new Date(), status: RunStatus.RESET },
      });
      this.currentRunId = null;
    }
    const snapshot = this.engine.reset();
    await this.persistSnapshot(snapshot);
    return snapshot;
  }

  async setWeather(update: WeatherUpdatePayload): Promise<SystemSnapshot> {
    const snapshot = this.engine.setWeather(update);
    await this.persistSnapshot(snapshot);
    return snapshot;
  }

  async setSettings(settings: Partial<SimulationSettings>): Promise<SystemSnapshot> {
    const snapshot = this.engine.setSettings(settings);
    await this.persistSnapshot(snapshot);
    return snapshot;
  }

  async setLoad(update: LoadUpdatePayload): Promise<SystemSnapshot> {
    const snapshot = this.engine.setLoad(update);
    await this.persistSnapshot(snapshot);
    return snapshot;
  }

  async toggleDevice(update: DeviceTogglePayload): Promise<SystemSnapshot> {
    const snapshot = this.engine.toggleDevice(update);
    await this.persistSnapshot(snapshot);
    return snapshot;
  }

  async setBessControl(update: BessControlPayload): Promise<SystemSnapshot> {
    const snapshot = this.engine.setBessControl(update);
    await this.persistSnapshot(snapshot);
    return snapshot;
  }

  async setController(update: Partial<ControllerState> & { params?: Partial<ControllerParams> }): Promise<SystemSnapshot> {
    const snapshot = this.engine.setController(update);
    await this.saveDefaultControl(snapshot.controller);
    await this.persistSnapshot(snapshot);
    return snapshot;
  }

  async getTopology(): Promise<TopologyLayoutPayload> {
    const layout = await this.prisma.topologyLayout.findFirst({
      where: { isDefault: true },
      orderBy: { updatedAt: 'desc' },
    });
    return layout ? normalizeTopology(layout) : {
      buses: this.engine.getSnapshot().topology.buses,
      viewport: this.engine.getSnapshot().topology.viewport,
    };
  }

  async setTopology(layout: TopologyLayoutPayload): Promise<SystemSnapshot> {
    const snapshot = this.engine.setTopology(layout);
    await this.saveDefaultTopology(snapshot.topology);
    await this.persistSnapshot(snapshot);
    return snapshot;
  }

  async getDataSource(): Promise<DataSourceConfiguration & DataSourceStatus> {
    const record = await this.prisma.dataSource.findFirst({
      where: { isDefault: true },
      orderBy: { updatedAt: 'desc' },
    });
    return record ? normalizeDataSource(record) : {
      ...createDefaultDataSourceConfig(),
      connectionState: 'idle',
      connected: false,
      lastSyncAt: null,
      lastError: null,
      lastLatencyMs: null,
    };
  }

  async setDataSource(config: Partial<DataSourceConfiguration>): Promise<SystemSnapshot> {
    const snapshot = this.engine.setSourceConfig(config);
    await this.saveDefaultDataSource(snapshot.dataSource);
    await this.persistSnapshot(snapshot);
    return snapshot;
  }

  stopInternalLoop(): void {
    if (this.tickHandle) {
      clearInterval(this.tickHandle);
      this.tickHandle = null;
    }
  }

  private startInternalLoop(): void {
    this.stopInternalLoop();
    this.tickHandle = setInterval(() => { void this.tick(); }, 1000);
  }

  private async tick(): Promise<void> {
    const source = this.engine.getSnapshot().dataSource;
    let externalPatch: ExternalDataPatch | undefined;

    if (source.enabled && source.endpoint && source.mode !== 'simulation') {
      externalPatch = await this.fetchExternalData(source);
    }

    const snapshot = this.engine.tick(externalPatch);
    await this.persistSnapshot(snapshot);
  }

  private async fetchExternalData(source: DataSourceConfiguration & DataSourceStatus): Promise<ExternalDataPatch | undefined> {
    const startedAt = Date.now();
    this.engine.setSourceStatus({ connectionState: 'connecting', connected: false });

    try {
      const response = await fetch(source.endpoint as string, {
        method: source.method,
        headers: source.headers,
      });
      if (!response.ok) throw new Error(`External data request failed with ${response.status}`);

      const payload = await response.json();
      const externalPatch = parseExternalData(payload, source);
      const latency = Date.now() - startedAt;
      this.engine.setSourceStatus({
        connectionState: 'connected',
        connected: true,
        lastSyncAt: new Date().toISOString(),
        lastError: null,
        lastLatencyMs: latency,
      });
      await this.saveDefaultDataSource(this.engine.getSnapshot().dataSource);
      return externalPatch;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown external source error';
      this.engine.setSourceStatus({ connectionState: 'error', connected: false, lastError: message });
      await this.saveDefaultDataSource(this.engine.getSnapshot().dataSource);
      this.emitAlert({ type: 'warning', message: `External source unavailable: ${message}`, timestamp: new Date().toISOString() });
      return undefined;
    }
  }

  private async persistSnapshot(snapshot: SystemSnapshot): Promise<void> {
    await this.prisma.telemetryPoint.create({
      data: {
        timestamp: new Date(snapshot.timestamp),
        sourceMode: sourceEnumMap[snapshot.sourceMode],
        runId: this.currentRunId,
        snapshot: asJson(snapshot),
        pv1Power: snapshot.devices.pv1.powerKw,
        pv2Power: snapshot.devices.pv2.powerKw,
        windPower: snapshot.devices.wind.powerKw,
        dieselPower: snapshot.devices.diesel.powerKw,
        bessPower: snapshot.devices.bess.powerKw,
        bessSoc: snapshot.devices.bess.soc,
        gridPower: snapshot.devices.grid.powerKw,
        buildingLoad: snapshot.devices.buildingLoad.powerKw,
        ccgLoad: snapshot.devices.ccgLoad.powerKw,
        evLoad: snapshot.devices.evLoad.powerKw,
        totalGeneration: snapshot.metrics.totalGeneration,
        totalLoad: snapshot.metrics.totalLoad,
        renewablePercent: snapshot.metrics.renewablePercent,
        selfSufficiency: snapshot.metrics.selfSufficiency,
        operatingCost: snapshot.metrics.operatingCost,
        carbonEmissions: snapshot.metrics.carbonEmissions,
      },
    });

    const history = await this.getHistory(180);
    this.emitSnapshot(snapshot);
    this.emitHistory(history.points);

    if (snapshot.status.level !== this.lastStatusLevel) {
      const alertType = snapshot.status.level === 'critical' ? 'critical' : snapshot.status.level === 'warning' ? 'warning' : 'success';
      this.emitAlert({ type: alertType, message: snapshot.status.message, timestamp: snapshot.timestamp });
      this.lastStatusLevel = snapshot.status.level;
    }
  }

  private async saveDefaultControl(controller: ControllerState): Promise<void> {
    const record = await this.prisma.controlProfile.findFirst({ where: { isDefault: true } });
    const payload: Prisma.ControlProfileCreateInput = {
      name: 'Default Balance Controller',
      controller: controllerKindMap[controller.type],
      goal: goalEnumMap[controller.goal],
      active: controller.active,
      params: asJson(controller.params),
      isDefault: true,
    };

    if (record) {
      await this.prisma.controlProfile.update({ where: { id: record.id }, data: payload });
      return;
    }
    await this.prisma.controlProfile.create({ data: payload });
  }

  private async saveDefaultTopology(topology: SystemSnapshot['topology']): Promise<void> {
    const record = await this.prisma.topologyLayout.findFirst({ where: { isDefault: true } });
    const payload: Prisma.TopologyLayoutCreateInput = {
      name: 'Default NRC Layout',
      buses: asJson(topology.buses),
      lines: asJson(topology.lines),
      viewport: asJson(topology.viewport),
      isDefault: true,
    };

    if (record) {
      await this.prisma.topologyLayout.update({ where: { id: record.id }, data: payload });
      return;
    }
    await this.prisma.topologyLayout.create({ data: payload });
  }

  private async saveDefaultDataSource(source: DataSourceConfiguration & DataSourceStatus): Promise<void> {
    const record = await this.prisma.dataSource.findFirst({ where: { isDefault: true } });
    const payload: Prisma.DataSourceCreateInput = {
      name: source.name,
      mode: sourceEnumMap[source.mode],
      enabled: source.enabled,
      endpoint: source.endpoint,
      method: HttpMethod[source.method],
      pollingIntervalMs: source.pollingIntervalMs,
      fieldMap: asJson(source.fieldMap),
      headers: source.headers ?? undefined,
      connectionState: connectionStateMap[source.connectionState],
      lastSyncAt: source.lastSyncAt ? new Date(source.lastSyncAt) : null,
      lastError: source.lastError,
      lastLatencyMs: source.lastLatencyMs,
      isDefault: true,
    };

    if (record) {
      await this.prisma.dataSource.update({ where: { id: record.id }, data: payload });
      return;
    }
    await this.prisma.dataSource.create({ data: payload });
  }
}
