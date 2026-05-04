// ============================================================================
// BATTERY ENERGY STORAGE SYSTEM (BESS) MODEL
// ============================================================================

import { BessMode } from '../types';

export interface BatterySystemConfig {
  id: string;
  name: string;
  ratedPowerKw?: number;      // default 60
  capacityKwh?: number;       // default 120
  initialSoc?: number;        // 0-1, default 0.5
  socMin?: number;            // default 0.2
  socMax?: number;            // default 0.9
  rampKwPerStep?: number;     // default 10
  internalResistance?: number; // default 0.05
}

export interface BatteryStepResult {
  powerKw: number;
  soc: number;
  efficiency: number;
  heatLossKw: number;
}

export class BatterySystem {
  readonly id: string;
  readonly name: string;
  readonly ratedPowerKw: number;
  readonly capacityKwh: number;
  readonly socMin: number;
  readonly socMax: number;
  private rampKwPerStep: number;
  private internalResistance: number;

  private soc: number;
  private lastPowerKw: number = 0;
  private cycleFade: number = 0;
  private mode: BessMode = 'auto';
  private manualSetpoint: number = 0;

  constructor(config: BatterySystemConfig) {
    this.id = config.id;
    this.name = config.name;
    this.ratedPowerKw = config.ratedPowerKw ?? 60;
    this.capacityKwh = config.capacityKwh ?? 120;
    this.soc = config.initialSoc ?? 0.5;
    this.socMin = config.socMin ?? 0.2;
    this.socMax = config.socMax ?? 0.9;
    this.rampKwPerStep = config.rampKwPerStep ?? 10;
    this.internalResistance = config.internalResistance ?? 0.05;
  }

  /**
   * Calculate efficiency based on power level
   * Higher efficiency at lower power levels
   */
  private efficiencyFromPower(powerKw: number): number {
    const loadFraction = Math.min(1, Math.abs(powerKw) / this.ratedPowerKw);
    return 0.92 + 0.06 * (1 - Math.pow(loadFraction, 0.7));
  }

  /**
   * Step the battery simulation
   * @param commandKw Desired power: positive = discharge, negative = charge
   * @param dtHours Time step in hours (default 1/60 = 1 minute)
   */
  step(commandKw: number, dtHours: number = 1 / 60): BatteryStepResult {
    // Apply power limits
    let powerKw = Math.max(-this.ratedPowerKw, Math.min(commandKw, this.ratedPowerKw));

    // Apply ramp rate limit
    const ramped = Math.max(
      this.lastPowerKw - this.rampKwPerStep,
      Math.min(this.lastPowerKw + this.rampKwPerStep, powerKw)
    );
    powerKw = ramped;

    // Calculate efficiency and losses
    const eff = this.efficiencyFromPower(powerKw);
    const heatLossKw = Math.pow(powerKw, 2) * 0.0005;

    // Net energy change (positive = energy flowing out)
    const netKw = powerKw > 0
      ? powerKw * eff - heatLossKw
      : powerKw / eff - heatLossKw;

    // Update SOC (negative netKw means charging, increases SOC)
    const fadedCapacity = this.capacityKwh * (1 - Math.min(0.2, this.cycleFade));
    const deltaEnergy = -netKw * dtHours;
    this.soc += deltaEnergy / fadedCapacity;

    // Clamp SOC
    this.soc = Math.max(this.socMin, Math.min(this.soc, this.socMax));

    // Check SOC limits
    let actualPower = powerKw;
    if (this.soc >= this.socMax && powerKw < 0) {
      actualPower = 0; // Stop charging when full
    }
    if (this.soc <= this.socMin && powerKw > 0) {
      actualPower = 0; // Stop discharging when empty
    }

    this.lastPowerKw = actualPower;

    return {
      powerKw: actualPower,
      soc: this.soc,
      efficiency: eff,
      heatLossKw,
    };
  }

  /**
   * Get commanded power based on mode and grid imbalance
   */
  getCommandPower(gridImbalanceKw: number): number {
    switch (this.mode) {
      case 'idle':
        return 0;
      case 'charge':
        return -Math.abs(this.manualSetpoint); // Negative = charging
      case 'discharge':
        return Math.abs(this.manualSetpoint);  // Positive = discharging
      case 'auto':
      default:
        // Auto mode: balance grid
        // If grid is importing (positive), discharge to reduce import
        // If grid is exporting (negative), charge to absorb excess
        return gridImbalanceKw;
    }
  }

  setMode(mode: BessMode, setpoint?: number): void {
    this.mode = mode;
    if (setpoint !== undefined) {
      this.manualSetpoint = Math.max(0, Math.min(setpoint, this.ratedPowerKw));
    }
  }

  getMode(): BessMode {
    return this.mode;
  }

  getSoc(): number {
    return this.soc;
  }

  setSoc(soc: number): void {
    this.soc = Math.max(this.socMin, Math.min(this.socMax, soc));
  }

  reset(): void {
    this.soc = 0.5;
    this.lastPowerKw = 0;
    this.mode = 'auto';
    this.manualSetpoint = 0;
  }

  syncState(input: {
    soc?: number;
    powerKw?: number;
    mode?: BessMode;
    commandKw?: number;
  }): void {
    if (input.soc !== undefined) {
      this.setSoc(input.soc);
    }
    if (input.powerKw !== undefined) {
      this.lastPowerKw = Math.max(-this.ratedPowerKw, Math.min(input.powerKw, this.ratedPowerKw));
    }
    if (input.mode !== undefined) {
      this.mode = input.mode;
    }
    if (input.commandKw !== undefined) {
      this.manualSetpoint = Math.max(0, Math.min(Math.abs(input.commandKw), this.ratedPowerKw));
    }
  }

  getState() {
    return {
      id: this.id,
      name: this.name,
      type: 'bess' as const,
      enabled: true,
      powerKw: this.lastPowerKw,
      ratedPowerKw: this.ratedPowerKw,
      soc: this.soc,
      socMin: this.socMin,
      socMax: this.socMax,
      capacityKwh: this.capacityKwh,
      mode: this.mode,
      commandKw: this.manualSetpoint,
    };
  }
}
