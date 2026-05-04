// ============================================================================
// SHARED MODULE - Entry Point
// ============================================================================

// Types
export * from './types';

// Models
export { PVSystem, type PVSystemConfig } from './models/pv-system';
export { WindTurbine, type WindTurbineConfig } from './models/wind-turbine';
export { BatterySystem, type BatterySystemConfig, type BatteryStepResult } from './models/battery-system';
export {
  MicrogridEngine,
  DEFAULT_CONTROLLER_PARAMS,
  DEFAULT_FIELD_MAP,
  createDefaultDataSourceConfig,
  createDefaultDataSourceStatus,
  createDefaultSettings,
  createDefaultTopology,
  createDefaultViewport,
} from './models/microgrid-engine';

// Controllers
export {
  PIDController,
  AdaptivePIDController,
  MPCController,
  RLController,
  DroopController,
  FuzzyController,
  HysteresisController,
  type PIDState,
  type MPCState,
  type RLState,
  type DroopState,
  type FuzzyState,
  type HysteresisState,
  type HysteresisZone,
  type HysteresisOperatingState,
} from './models/controllers';

// Topology
export {
  DEFAULT_BUSES,
  DEFAULT_LINES,
  calculateVoltages,
  getLineColor,
  getBusColor,
} from './models/topology';
