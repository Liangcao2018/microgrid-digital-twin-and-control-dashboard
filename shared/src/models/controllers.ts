// ============================================================================
// CONTROLLERS - PID, MPC, RL, Droop, Fuzzy, Hysteresis
// ============================================================================

import {
  PIDParams,
  MPCParams,
  RLParams,
  DroopParams,
  FuzzyParams,
  HysteresisParams,
} from '../types';

// ============================================================================
// PID CONTROLLER
// ============================================================================

export interface PIDState {
  error: number;
  pTerm: number;
  iTerm: number;
  dTerm: number;
  integral: number;
  output: number;
}

export class PIDController {
  private params: PIDParams;
  private integral: number = 0;
  private prevError: number = 0;
  private state: PIDState = {
    error: 0, pTerm: 0, iTerm: 0, dTerm: 0, integral: 0, output: 0
  };

  constructor(params: PIDParams) {
    this.params = { ...params };
  }

  compute(setpoint: number, measured: number, dt: number = 1): number {
    const error = setpoint - measured;

    // Proportional term
    const pTerm = this.params.kp * error;

    // Integral term with anti-windup
    this.integral += error * dt;
    this.integral = Math.max(-this.params.antiWindup, Math.min(this.params.antiWindup, this.integral));
    const iTerm = this.params.ki * this.integral;

    // Derivative term
    const dTerm = this.params.kd * (error - this.prevError) / dt;
    this.prevError = error;

    const output = pTerm + iTerm + dTerm;

    this.state = { error, pTerm, iTerm, dTerm, integral: this.integral, output };
    return output;
  }

  reset(): void {
    this.integral = 0;
    this.prevError = 0;
  }

  setParams(params: Partial<PIDParams>): void {
    this.params = { ...this.params, ...params };
  }

  getParams(): PIDParams {
    return { ...this.params };
  }

  getState(): PIDState {
    return { ...this.state };
  }
}

// ============================================================================
// ADAPTIVE PID CONTROLLER
// ============================================================================

export class AdaptivePIDController extends PIDController {
  private adaptiveKp: number;
  private adaptiveKi: number;
  private adaptiveKd: number;

  constructor(params: PIDParams) {
    super(params);
    this.adaptiveKp = params.kp;
    this.adaptiveKi = params.ki;
    this.adaptiveKd = params.kd;
  }

  computeAdaptive(setpoint: number, measured: number, dt: number = 1): number {
    const error = Math.abs(setpoint - measured);

    // Adapt gains based on error magnitude
    const baseParams = this.getParams();
    if (error > 50) {
      // Large error: increase proportional, decrease integral
      this.adaptiveKp = baseParams.kp * 1.5;
      this.adaptiveKi = baseParams.ki * 0.5;
    } else if (error > 20) {
      // Medium error: balanced
      this.adaptiveKp = baseParams.kp * 1.2;
      this.adaptiveKi = baseParams.ki * 0.8;
    } else {
      // Small error: more integral action
      this.adaptiveKp = baseParams.kp;
      this.adaptiveKi = baseParams.ki * 1.2;
    }

    // Temporarily set adaptive params
    this.setParams({
      kp: this.adaptiveKp,
      ki: this.adaptiveKi,
      kd: this.adaptiveKd,
    });

    return this.compute(setpoint, measured, dt);
  }

  getAdaptiveFactors(): { kp: number; ki: number; kd: number } {
    return {
      kp: this.adaptiveKp,
      ki: this.adaptiveKi,
      kd: this.adaptiveKd,
    };
  }
}

// ============================================================================
// MPC CONTROLLER (Simplified)
// ============================================================================

export interface MPCState {
  horizon: number;
  bessOptimal: number;
  gridPredicted: number;
  socPredicted: number;
  totalCost: number;
  iterations: number;
}

export class MPCController {
  private params: MPCParams;
  private state: MPCState = {
    horizon: 10, bessOptimal: 0, gridPredicted: 0, socPredicted: 50, totalCost: 0, iterations: 0
  };

  constructor(params: MPCParams) {
    this.params = { ...params };
  }

  /**
   * Simplified MPC: solve for optimal BESS power over horizon
   */
  compute(
    currentSoc: number,
    predictedLoad: number[],
    predictedRenewable: number[],
    bessCapacityKwh: number,
    bessMaxPowerKw: number
  ): number {
    const N = Math.min(this.params.horizon, predictedLoad.length);
    let bestBessPower = 0;
    let minCost = Infinity;

    // Simple brute-force search over discrete BESS power levels
    const steps = 13; // -60 to +60 kW in 10kW steps
    for (let i = 0; i <= steps; i++) {
      const bessPower = -bessMaxPowerKw + (i * 2 * bessMaxPowerKw / steps);
      let cost = 0;
      let soc = currentSoc;

      for (let k = 0; k < N; k++) {
        const load = predictedLoad[k] ?? predictedLoad[predictedLoad.length - 1];
        const renewable = predictedRenewable[k] ?? predictedRenewable[predictedRenewable.length - 1];
        const gridPower = load - renewable - bessPower;

        // Grid cost
        cost += this.params.gridCost * Math.pow(gridPower, 2);

        // BESS cost (wear)
        cost += this.params.bessCost * Math.pow(bessPower, 2);

        // SOC tracking cost
        soc -= (bessPower / bessCapacityKwh) * (1 / 60); // 1 min step
        const socError = soc - 0.5;
        cost += this.params.socCost * Math.pow(socError, 2);

        // Ramp cost (simplified)
        cost += this.params.rampCost * Math.abs(bessPower);
      }

      // Terminal cost
      const finalSocError = soc - 0.5;
      cost += this.params.terminalCost * Math.pow(finalSocError, 2);

      if (cost < minCost) {
        minCost = cost;
        bestBessPower = bessPower;
      }
    }

    this.state = {
      horizon: N,
      bessOptimal: bestBessPower,
      gridPredicted: predictedLoad[0] - predictedRenewable[0] - bestBessPower,
      socPredicted: currentSoc - (bestBessPower / bessCapacityKwh) * (N / 60),
      totalCost: minCost,
      iterations: steps + 1,
    };

    return bestBessPower;
  }

  setParams(params: Partial<MPCParams>): void {
    this.params = { ...this.params, ...params };
  }

  getState(): MPCState {
    return { ...this.state };
  }
}

// ============================================================================
// RL CONTROLLER (Q-Learning)
// ============================================================================

export interface RLState {
  qTableSize: number;
  currentState: string;
  selectedAction: string;
  lastReward: number;
  epsilon: number;
  episodes: number;
}

export class RLController {
  private params: RLParams;
  private qTable: Map<string, Map<string, number>> = new Map();
  private lastState: string = '';
  private lastAction: string = '';
  private episodes: number = 0;
  private internalState: RLState = {
    qTableSize: 0, currentState: '-', selectedAction: '-', lastReward: 0, epsilon: 0.2, episodes: 0
  };

  // Discrete actions: BESS power levels
  private actions = ['-60', '-40', '-20', '0', '20', '40', '60'];

  constructor(params: RLParams) {
    this.params = { ...params };
  }

  private discretizeState(soc: number, gridImbalance: number): string {
    const socBucket = Math.floor(soc * 5); // 0-4
    const gridBucket = Math.floor((gridImbalance + 100) / 40); // -100 to 100 -> 0-5
    return `${socBucket}_${gridBucket}`;
  }

  private getQValue(state: string, action: string): number {
    const stateQ = this.qTable.get(state);
    if (!stateQ) return 0;
    return stateQ.get(action) ?? 0;
  }

  private setQValue(state: string, action: string, value: number): void {
    if (!this.qTable.has(state)) {
      this.qTable.set(state, new Map());
    }
    this.qTable.get(state)!.set(action, value);
  }

  compute(soc: number, gridImbalance: number): number {
    const state = this.discretizeState(soc, gridImbalance);

    // Epsilon-greedy action selection
    let action: string;
    if (Math.random() < this.params.epsilon) {
      // Explore: random action
      action = this.actions[Math.floor(Math.random() * this.actions.length)];
    } else {
      // Exploit: best known action
      let bestQ = -Infinity;
      action = '0';
      for (const a of this.actions) {
        const q = this.getQValue(state, a);
        if (q > bestQ) {
          bestQ = q;
          action = a;
        }
      }
    }

    // Update Q-table for previous state-action (if exists)
    if (this.lastState && this.lastAction) {
      const reward = -Math.abs(gridImbalance); // Reward = negative grid deviation
      const oldQ = this.getQValue(this.lastState, this.lastAction);
      const maxNextQ = Math.max(...this.actions.map(a => this.getQValue(state, a)));
      const newQ = oldQ + this.params.alpha * (reward + 0.9 * maxNextQ - oldQ);
      this.setQValue(this.lastState, this.lastAction, newQ);
      this.internalState.lastReward = reward;
    }

    this.lastState = state;
    this.lastAction = action;
    this.episodes++;

    this.internalState = {
      qTableSize: this.qTable.size,
      currentState: state,
      selectedAction: action,
      lastReward: this.internalState.lastReward,
      epsilon: this.params.epsilon,
      episodes: this.episodes,
    };

    return parseFloat(action);
  }

  setParams(params: Partial<RLParams>): void {
    this.params = { ...this.params, ...params };
  }

  getState(): RLState {
    return { ...this.internalState };
  }

  reset(): void {
    this.qTable.clear();
    this.lastState = '';
    this.lastAction = '';
    this.episodes = 0;
  }
}

// ============================================================================
// DROOP CONTROLLER
// ============================================================================

export interface DroopState {
  deltaF: number;
  deltaV: number;
  pOut: number;
  qOut: number;
  bessCommand: number;
}

export class DroopController {
  private params: DroopParams;
  private state: DroopState = { deltaF: 0, deltaV: 0, pOut: 0, qOut: 0, bessCommand: 0 };

  constructor(params: DroopParams) {
    this.params = { ...params };
  }

  compute(frequency: number, voltage: number): { pDroop: number; qDroop: number } {
    const deltaF = this.params.fRef - frequency;
    const deltaV = this.params.vRef - voltage;

    // P-f droop
    const pDroop = this.params.kp * deltaF;

    // Q-V droop
    const qDroop = this.params.kq * deltaV;

    this.state = {
      deltaF,
      deltaV,
      pOut: pDroop,
      qOut: qDroop,
      bessCommand: pDroop,
    };

    return { pDroop, qDroop };
  }

  setParams(params: Partial<DroopParams>): void {
    this.params = { ...this.params, ...params };
  }

  getState(): DroopState {
    return { ...this.state };
  }
}

// ============================================================================
// FUZZY CONTROLLER
// ============================================================================

export interface FuzzyState {
  errorNorm: number;
  derrNorm: number;
  firedRules: string;
  outputNorm: number;
  bessCommand: number;
}

export class FuzzyController {
  private params: FuzzyParams;
  private prevError: number = 0;
  private state: FuzzyState = {
    errorNorm: 0, derrNorm: 0, firedRules: '-', outputNorm: 0, bessCommand: 0
  };

  constructor(params: FuzzyParams) {
    this.params = { ...params };
  }

  // Triangular membership function
  private triangle(x: number, a: number, b: number, c: number): number {
    if (x <= a || x >= c) return 0;
    if (x <= b) return (x - a) / (b - a);
    return (c - x) / (c - b);
  }

  compute(error: number): number {
    const errNorm = error / this.params.errScale;
    const derr = error - this.prevError;
    const derrNorm = derr / this.params.derrScale;
    this.prevError = error;

    // Fuzzification: NB, NS, ZE, PS, PB
    const errNB = this.triangle(errNorm, -2, -1, -0.5);
    const errNS = this.triangle(errNorm, -1, -0.5, 0);
    const errZE = this.triangle(errNorm, -0.5, 0, 0.5);
    const errPS = this.triangle(errNorm, 0, 0.5, 1);
    const errPB = this.triangle(errNorm, 0.5, 1, 2);

    const derrNB = this.triangle(derrNorm, -2, -1, 0);
    const derrZE = this.triangle(derrNorm, -1, 0, 1);
    const derrPB = this.triangle(derrNorm, 0, 1, 2);

    // Simple rule base (5 rules)
    const rules: { weight: number; output: number; name: string }[] = [
      { weight: Math.min(errNB, derrNB), output: -1, name: 'NB' },
      { weight: Math.min(errNS, derrZE), output: -0.5, name: 'NS' },
      { weight: Math.min(errZE, derrZE), output: 0, name: 'ZE' },
      { weight: Math.min(errPS, derrZE), output: 0.5, name: 'PS' },
      { weight: Math.min(errPB, derrPB), output: 1, name: 'PB' },
    ];

    // Centroid defuzzification
    let weightedSum = 0;
    let totalWeight = 0;
    const firedRules: string[] = [];

    for (const rule of rules) {
      if (rule.weight > 0.01) {
        firedRules.push(rule.name);
        weightedSum += rule.weight * rule.output;
        totalWeight += rule.weight;
      }
    }

    const outputNorm = totalWeight > 0 ? weightedSum / totalWeight : 0;
    const bessCommand = outputNorm * this.params.outScale;

    this.state = {
      errorNorm: errNorm,
      derrNorm: derrNorm,
      firedRules: firedRules.join(', ') || '-',
      outputNorm,
      bessCommand,
    };

    return bessCommand;
  }

  setParams(params: Partial<FuzzyParams>): void {
    this.params = { ...this.params, ...params };
  }

  getState(): FuzzyState {
    return { ...this.state };
  }
}

// ============================================================================
// HYSTERESIS CONTROLLER
// ============================================================================

export type HysteresisZone = 'UPPER' | 'DEADBAND' | 'LOWER';
export type HysteresisOperatingState = 'IDLE' | 'CHARGING' | 'DISCHARGING';

export interface HysteresisState {
  gridError: number;
  zone: HysteresisZone;
  operatingState: HysteresisOperatingState;
  socStatus: 'LOW' | 'NORMAL' | 'HIGH';
  bessCommand: number;
}

export class HysteresisController {
  private params: HysteresisParams;
  private operatingState: HysteresisOperatingState = 'IDLE';
  private state: HysteresisState = {
    gridError: 0, zone: 'DEADBAND', operatingState: 'IDLE', socStatus: 'NORMAL', bessCommand: 0
  };

  constructor(params: HysteresisParams) {
    this.params = { ...params };
  }

  compute(gridError: number, soc: number): number {
    // Determine zone
    let zone: HysteresisZone;
    if (gridError > this.params.upperBand) {
      zone = 'UPPER';
    } else if (gridError < this.params.lowerBand) {
      zone = 'LOWER';
    } else {
      zone = 'DEADBAND';
    }

    // SOC status
    let socStatus: 'LOW' | 'NORMAL' | 'HIGH';
    if (soc < this.params.socLow) {
      socStatus = 'LOW';
    } else if (soc > this.params.socHigh) {
      socStatus = 'HIGH';
    } else {
      socStatus = 'NORMAL';
    }

    // State machine
    let bessCommand = 0;
    switch (zone) {
      case 'UPPER':
        // Grid importing too much, discharge to help
        if (socStatus !== 'LOW') {
          this.operatingState = 'DISCHARGING';
          bessCommand = this.params.dischargeRate;
        } else {
          this.operatingState = 'IDLE';
        }
        break;
      case 'LOWER':
        // Grid exporting (excess renewable), charge
        if (socStatus !== 'HIGH') {
          this.operatingState = 'CHARGING';
          bessCommand = -this.params.chargeRate;
        } else {
          this.operatingState = 'IDLE';
        }
        break;
      case 'DEADBAND':
        // Maintain previous state with hysteresis
        if (this.operatingState === 'DISCHARGING' && gridError > 0) {
          bessCommand = this.params.dischargeRate * 0.5; // Reduced power
        } else if (this.operatingState === 'CHARGING' && gridError < 0) {
          bessCommand = -this.params.chargeRate * 0.5;
        } else {
          this.operatingState = 'IDLE';
        }
        break;
    }

    this.state = {
      gridError,
      zone,
      operatingState: this.operatingState,
      socStatus,
      bessCommand,
    };

    return bessCommand;
  }

  setParams(params: Partial<HysteresisParams>): void {
    this.params = { ...this.params, ...params };
  }

  getState(): HysteresisState {
    return { ...this.state };
  }
}
