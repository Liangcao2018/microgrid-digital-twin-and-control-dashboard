// ============================================================================
// PV SYSTEM MODEL
// ============================================================================

export interface PVSystemConfig {
  id: string;
  name: string;
  ratedPowerKw: number;
  moduleTempCoeff?: number;  // default -0.004 per °C
  shading?: number;          // 0-1
  aging?: number;            // 0-0.3
}

export class PVSystem {
  readonly id: string;
  readonly name: string;
  readonly ratedPowerKw: number;
  private moduleTempCoeff: number;
  private shading: number;
  private aging: number;
  private enabled: boolean = true;

  constructor(config: PVSystemConfig) {
    this.id = config.id;
    this.name = config.name;
    this.ratedPowerKw = config.ratedPowerKw;
    this.moduleTempCoeff = config.moduleTempCoeff ?? -0.004;
    this.shading = config.shading ?? 0;
    this.aging = config.aging ?? 0;
  }

  /**
   * Calculate inverter efficiency based on loading fraction
   */
  private inverterEfficiency(loadFraction: number): number {
    const f = Math.max(0, Math.min(1, loadFraction));
    // Efficiency curve: peaks around 60% loading
    return Math.max(0.9, Math.min(0.985, 0.92 + 0.08 * f - 0.04 * Math.pow(f - 0.6, 2)));
  }

  /**
   * MPPT tracking factor with small random variations
   */
  private mpptFactor(): number {
    const noise = 0.98 + (Math.random() - 0.5) * 0.01;
    return Math.max(0.95, Math.min(1.0, noise));
  }

  /**
   * Calculate AC power output
   * @param irradiance Solar irradiance in W/m²
   * @param temperature Ambient temperature in °C
   */
  getPower(irradiance: number, temperature: number = 25): number {
    if (!this.enabled) return 0;

    const G = Math.max(0, irradiance);

    // Temperature derating factor
    const tempFactor = 1 + this.moduleTempCoeff * (temperature - 25);

    // Shading loss
    const shadingFactor = 1 - Math.max(0, Math.min(1, this.shading));

    // Aging loss
    const agingFactor = 1 - Math.max(0, Math.min(0.3, this.aging));

    // DC power calculation
    const dcPower = this.ratedPowerKw * (G / 1000) * tempFactor * shadingFactor * agingFactor;

    // MPPT efficiency
    const mppt = this.mpptFactor();

    // Inverter efficiency based on loading
    const acFrac = Math.min(1, dcPower / this.ratedPowerKw);
    const invEff = this.inverterEfficiency(acFrac);

    // AC power output
    const acPower = dcPower * mppt * invEff;

    return Math.max(0, Math.min(acPower, this.ratedPowerKw));
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  setShading(shading: number): void {
    this.shading = Math.max(0, Math.min(1, shading));
  }

  setAging(aging: number): void {
    this.aging = Math.max(0, Math.min(0.3, aging));
  }

  getState(irradiance: number, temperature: number) {
    return {
      id: this.id,
      name: this.name,
      type: 'pv' as const,
      enabled: this.enabled,
      powerKw: this.getPower(irradiance, temperature),
      ratedPowerKw: this.ratedPowerKw,
      irradiance,
      temperature,
      efficiency: this.inverterEfficiency(0.6),
    };
  }
}
