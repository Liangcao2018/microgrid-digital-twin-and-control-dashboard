// ============================================================================
// MICROGRID ENGINE
// ============================================================================

import {
  AdaptivePIDController,
  DroopController,
  FuzzyController,
  HysteresisController,
  MPCController,
  PIDController,
  RLController,
} from './controllers';
import { BatterySystem } from './battery-system';
import { PVSystem } from './pv-system';
import { WindTurbine } from './wind-turbine';
import { DEFAULT_BUSES, DEFAULT_LINES, calculateVoltages } from './topology';
import type {
  AlertEvent,
  BessControlPayload,
  BessMode,
  ControllerDiagnostics,
  ControllerParams,
  ControllerState,
  ControllerType,
  DataSourceConfiguration,
  DataSourceStatus,
  DeviceCollection,
  DeviceTogglePayload,
  ExternalDataPatch,
  FieldMapping,
  HistoricalAggregate,
  LoadKey,
  LoadUpdatePayload,
  OptimizationGoal,
  SimulationMetrics,
  SimulationSettings,
  SimulationSourceMode,
  SystemSnapshot,
  TopologyLayoutPayload,
  TopologyState,
  TopologyViewport,
  TelemetryPoint,
  WeatherData,
  WeatherUpdatePayload,
} from '../types';

const clamp = (value: number, min: number, max: number): number => Math.max(min, Math.min(max, value));

const nowIso = (): string => new Date().toISOString();

export const DEFAULT_CONTROLLER_PARAMS: Record<ControllerType, ControllerParams> = {
  pid: { type: 'pid', params: { kp: 0.8, ki: 0.05, kd: 0.1, antiWindup: 120 } },
  adaptive: { type: 'adaptive', params: { kp: 0.8, ki: 0.05, kd: 0.1, antiWindup: 120 } },
  mpc: { type: 'mpc', params: { horizon: 12, gridCost: 2, bessCost: 0.45, socCost: 12, rampCost: 1.1, terminalCost: 6 } },
  rl: { type: 'rl', params: { epsilon: 0.2, alpha: 0.3, gamma: 0.95 } },
  droop: { type: 'droop', params: { kp: 90, kq: 45, fRef: 60, vRef: 600 } },
  fuzzy: { type: 'fuzzy', params: { errScale: 30, derrScale: 12, outScale: 48, defuzzMethod: 'centroid' } },
  hysteresis: { type: 'hysteresis', params: { upperBand: 14, lowerBand: -14, chargeRate: 24, dischargeRate: 24, socLow: 0.25, socHigh: 0.8 } },
};

export const DEFAULT_FIELD_MAP: FieldMapping = {
  weather: {
    irradiance: 'weather.irradiance',
    windSpeed: 'weather.windSpeed',
    temperature: 'weather.temperature',
    cloudCover: 'weather.cloudCover',
  },
  loads: {
    buildingLoad: 'loads.building',
    ccgLoad: 'loads.ccg',
    evLoad: 'loads.ev',
  },
  devices: {
    pv1Power: 'generation.pv1',
    pv2Power: 'generation.pv2',
    windPower: 'generation.wind',
    dieselPower: 'generation.diesel',
    bessPower: 'storage.bessPower',
    bessSoc: 'storage.bessSoc',
    gridPower: 'grid.power',
  },
};

export const createDefaultDataSourceConfig = (): DataSourceConfiguration => ({
  id: 'default-source',
  name: 'Simulation Feed',
  mode: 'simulation',
  enabled: true,
  endpoint: null,
  method: 'GET',
  pollingIntervalMs: 5000,
  fieldMap: DEFAULT_FIELD_MAP,
});

export const createDefaultDataSourceStatus = (): DataSourceStatus => ({
  connectionState: 'idle',
  connected: false,
  lastSyncAt: null,
  lastError: null,
  lastLatencyMs: null,
});

export const createDefaultSettings = (): SimulationSettings => ({
  weatherAuto: true,
  loadAuto: true,
});

export const createDefaultViewport = (): TopologyViewport => ({
  zoom: 1,
  panX: 0,
  panY: 0,
});

export const createDefaultTopology = (): TopologyState => ({
  buses: DEFAULT_BUSES.map((bus) => ({ ...bus })),
  lines: DEFAULT_LINES.map((line) => ({ ...line })),
  viewport: createDefaultViewport(),
});

const createWeather = (): WeatherData => ({
  irradiance: 760,
  windSpeed: 9.5,
  temperature: 18,
  cloudCover: 0.24,
  timestamp: nowIso(),
});

type DeviceEnabledState = Record<'pv1' | 'pv2' | 'wind' | 'diesel', boolean>;

interface RuntimeState {
  running: boolean;
  simTime: number;
  weather: WeatherData;
  settings: SimulationSettings;
  loads: Record<LoadKey, number>;
  deviceEnabled: DeviceEnabledState;
  dieselPower: number;
  dieselSetpoint: number;
  bessMode: BessMode;
  bessSetpoint: number;
  sourceMode: SimulationSourceMode;
  sourceConfig: DataSourceConfiguration;
  sourceStatus: DataSourceStatus;
  topology: TopologyState;
  peakGrid: number;
  statusMessage: string;
  controller: ControllerState;
  latestAlert: AlertEvent | null;
}

export class MicrogridEngine {
  private readonly pv1 = new PVSystem({ id: 'pv-1', name: 'PV Array 1', ratedPowerKw: 65 });
  private readonly pv2 = new PVSystem({ id: 'pv-2', name: 'PV Array 2', ratedPowerKw: 65 });
  private readonly wind = new WindTurbine({ id: 'wt-1', name: 'Wind Turbine', ratedPowerKw: 60, siteAltitudeM: 70 });
  private readonly bess = new BatterySystem({ id: 'bess-1', name: 'Battery Energy Storage', ratedPowerKw: 60, capacityKwh: 120, initialSoc: 0.52 });
  private readonly pidController = new PIDController(DEFAULT_CONTROLLER_PARAMS.pid.params as import('../types').PIDParams);
  private readonly adaptiveController = new AdaptivePIDController(DEFAULT_CONTROLLER_PARAMS.adaptive.params as import('../types').PIDParams);
  private readonly mpcController = new MPCController(DEFAULT_CONTROLLER_PARAMS.mpc.params as import('../types').MPCParams);
  private readonly rlController = new RLController(DEFAULT_CONTROLLER_PARAMS.rl.params as import('../types').RLParams);
  private readonly droopController = new DroopController(DEFAULT_CONTROLLER_PARAMS.droop.params as import('../types').DroopParams);
  private readonly fuzzyController = new FuzzyController(DEFAULT_CONTROLLER_PARAMS.fuzzy.params as import('../types').FuzzyParams);
  private readonly hysteresisController = new HysteresisController(DEFAULT_CONTROLLER_PARAMS.hysteresis.params as import('../types').HysteresisParams);
  private runtime: RuntimeState;
  private history: TelemetryPoint[] = [];
  private latestSnapshot: SystemSnapshot;

  constructor() {
    this.runtime = this.createRuntimeState();
    this.latestSnapshot = this.computeSnapshot();
  }

  private createRuntimeState(): RuntimeState {
    const controller = this.createControllerState('pid', 'balance', false);
    return {
      running: false,
      simTime: 0,
      weather: createWeather(),
      settings: createDefaultSettings(),
      loads: {
        buildingLoad: 82,
        ccgLoad: 18,
        evLoad: 22,
      },
      deviceEnabled: {
        pv1: true,
        pv2: true,
        wind: true,
        diesel: true,
      },
      dieselPower: 42,
      dieselSetpoint: 42,
      bessMode: 'auto',
      bessSetpoint: 24,
      sourceMode: 'simulation',
      sourceConfig: createDefaultDataSourceConfig(),
      sourceStatus: createDefaultDataSourceStatus(),
      topology: createDefaultTopology(),
      peakGrid: 0,
      statusMessage: 'System nominal',
      controller,
      latestAlert: null,
    };
  }

  private createControllerState(type: ControllerType, goal: OptimizationGoal, active: boolean): ControllerState {
    const params = DEFAULT_CONTROLLER_PARAMS[type];
    return {
      active,
      type,
      goal,
      params,
      lastCommandKw: 0,
      diagnostics: {},
    };
  }

  private getTargetGrid(goal: OptimizationGoal, currentPrice: number): number {
    switch (goal) {
      case 'economic':
        return currentPrice >= 0.2 ? 0 : 12;
      case 'carbon':
        return 0;
      case 'peak':
        return 22;
      case 'self':
        return -4;
      case 'balance':
      default:
        return 0;
    }
  }

  private computeControllerCommand(
    gridBeforeBess: number,
    metrics: Pick<SimulationMetrics, 'totalLoad' | 'totalGeneration'>,
    averageVoltage: number,
  ): { commandKw: number; diagnostics: ControllerDiagnostics } {
    const targetGrid = this.getTargetGrid(this.runtime.controller.goal, this.currentGridPrice());
    const error = gridBeforeBess - targetGrid;
    const controller = this.runtime.controller;
    let rawCommand = 0;
    let diagnostics: ControllerDiagnostics = { targetGrid, error };

    switch (controller.type) {
      case 'adaptive':
        rawCommand = this.adaptiveController.computeAdaptive(gridBeforeBess, targetGrid, 1);
        diagnostics = {
          ...diagnostics,
          ...this.adaptiveController.getState(),
          factors: this.adaptiveController.getAdaptiveFactors(),
        };
        break;
      case 'mpc': {
        const predictedLoad = Array.from({ length: 12 }, (_, index) => metrics.totalLoad * Math.pow(0.995, index));
        const predictedRenewable = Array.from({ length: 12 }, (_, index) => metrics.totalGeneration * Math.pow(0.992, index));
        rawCommand = this.mpcController.compute(
          this.bess.getSoc(),
          predictedLoad,
          predictedRenewable,
          this.bess.getState().capacityKwh,
          this.bess.getState().ratedPowerKw,
        );
        diagnostics = { ...diagnostics, ...this.mpcController.getState() };
        break;
      }
      case 'rl':
        rawCommand = this.rlController.compute(this.bess.getSoc(), error);
        diagnostics = { ...diagnostics, ...this.rlController.getState() };
        break;
      case 'droop': {
        const syntheticFrequency = 60 - clamp(error * 0.015, -0.4, 0.4);
        const droop = this.droopController.compute(syntheticFrequency, averageVoltage * 600);
        rawCommand = droop.pDroop;
        diagnostics = { ...diagnostics, ...this.droopController.getState() };
        break;
      }
      case 'fuzzy':
        rawCommand = this.fuzzyController.compute(error);
        diagnostics = { ...diagnostics, ...this.fuzzyController.getState() };
        break;
      case 'hysteresis':
        rawCommand = this.hysteresisController.compute(error, this.bess.getSoc());
        diagnostics = { ...diagnostics, ...this.hysteresisController.getState() };
        break;
      case 'pid':
      default:
        rawCommand = this.pidController.compute(gridBeforeBess, targetGrid, 1);
        diagnostics = { ...diagnostics, ...this.pidController.getState() };
        break;
    }

    if (controller.goal === 'economic' && this.currentGridPrice() < 0.1 && this.bess.getSoc() < 0.78) {
      rawCommand = Math.min(rawCommand, -18);
      diagnostics.policy = 'price-arbitrage';
    }
    if (controller.goal === 'carbon' && this.runtime.deviceEnabled.diesel && gridBeforeBess < 0) {
      rawCommand = Math.min(rawCommand, -8);
      diagnostics.policy = 'curtail-diesel-export';
    }

    return {
      commandKw: clamp(rawCommand, -this.bess.getState().ratedPowerKw, this.bess.getState().ratedPowerKw),
      diagnostics,
    };
  }

  private currentGridPrice(): number {
    const load = this.runtime.loads.buildingLoad + this.runtime.loads.ccgLoad + this.runtime.loads.evLoad;
    if (load >= 165) return 0.24;
    if (load >= 120) return 0.18;
    return 0.11;
  }

  private currentGridCarbon(): number {
    return this.runtime.sourceMode === 'external' ? 0.42 : 0.37;
  }

  private stepAutoProfiles(): void {
    const hour = ((this.runtime.simTime / 3600) * 24) % 24;
    if (this.runtime.settings.weatherAuto) {
      const solarShape = Math.max(0, Math.sin(Math.PI * ((hour - 6) / 12)));
      const seasonalCloud = 0.24 + 0.14 * Math.sin((hour / 24) * Math.PI * 2 + 1.2);
      this.runtime.weather.cloudCover = clamp(seasonalCloud, 0.05, 0.85);
      this.runtime.weather.irradiance = Math.round(clamp(960 * solarShape * (1 - this.runtime.weather.cloudCover * 0.7), 0, 1000));
      this.runtime.weather.temperature = parseFloat((14 + 7 * Math.sin((hour / 24) * Math.PI * 2 - 1.4)).toFixed(1));
      this.runtime.weather.windSpeed = parseFloat((7 + 2.8 * Math.sin((hour / 24) * Math.PI * 2 + 0.8)).toFixed(1));
      this.runtime.weather.timestamp = nowIso();
    }

    if (this.runtime.settings.loadAuto) {
      const buildingCurve = Math.max(0, Math.sin(Math.PI * ((hour - 7) / 13)));
      const commuterBurst = 28 * Math.exp(-Math.pow(hour - 8.2, 2) / 1.6);
      const afternoonBurst = 22 * Math.exp(-Math.pow(hour - 16.8, 2) / 2.4);
      this.runtime.loads.buildingLoad = parseFloat((56 + buildingCurve * 52).toFixed(1));
      this.runtime.loads.ccgLoad = parseFloat((12 + 10 * Math.max(0, Math.sin(Math.PI * ((hour - 9) / 10)))).toFixed(1));
      this.runtime.loads.evLoad = parseFloat((commuterBurst + afternoonBurst).toFixed(1));
    }
  }

  private applyExternalPatch(patch?: ExternalDataPatch): void {
    if (!patch) {
      return;
    }

    if (patch.weather) {
      this.runtime.weather = {
        ...this.runtime.weather,
        ...patch.weather,
        timestamp: patch.timestamp ?? patch.weather.timestamp ?? nowIso(),
      };
    }

    if (patch.loads) {
      this.runtime.loads = {
        ...this.runtime.loads,
        ...patch.loads,
      };
    }

    if (patch.deviceEnabled) {
      this.runtime.deviceEnabled = {
        ...this.runtime.deviceEnabled,
        ...patch.deviceEnabled,
      };
    }

    if (patch.bess?.soc !== undefined) {
      this.bess.setSoc(patch.bess.soc);
    }

    if (patch.bess?.mode) {
      this.runtime.bessMode = patch.bess.mode;
    }

    if (patch.bess?.commandKw !== undefined) {
      this.runtime.bessSetpoint = Math.abs(patch.bess.commandKw);
    }
  }

  private computeSnapshot(externalPatch?: ExternalDataPatch): SystemSnapshot {
    if (this.runtime.running) {
      this.stepAutoProfiles();
    }

    this.applyExternalPatch(externalPatch);

    const weather = this.runtime.weather;
    const buildingLoad = this.runtime.loads.buildingLoad;
    const ccgLoad = this.runtime.loads.ccgLoad;
    const evLoad = this.runtime.loads.evLoad;

    const simulatedPv1 = this.runtime.deviceEnabled.pv1 ? this.pv1.getPower(weather.irradiance, weather.temperature) : 0;
    const simulatedPv2 = this.runtime.deviceEnabled.pv2 ? this.pv2.getPower(weather.irradiance, weather.temperature) : 0;
    const simulatedWind = this.runtime.deviceEnabled.wind ? this.wind.getPower(weather.windSpeed, weather.temperature) : 0;
    const simulatedDieselTarget = this.runtime.deviceEnabled.diesel ? this.runtime.dieselSetpoint : 0;
    const dieselRamp = clamp(simulatedDieselTarget - this.runtime.dieselPower, -2.4, 2.4);
    this.runtime.dieselPower = parseFloat(clamp(this.runtime.dieselPower + dieselRamp, 0, 90).toFixed(2));

    const generation = {
      pv1Power: externalPatch?.generation?.pv1Power ?? simulatedPv1,
      pv2Power: externalPatch?.generation?.pv2Power ?? simulatedPv2,
      windPower: externalPatch?.generation?.windPower ?? simulatedWind,
      dieselPower: externalPatch?.generation?.dieselPower ?? this.runtime.dieselPower,
    };

    const totalGeneration = generation.pv1Power + generation.pv2Power + generation.windPower + generation.dieselPower;
    const totalLoad = buildingLoad + ccgLoad + evLoad;
    const gridBeforeBess = totalLoad - totalGeneration;

    let bessCommand = 0;
    if (this.runtime.controller.active) {
      const preMetrics = {
        totalLoad,
        totalGeneration,
      };
      const averageVoltage = this.runtime.topology.buses.reduce((sum, bus) => sum + (bus.voltagePu ?? 1), 0) / this.runtime.topology.buses.length;
      const controllerOutput = this.computeControllerCommand(gridBeforeBess, preMetrics, averageVoltage);
      bessCommand = controllerOutput.commandKw;
      this.runtime.controller.diagnostics = controllerOutput.diagnostics;
      this.runtime.controller.lastCommandKw = controllerOutput.commandKw;
    } else if (this.runtime.bessMode === 'charge') {
      bessCommand = -Math.abs(this.runtime.bessSetpoint);
    } else if (this.runtime.bessMode === 'discharge') {
      bessCommand = Math.abs(this.runtime.bessSetpoint);
    } else if (this.runtime.bessMode === 'idle') {
      bessCommand = 0;
    } else {
      bessCommand = clamp(gridBeforeBess, -24, 24);
    }

    const bessStep = externalPatch?.generation?.bessPower !== undefined
      ? {
          powerKw: externalPatch.generation.bessPower,
          soc: externalPatch.bess?.soc ?? this.bess.getSoc(),
          efficiency: 0.96,
          heatLossKw: 0,
        }
      : this.bess.step(bessCommand);

    if (externalPatch?.generation?.bessPower !== undefined && externalPatch?.bess?.soc !== undefined) {
      this.bess.syncState({
        powerKw: externalPatch.generation.bessPower,
        soc: externalPatch.bess.soc,
        mode: this.runtime.bessMode,
        commandKw: bessCommand,
      });
    }

    const gridPower = externalPatch?.generation?.gridPower ?? parseFloat((gridBeforeBess - bessStep.powerKw).toFixed(2));
    const renewableGeneration = generation.pv1Power + generation.pv2Power + generation.windPower;
    const renewablePercent = totalLoad > 0 ? clamp((renewableGeneration / totalLoad) * 100, 0, 100) : 0;
    const selfSufficiency = totalLoad > 0 ? clamp(((totalLoad - Math.max(gridPower, 0)) / totalLoad) * 100, 0, 100) : 100;
    const operatingCost = parseFloat((
      Math.max(gridPower, 0) * this.currentGridPrice() +
      generation.dieselPower * 0.23 +
      Math.abs(bessStep.powerKw) * 0.035
    ).toFixed(2));
    const carbonEmissions = parseFloat((
      Math.max(gridPower, 0) * this.currentGridCarbon() +
      generation.dieselPower * 0.78
    ).toFixed(2));

    this.runtime.peakGrid = Math.max(this.runtime.peakGrid, Math.max(gridPower, 0));

    const injections = new Map<number, number>([
      [0, -Math.max(gridPower, 0)],
      [6, generation.pv1Power],
      [7, generation.pv2Power],
      [16, generation.windPower],
      [21, generation.dieselPower],
      [8, bessStep.powerKw],
      [12, -buildingLoad],
      [17, -ccgLoad],
      [19, -evLoad],
    ]);

    const voltages = calculateVoltages(this.runtime.topology.buses, this.runtime.topology.lines, injections);
    const buses = this.runtime.topology.buses.map((bus) => ({
      ...bus,
      voltagePu: parseFloat((voltages.get(bus.id) ?? 1).toFixed(3)),
    }));
    const lines = this.runtime.topology.lines.map((line) => ({
      ...line,
      powerKw: parseFloat((injections.get(line.to) ?? 0).toFixed(2)),
      currentA: parseFloat((((Math.abs(injections.get(line.to) ?? 0) * 1000) / Math.max(buses.find((bus) => bus.id === line.to)?.voltage ?? 600, 1)) || 0).toFixed(2)),
    }));

    const voltageScore = buses.reduce((sum, bus) => sum + Math.abs((bus.voltagePu ?? 1) - 1), 0) / buses.length;
    let level: SystemSnapshot['status']['level'] = 'nominal';
    let message = 'Balanced operation';
    if (this.bess.getSoc() <= 0.22 || Math.max(gridPower, 0) >= 52 || voltageScore > 0.04) {
      level = 'critical';
      message = 'Grid stress or storage constraint';
    } else if (Math.max(gridPower, 0) >= 28 || voltageScore > 0.02) {
      level = 'warning';
      message = 'Watch import peak and bus voltage drift';
    }
    this.runtime.statusMessage = message;

    const devices: DeviceCollection = {
      pv1: this.pv1.getState(weather.irradiance, weather.temperature),
      pv2: this.pv2.getState(weather.irradiance, weather.temperature),
      wind: this.wind.getState(weather.windSpeed, weather.temperature),
      diesel: {
        id: 'diesel-1',
        name: 'Diesel Generator',
        type: 'diesel',
        enabled: this.runtime.deviceEnabled.diesel,
        powerKw: generation.dieselPower,
        ratedPowerKw: 90,
        setpointKw: this.runtime.dieselSetpoint,
        rampRateKw: 2.4,
        fuelCostPerKwh: 0.23,
        carbonFactor: 0.78,
      },
      bess: {
        ...this.bess.getState(),
        powerKw: bessStep.powerKw,
        mode: this.runtime.bessMode,
        commandKw: bessCommand,
      },
      grid: {
        id: 'grid-1',
        name: 'Utility Grid',
        type: 'grid',
        enabled: true,
        powerKw: gridPower,
        ratedPowerKw: 500,
        importing: gridPower >= 0,
        pricePerKwh: this.currentGridPrice(),
        carbonFactor: this.currentGridCarbon(),
      },
      buildingLoad: {
        id: 'load-building',
        name: 'Building Load',
        type: 'load',
        enabled: true,
        powerKw: buildingLoad,
        ratedPowerKw: 150,
        category: 'building',
      },
      ccgLoad: {
        id: 'load-ccg',
        name: 'CCG Load Bank',
        type: 'load',
        enabled: true,
        powerKw: ccgLoad,
        ratedPowerKw: 35,
        category: 'ccg',
      },
      evLoad: {
        id: 'load-ev',
        name: 'EV Fast Charge',
        type: 'load',
        enabled: true,
        powerKw: evLoad,
        ratedPowerKw: 100,
        category: 'ev',
      },
    };

    devices.pv1.powerKw = generation.pv1Power;
    devices.pv2.powerKw = generation.pv2Power;
    devices.wind.powerKw = generation.windPower;

    const metrics: SimulationMetrics = {
      totalGeneration: parseFloat(totalGeneration.toFixed(2)),
      totalLoad: parseFloat(totalLoad.toFixed(2)),
      gridPower,
      renewablePercent: parseFloat(renewablePercent.toFixed(1)),
      selfSufficiency: parseFloat(selfSufficiency.toFixed(1)),
      operatingCost,
      carbonEmissions,
      peakGrid: parseFloat(this.runtime.peakGrid.toFixed(2)),
      voltageScore: parseFloat(voltageScore.toFixed(4)),
    };

    const snapshot: SystemSnapshot = {
      timestamp: nowIso(),
      running: this.runtime.running,
      simTime: this.runtime.simTime,
      sourceMode: this.runtime.sourceMode,
      status: {
        level,
        message,
      },
      settings: { ...this.runtime.settings },
      weather: { ...weather },
      devices,
      metrics,
      controller: {
        ...this.runtime.controller,
      },
      topology: {
        buses,
        lines,
        viewport: { ...this.runtime.topology.viewport },
      },
      dataSource: {
        ...this.runtime.sourceConfig,
        ...this.runtime.sourceStatus,
      },
    };

    this.latestSnapshot = snapshot;
    this.history.push(this.toTelemetryPoint(snapshot));
    if (this.history.length > 240) {
      this.history.shift();
    }

    return snapshot;
  }

  private toTelemetryPoint(snapshot: SystemSnapshot): TelemetryPoint {
    return {
      timestamp: snapshot.timestamp,
      sourceMode: snapshot.sourceMode,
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
      cost: snapshot.metrics.operatingCost,
      carbon: snapshot.metrics.carbonEmissions,
    };
  }

  getSnapshot(): SystemSnapshot {
    return this.latestSnapshot;
  }

  getHistory(limit = 120): HistoricalAggregate {
    const points = this.history.slice(-limit);
    return {
      latest: points.at(-1) ?? null,
      points,
    };
  }

  getCurrentAlert(): AlertEvent | null {
    return this.runtime.latestAlert;
  }

  setRunning(running: boolean): SystemSnapshot {
    this.runtime.running = running;
    return this.computeSnapshot();
  }

  reset(): SystemSnapshot {
    this.pidController.reset();
    this.adaptiveController.reset();
    this.rlController.reset();
    this.runtime = this.createRuntimeState();
    this.history = [];
    this.bess.reset();
    return this.computeSnapshot();
  }

  tick(externalPatch?: ExternalDataPatch): SystemSnapshot {
    this.runtime.simTime += 60;
    return this.computeSnapshot(externalPatch);
  }

  setWeather(update: WeatherUpdatePayload): SystemSnapshot {
    this.runtime.weather = {
      ...this.runtime.weather,
      ...update,
      cloudCover: update.cloudCover !== undefined ? clamp(update.cloudCover, 0, 1) : this.runtime.weather.cloudCover,
      timestamp: nowIso(),
    };
    if (update.weatherAuto !== undefined) {
      this.runtime.settings.weatherAuto = update.weatherAuto;
    }
    return this.computeSnapshot();
  }

  setSettings(settings: Partial<SimulationSettings>): SystemSnapshot {
    this.runtime.settings = {
      ...this.runtime.settings,
      ...settings,
    };
    return this.computeSnapshot();
  }

  setLoad(update: LoadUpdatePayload): SystemSnapshot {
    this.runtime.loads[update.load] = clamp(update.value, 0, update.load === 'ccgLoad' ? 40 : update.load === 'evLoad' ? 100 : 150);
    return this.computeSnapshot();
  }

  toggleDevice(update: DeviceTogglePayload): SystemSnapshot {
    this.runtime.deviceEnabled[update.device] = update.enabled;
    if (update.device === 'pv1') this.pv1.setEnabled(update.enabled);
    if (update.device === 'pv2') this.pv2.setEnabled(update.enabled);
    if (update.device === 'wind') this.wind.setEnabled(update.enabled);
    return this.computeSnapshot();
  }

  setBessControl(update: BessControlPayload): SystemSnapshot {
    this.runtime.bessMode = update.mode;
    this.runtime.bessSetpoint = clamp(Math.abs(update.setpoint ?? this.runtime.bessSetpoint), 0, this.bess.getState().ratedPowerKw);
    this.bess.setMode(update.mode, this.runtime.bessSetpoint);
    return this.computeSnapshot();
  }

  setController(update: Partial<ControllerState> & { params?: Partial<ControllerParams> }): SystemSnapshot {
    if (update.type) {
      this.runtime.controller.type = update.type;
      this.runtime.controller.params = DEFAULT_CONTROLLER_PARAMS[update.type];
    }
    if (update.goal) {
      this.runtime.controller.goal = update.goal;
    }
    if (update.active !== undefined) {
      this.runtime.controller.active = update.active;
    }
    if (update.params) {
      const current = this.runtime.controller.params;
      if (update.params.type && update.params.type !== current.type) {
        this.runtime.controller.params = DEFAULT_CONTROLLER_PARAMS[update.params.type];
      } else {
        this.runtime.controller.params = {
          ...current,
          params: {
            ...current.params,
            ...(update.params.params ?? {}),
          },
        } as ControllerParams;
      }
    }

    const params = this.runtime.controller.params;
    switch (params.type) {
      case 'adaptive':
        this.adaptiveController.setParams(params.params);
        break;
      case 'mpc':
        this.mpcController.setParams(params.params);
        break;
      case 'rl':
        this.rlController.setParams(params.params);
        break;
      case 'droop':
        this.droopController.setParams(params.params);
        break;
      case 'fuzzy':
        this.fuzzyController.setParams(params.params);
        break;
      case 'hysteresis':
        this.hysteresisController.setParams(params.params);
        break;
      case 'pid':
      default:
        this.pidController.setParams(params.params);
        break;
    }

    return this.computeSnapshot();
  }

  setSourceConfig(config: Partial<DataSourceConfiguration>): SystemSnapshot {
    this.runtime.sourceConfig = {
      ...this.runtime.sourceConfig,
      ...config,
      fieldMap: {
        ...this.runtime.sourceConfig.fieldMap,
        ...(config.fieldMap ?? {}),
      },
    };
    if (config.mode) {
      this.runtime.sourceMode = config.mode;
    }
    return this.computeSnapshot();
  }

  setSourceStatus(status: Partial<DataSourceStatus>): SystemSnapshot {
    this.runtime.sourceStatus = {
      ...this.runtime.sourceStatus,
      ...status,
    };
    return this.computeSnapshot();
  }

  setTopology(layout: TopologyLayoutPayload): SystemSnapshot {
    this.runtime.topology = {
      buses: layout.buses.map((bus) => ({ ...bus })),
      lines: this.runtime.topology.lines.map((line) => ({ ...line })),
      viewport: {
        ...this.runtime.topology.viewport,
        ...(layout.viewport ?? {}),
      },
    };
    return this.computeSnapshot();
  }
}
