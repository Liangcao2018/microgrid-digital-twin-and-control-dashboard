// ============================================================================
// TYPES - Microgrid Digital Twin
// ============================================================================

export type IsoDateString = string;

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };

export type DeviceType = 'pv' | 'wind' | 'diesel' | 'bess' | 'load' | 'grid';
export type DeviceKey =
  | 'pv1'
  | 'pv2'
  | 'wind'
  | 'diesel'
  | 'bess'
  | 'grid'
  | 'buildingLoad'
  | 'ccgLoad'
  | 'evLoad';
export type LoadKey = 'buildingLoad' | 'ccgLoad' | 'evLoad';
export type BusType = 'grid' | 'main' | 'panel' | 'transformer' | 'generator' | 'storage' | 'load';
export type ControllerType = 'pid' | 'adaptive' | 'mpc' | 'rl' | 'droop' | 'fuzzy' | 'hysteresis';
export type BessMode = 'auto' | 'idle' | 'charge' | 'discharge';
export type OptimizationGoal = 'balance' | 'economic' | 'carbon' | 'peak' | 'self';
export type SimulationSourceMode = 'simulation' | 'external' | 'hybrid';
export type SystemStatusLevel = 'nominal' | 'warning' | 'critical';
export type DataSourceConnectionState = 'idle' | 'connecting' | 'connected' | 'error';
export type DataSourceMethod = 'GET';

export interface WeatherData {
  irradiance: number;
  windSpeed: number;
  temperature: number;
  cloudCover: number;
  timestamp: IsoDateString;
}

export interface DeviceState {
  id: string;
  name: string;
  type: DeviceType;
  enabled: boolean;
  powerKw: number;
  ratedPowerKw: number;
}

export interface PVState extends DeviceState {
  type: 'pv';
  irradiance: number;
  temperature: number;
  efficiency: number;
}

export interface WindState extends DeviceState {
  type: 'wind';
  windSpeed: number;
  airDensity: number;
}

export interface DieselState extends DeviceState {
  type: 'diesel';
  setpointKw: number;
  rampRateKw: number;
  fuelCostPerKwh: number;
  carbonFactor: number;
}

export interface BessState extends DeviceState {
  type: 'bess';
  soc: number;
  socMin: number;
  socMax: number;
  capacityKwh: number;
  mode: BessMode;
  commandKw: number;
}

export interface LoadState extends DeviceState {
  type: 'load';
  category: 'building' | 'ccg' | 'ev';
}

export interface GridState extends DeviceState {
  type: 'grid';
  importing: boolean;
  pricePerKwh: number;
  carbonFactor: number;
}

export interface Bus {
  id: number;
  name: string;
  voltage: number;
  x: number;
  y: number;
  type: BusType;
  voltagePu?: number;
}

export interface Line {
  from: number;
  to: number;
  impedance?: number;
  powerKw?: number;
  currentA?: number;
}

export interface TopologyViewport {
  zoom: number;
  panX: number;
  panY: number;
}

export interface PIDParams {
  kp: number;
  ki: number;
  kd: number;
  antiWindup: number;
}

export interface MPCParams {
  horizon: number;
  gridCost: number;
  bessCost: number;
  socCost: number;
  rampCost: number;
  terminalCost: number;
}

export interface RLParams {
  epsilon: number;
  alpha: number;
  gamma: number;
}

export interface DroopParams {
  kp: number;
  kq: number;
  fRef: number;
  vRef: number;
}

export interface FuzzyParams {
  errScale: number;
  derrScale: number;
  outScale: number;
  defuzzMethod: 'centroid' | 'bisector' | 'mom';
}

export interface HysteresisParams {
  upperBand: number;
  lowerBand: number;
  chargeRate: number;
  dischargeRate: number;
  socLow: number;
  socHigh: number;
}

export type ControllerParams =
  | { type: 'pid'; params: PIDParams }
  | { type: 'adaptive'; params: PIDParams }
  | { type: 'mpc'; params: MPCParams }
  | { type: 'rl'; params: RLParams }
  | { type: 'droop'; params: DroopParams }
  | { type: 'fuzzy'; params: FuzzyParams }
  | { type: 'hysteresis'; params: HysteresisParams };

export type ControllerDiagnostics = Record<string, JsonValue>;

export interface ControllerState {
  active: boolean;
  type: ControllerType;
  goal: OptimizationGoal;
  params: ControllerParams;
  lastCommandKw: number;
  diagnostics: ControllerDiagnostics;
}

export interface SimulationMetrics {
  totalGeneration: number;
  totalLoad: number;
  gridPower: number;
  renewablePercent: number;
  selfSufficiency: number;
  operatingCost: number;
  carbonEmissions: number;
  peakGrid: number;
  voltageScore: number;
}

export interface DeviceCollection {
  pv1: PVState;
  pv2: PVState;
  wind: WindState;
  diesel: DieselState;
  bess: BessState;
  grid: GridState;
  buildingLoad: LoadState;
  ccgLoad: LoadState;
  evLoad: LoadState;
}

export interface TopologyState {
  buses: Bus[];
  lines: Line[];
  viewport: TopologyViewport;
}

export interface SystemStatus {
  level: SystemStatusLevel;
  message: string;
}

export interface FieldMapping {
  weather: {
    irradiance: string;
    windSpeed: string;
    temperature: string;
    cloudCover: string;
  };
  loads: {
    buildingLoad: string;
    ccgLoad: string;
    evLoad: string;
  };
  devices: {
    pv1Power: string;
    pv2Power: string;
    windPower: string;
    dieselPower: string;
    bessPower: string;
    bessSoc: string;
    gridPower: string;
  };
}

export interface DataSourceConfiguration {
  id: string;
  name: string;
  mode: SimulationSourceMode;
  enabled: boolean;
  endpoint: string | null;
  method: DataSourceMethod;
  pollingIntervalMs: number;
  fieldMap: FieldMapping;
  headers?: Record<string, string>;
}

export interface DataSourceStatus {
  connectionState: DataSourceConnectionState;
  connected: boolean;
  lastSyncAt: IsoDateString | null;
  lastError: string | null;
  lastLatencyMs: number | null;
}

export interface SimulationSettings {
  weatherAuto: boolean;
  loadAuto: boolean;
}

export interface SystemSnapshot {
  timestamp: IsoDateString;
  running: boolean;
  simTime: number;
  sourceMode: SimulationSourceMode;
  status: SystemStatus;
  settings: SimulationSettings;
  weather: WeatherData;
  devices: DeviceCollection;
  metrics: SimulationMetrics;
  controller: ControllerState;
  topology: TopologyState;
  dataSource: DataSourceConfiguration & DataSourceStatus;
}

export type SimulationState = SystemSnapshot;

export interface ExternalDataPatch {
  timestamp?: IsoDateString;
  weather?: Partial<WeatherData>;
  loads?: Partial<Record<LoadKey, number>>;
  deviceEnabled?: Partial<Record<'pv1' | 'pv2' | 'wind' | 'diesel', boolean>>;
  generation?: Partial<Record<'pv1Power' | 'pv2Power' | 'windPower' | 'dieselPower' | 'gridPower' | 'bessPower', number>>;
  bess?: Partial<Pick<BessState, 'soc' | 'mode' | 'commandKw'>>;
}

export interface TelemetryPoint {
  id?: string;
  runId?: string | null;
  timestamp: IsoDateString;
  sourceMode: SimulationSourceMode;
  pv1Power: number;
  pv2Power: number;
  windPower: number;
  dieselPower: number;
  bessPower: number;
  bessSoc: number;
  gridPower: number;
  buildingLoad: number;
  ccgLoad: number;
  evLoad: number;
  totalGeneration: number;
  totalLoad: number;
  renewablePercent: number;
  selfSufficiency: number;
  cost: number;
  carbon: number;
}

export type DataPoint = TelemetryPoint;

export interface HistoricalAggregate {
  latest: TelemetryPoint | null;
  points: TelemetryPoint[];
}

export interface SimulationRunSummary {
  id: string;
  sourceMode: SimulationSourceMode;
  startedAt: IsoDateString;
  endedAt: IsoDateString | null;
  status: 'running' | 'stopped' | 'reset';
}

export interface AlertEvent {
  type: 'success' | 'warning' | 'critical';
  message: string;
  timestamp: IsoDateString;
}

export interface ApiResponse<T> {
  success: boolean;
  data?: T;
  error?: string;
}

export interface ControlUpdatePayload {
  type?: ControllerType;
  goal?: OptimizationGoal;
  active?: boolean;
  params?: Partial<ControllerParams>;
}

export interface BessControlPayload {
  mode: BessMode;
  setpoint?: number;
}

export interface DeviceTogglePayload {
  device: 'pv1' | 'pv2' | 'wind' | 'diesel';
  enabled: boolean;
}

export interface LoadUpdatePayload {
  load: LoadKey;
  value: number;
}

export interface WeatherUpdatePayload {
  irradiance?: number;
  windSpeed?: number;
  temperature?: number;
  cloudCover?: number;
  weatherAuto?: boolean;
}

export interface SettingsUpdatePayload {
  weatherAuto?: boolean;
  loadAuto?: boolean;
}

export interface TopologyLayoutPayload {
  buses: Bus[];
  viewport?: Partial<TopologyViewport>;
}

export interface CsvExportResult {
  fileName: string;
  content: string;
}

export interface ClientToServerEvents {
  'simulation:start': void;
  'simulation:stop': void;
  'simulation:reset': void;
  'control:setWeather': WeatherUpdatePayload;
  'control:setBessMode': BessControlPayload;
  'control:toggleDevice': DeviceTogglePayload;
  'control:setLoad': LoadUpdatePayload;
  'control:setController': ControlUpdatePayload;
}

export interface ServerToClientEvents {
  'simulation:state': SystemSnapshot;
  'data:history': TelemetryPoint[];
  'simulation:alert': AlertEvent;
}

export interface WsEvents extends ClientToServerEvents, ServerToClientEvents {}
