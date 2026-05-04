// ============================================================================
// WIND TURBINE MODEL
// ============================================================================

export interface WindTurbineConfig {
  id: string;
  name: string;
  ratedPowerKw?: number;      // default 60
  cutInSpeed?: number;        // m/s, default 3
  ratedSpeed?: number;        // m/s, default 12
  cutOutSpeed?: number;       // m/s, default 25
  siteAltitudeM?: number;     // meters, default 100
}

export class WindTurbine {
  readonly id: string;
  readonly name: string;
  readonly ratedPowerKw: number;
  readonly cutInSpeed: number;
  readonly ratedSpeed: number;
  readonly cutOutSpeed: number;
  private siteAltitudeM: number;
  private enabled: boolean = true;

  constructor(config: WindTurbineConfig) {
    this.id = config.id;
    this.name = config.name;
    this.ratedPowerKw = config.ratedPowerKw ?? 60;
    this.cutInSpeed = config.cutInSpeed ?? 3;
    this.ratedSpeed = config.ratedSpeed ?? 12;
    this.cutOutSpeed = config.cutOutSpeed ?? 25;
    this.siteAltitudeM = config.siteAltitudeM ?? 100;
  }

  /**
   * Calculate air density based on temperature and altitude
   * Using barometric formula
   */
  private airDensity(temperatureC: number = 20): number {
    const T = temperatureC + 273.15; // Kelvin
    // Pressure at altitude using barometric formula
    const p0 = 101325 * Math.pow(1 - 2.25577e-5 * this.siteAltitudeM, 5.25588);
    // Ideal gas law: rho = p / (R * T)
    return p0 / (287.058 * T);
  }

  /**
   * Calculate power output including wind gusts
   * @param windSpeed Base wind speed in m/s
   * @param temperatureC Ambient temperature in °C
   */
  getPower(windSpeed: number, temperatureC: number = 20): number {
    if (!this.enabled) return 0;

    // Add realistic wind gust variation
    const time = Date.now() / 1000;
    const gust = Math.sin(time * 0.5) * 1.5 + (Math.random() - 0.5) * 2.0;
    const v = Math.max(0, windSpeed + gust);

    // Check operating range
    if (v < this.cutInSpeed || v > this.cutOutSpeed) return 0;

    // Air density correction factor (reference: 1.225 kg/m³)
    const densityFactor = this.airDensity(temperatureC) / 1.225;

    let basePower: number;
    if (v >= this.ratedSpeed) {
      // At or above rated speed: constant rated power
      basePower = this.ratedPowerKw;
    } else {
      // Between cut-in and rated: cubic relationship
      basePower = this.ratedPowerKw * Math.pow(
        (v - this.cutInSpeed) / (this.ratedSpeed - this.cutInSpeed),
        3
      );
    }

    return Math.max(0, Math.min(basePower * densityFactor, this.ratedPowerKw));
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  getState(windSpeed: number, temperatureC: number) {
    return {
      id: this.id,
      name: this.name,
      type: 'wind' as const,
      enabled: this.enabled,
      powerKw: this.getPower(windSpeed, temperatureC),
      ratedPowerKw: this.ratedPowerKw,
      windSpeed,
      airDensity: this.airDensity(temperatureC),
    };
  }
}
