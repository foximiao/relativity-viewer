// physics.js — Special relativity core. Pure functions, unit tested.
// All formulas from Einstein (1905) "Zur Elektrodynamik bewegter Körper";
// Doppler / aberration: Rybicki & Lightman, "Radiative Processes in Astrophysics" §4.6.
// Terrell rotation: Terrell (1959) Phys. Rev. 116, 1041; Penrose (1959).

export const C_REAL = 299792458; // m/s, exact by definition

/** Lorentz factor. beta = v/c, 0 <= beta < 1. */
export function gamma(beta) {
  const b = Math.min(Math.abs(beta), 0.999999999);
  return 1 / Math.sqrt(1 - b * b);
}

/** beta from v (m/s) and the *slowed* speed of light c. */
export function betaFrom(v, c) {
  if (!(c > 0)) return 0;
  return Math.min(Math.abs(v) / c, 0.999999999);
}

/**
 * Relativistic Doppler factor D = 1 / (gamma * (1 - beta * cosTheta)).
 * theta = 0 -> head-on (blueshift, D > 1); theta = PI -> receding (redshift, D < 1).
 */
export function dopplerFactor(beta, cosTheta) {
  const g = gamma(beta);
  const d = g * (1 - beta * cosTheta);
  return 1 / d;
}

/** Observed wavelength ratio lambda_obs / lambda_rest = 1 / D. */
export function dopplerWavelengthRatio(beta, cosTheta) {
  return 1 / dopplerFactor(beta, cosTheta);
}

/**
 * Aberration: a ray arriving at angle theta in the source frame appears at
 * cos(theta') = (cos(theta) - beta) / (1 - beta * cos(theta)).
 */
export function aberrationCos(beta, cosTheta) {
  return (cosTheta - beta) / (1 - beta * cosTheta);
}
export function aberrationTheta(beta, theta) {
  const ct = Math.cos(theta);
  const ct2 = aberrationCos(beta, ct);
  const clamped = Math.max(-1, Math.min(1, ct2));
  return Math.acos(clamped);
}

/** Length contraction: a length L0 along the direction of motion measures L0 / gamma. */
export function contractLength(L0, beta) {
  return L0 / gamma(beta);
}

/** Proper time elapsed for a traveller vs. coordinate time in the rest frame. */
export function properTime(tau0, beta) {
  return tau0 / gamma(beta);
}

/** Relativistic beaming (searchlight): intensity boost I_obs / I_emit = D^3 (or D^4 bolometric). */
export function beamingFactor(beta, cosTheta, power = 3) {
  return Math.pow(dopplerFactor(beta, cosTheta), power);
}

/** Colour of a blackbody at wavelength lambda (m) shifted by Doppler factor D -> RGB in [0,1]^3. */
export function blackbodyRGB(tempK) {
  const t = Math.max(1000, Math.min(40000, tempK)) / 100;
  let r, g, b;
  if (t <= 66) { r = 255; } else { r = 329.698727446 * Math.pow(t - 60, -0.1332047592); }
  if (t <= 66) { g = 99.4708025861 * Math.log(t) - 161.1195681661; }
  else { g = 288.1221695283 * Math.pow(t - 60, -0.0755148492); }
  if (t >= 66) { b = 255; }
  else if (t <= 19) { b = 0; }
  else { b = 138.5177312231 * Math.log(t - 10) - 305.0447927307; }
  return [r / 255, g / 255, b / 255].map(v => Math.max(0, Math.min(1, v)));
}

/** Approximate wavelength (nm) of a blackbody peak (Wien). */
export function wienPeak(nm, doppler) {
  return nm / doppler;
}

/** Visible-ish spectrum sample: wavelength -> RGB, for Doppler tinting. */
export function wavelengthToRGB(nm) {
  let r = 0, g = 0, b = 0;
  if (nm >= 380 && nm < 440) { r = -(nm - 440) / 60; b = 1; }
  else if (nm < 490) { g = (nm - 440) / 50; b = 1; }
  else if (nm < 510) { g = 1; b = -(nm - 510) / 20; }
  else if (nm < 580) { r = (nm - 510) / 70; g = 1; }
  else if (nm < 645) { r = 1; g = -(nm - 645) / 65; }
  else if (nm <= 780) { r = 1; }
  let f = 1;
  if (nm > 700) f = 0.3 + 0.7 * (780 - nm) / 80;
  else if (nm < 420) f = 0.3 + 0.7 * (nm - 380) / 40;
  return [Math.pow(r * f, 0.8), Math.pow(g * f, 0.8), Math.pow(b * f, 0.8)];
}
