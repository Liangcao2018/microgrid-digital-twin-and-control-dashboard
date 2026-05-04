// ============================================================================
// NETWORK TOPOLOGY DATA
// ============================================================================

import { Bus, Line } from '../types';

export const DEFAULT_BUSES: Bus[] = [
  { id: 0, name: 'Grid', voltage: 600, x: 6, y: 32, type: 'grid' },
  { id: 1, name: '6D1 Main Panel', voltage: 600, x: 14, y: 32, type: 'main' },
  { id: 2, name: '6D5 Microgrid Panel', voltage: 600, x: 24, y: 36, type: 'main' },
  { id: 3, name: 'MIU Bus', voltage: 347, x: 54, y: 24, type: 'panel' },
  { id: 4, name: '4GM1 CCG Panel', voltage: 480, x: 16, y: 56, type: 'panel' },
  { id: 5, name: '2GM3 Panel', voltage: 208, x: 28, y: 80, type: 'panel' },
  { id: 6, name: 'PV1 Array', voltage: 600, x: 66, y: 68, type: 'generator' },
  { id: 7, name: 'PV2 Array', voltage: 600, x: 82, y: 68, type: 'generator' },
  { id: 8, name: 'BESS', voltage: 600, x: 74, y: 50, type: 'storage' },
  { id: 9, name: 'TX-210', voltage: 600, x: 12, y: 46, type: 'transformer' },
  { id: 10, name: 'TX-301', voltage: 480, x: 20, y: 72, type: 'transformer' },
  { id: 11, name: 'TX-401', voltage: 208, x: 48, y: 84, type: 'transformer' },
  { id: 12, name: 'Building Load', voltage: 208, x: 60, y: 90, type: 'load' },
  { id: 13, name: 'TX-501', voltage: 347, x: 70, y: 28, type: 'transformer' },
  { id: 14, name: 'WTS Input 600V', voltage: 600, x: 40, y: 18, type: 'generator' },
  { id: 15, name: 'TX-CONV', voltage: 600, x: 44, y: 6, type: 'transformer' },
  { id: 16, name: 'WTS Output 600V', voltage: 600, x: 44, y: 12, type: 'generator' },
  { id: 17, name: '3C1 CCG Res', voltage: 120, x: 6, y: 80, type: 'load' },
  { id: 18, name: 'EV Fast Charge', voltage: 600, x: 22, y: 52, type: 'panel' },
  { id: 19, name: 'EV Level 2', voltage: 208, x: 26, y: 88, type: 'panel' },
  { id: 20, name: 'CCG Load Bank', voltage: 480, x: 10, y: 68, type: 'panel' },
  { id: 21, name: 'Diesel Generator', voltage: 600, x: 56, y: 14, type: 'generator' },
];

export const DEFAULT_LINES: Line[] = [
  { from: 0, to: 1, impedance: 0.01 },
  { from: 1, to: 2, impedance: 0.01 },
  { from: 1, to: 9, impedance: 0.02 },
  { from: 9, to: 4, impedance: 0.02 },
  { from: 4, to: 20, impedance: 0.01 },
  { from: 4, to: 10, impedance: 0.02 },
  { from: 10, to: 5, impedance: 0.02 },
  { from: 10, to: 17, impedance: 0.01 },
  { from: 2, to: 18, impedance: 0.01 },
  { from: 5, to: 19, impedance: 0.01 },
  { from: 2, to: 3, impedance: 0.01 },
  { from: 3, to: 13, impedance: 0.02 },
  { from: 13, to: 8, impedance: 0.01 },
  { from: 13, to: 6, impedance: 0.01 },
  { from: 13, to: 7, impedance: 0.01 },
  { from: 3, to: 11, impedance: 0.02 },
  { from: 11, to: 12, impedance: 0.01 },
  { from: 3, to: 14, impedance: 0.01 },
  { from: 14, to: 15, impedance: 0.01 },
  { from: 15, to: 16, impedance: 0.01 },
  { from: 3, to: 21, impedance: 0.01 },
];

// Calculate per-unit voltage based on power flow
export function calculateVoltages(
  buses: Bus[],
  lines: Line[],
  injections: Map<number, number> // Bus ID -> Power injection (kW, positive = generation)
): Map<number, number> {
  const voltages = new Map<number, number>();

  // Simple voltage drop approximation
  // Grid bus is reference (1.0 p.u.)
  voltages.set(0, 1.0);

  // BFS from grid
  const visited = new Set<number>([0]);
  const queue = [0];

  while (queue.length > 0) {
    const currentBus = queue.shift()!;
    const currentVoltage = voltages.get(currentBus) ?? 1.0;

    for (const line of lines) {
      let neighbor: number | null = null;
      if (line.from === currentBus && !visited.has(line.to)) {
        neighbor = line.to;
      } else if (line.to === currentBus && !visited.has(line.from)) {
        neighbor = line.from;
      }

      if (neighbor !== null) {
        visited.add(neighbor);
        queue.push(neighbor);

        // Simplified voltage drop based on power flow
        const injection = injections.get(neighbor) ?? 0;
        const impedance = line.impedance ?? 0.01;
        const voltageDrop = impedance * Math.abs(injection) / 1000; // Simplified

        let newVoltage = currentVoltage;
        if (injection > 0) {
          // Generation raises voltage slightly
          newVoltage = currentVoltage + voltageDrop * 0.1;
        } else {
          // Load drops voltage
          newVoltage = currentVoltage - voltageDrop * 0.5;
        }

        // Clamp to realistic range
        newVoltage = Math.max(0.9, Math.min(1.1, newVoltage));
        voltages.set(neighbor, newVoltage);
      }
    }
  }

  return voltages;
}

// Get line color based on power flow
export function getLineColor(powerKw: number): string {
  if (Math.abs(powerKw) < 1) return '#374151'; // Gray - no flow
  if (powerKw > 0) return '#10b981'; // Green - power flowing
  return '#ef4444'; // Red - reverse flow
}

// Get bus color based on voltage
export function getBusColor(voltagePu: number): string {
  if (voltagePu >= 0.97 && voltagePu <= 1.03) return '#10b981'; // Green - normal
  if (voltagePu >= 0.95 && voltagePu < 0.97) return '#f59e0b'; // Amber - warning low
  if (voltagePu > 1.03 && voltagePu <= 1.05) return '#f59e0b'; // Amber - warning high
  return '#ef4444'; // Red - critical
}
