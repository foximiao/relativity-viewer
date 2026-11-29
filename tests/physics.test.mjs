// tests/physics.test.mjs 鈥?special-relativity core.
// Run: node --test tests/   (Node >= 18, built-in test runner, zero dependencies)

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  C_REAL,
  gamma,
  betaFrom,
  dopplerFactor,
  dopplerWavelengthRatio,
  aberrationCos,
  aberrationTheta,
  contractLength,
  properTime,
  beamingFactor,
  blackbodyRGB,
  wienPeak,
  wavelengthToRGB,
} from '../src/physics.js';

const DEG = Math.PI / 180;

/** Absolute-tolerance closeness assertion with a readable message. */
function closeTo(actual, expected, tol, what = '') {
  assert.ok(
    Number.isFinite(actual) && Math.abs(actual - expected) <= tol,
    `${what || 'value'}: expected ${expected} (卤${tol}), got ${actual} (diff ${Math.abs(actual - expected)})`
  );
}

// ---------------------------------------------------------------------------
// gamma
// ---------------------------------------------------------------------------

test("gamma(0) === 1 exactly (Newtonian limit)", () => {
  assert.equal(gamma(0), 1);
});

test("gamma matches known closed-form values", () => {
  closeTo(gamma(0.5), 1.1547005383792515, 1e-9, 'gamma(0.5)');
  closeTo(gamma(0.9), 2.294157338705618, 1e-9, 'gamma(0.9)');
  closeTo(gamma(0.99), 7.088812050083354, 1e-9, 'gamma(0.99)');
  closeTo(gamma(0.999), 22.366272042129516, 1e-9, 'gamma(0.999)');
});

test("gamma is the Lorentz formula 1/sqrt(1-beta^2) over the whole range", () => {
  for (let i = 0; i <= 200; i++) {
    const b = (i / 200) * 0.999;
    closeTo(gamma(b), 1 / Math.sqrt(1 - b * b), 1e-12, `gamma(${b})`);
  }
});

test("gamma is monotonically increasing on [0, 0.99]", () => {
  let prev = gamma(0);
  for (let i = 1; i <= 990; i++) {
    const b = i / 1000;
    const g = gamma(b);
    assert.ok(g > prev, `gamma(${b}) = ${g} should exceed gamma(${b - 0.001}) = ${prev}`);
    prev = g;
  }
});

test("gamma is even in beta (depends only on |v|)", () => {
  for (const b of [0.1, 0.5, 0.75, 0.99]) {
    closeTo(gamma(-b), gamma(b), 1e-15, `gamma(-${b})`);
  }
});

test("gamma stays finite at and beyond beta = 1 (clamped, never Infinity)", () => {
  for (const b of [1, 1.5, 1e9]) {
    const g = gamma(b);
    assert.ok(Number.isFinite(g) && g > 0, `gamma(${b}) must stay finite, got ${g}`);
  }
});

// ---------------------------------------------------------------------------
// betaFrom
// ---------------------------------------------------------------------------

test("betaFrom maps v/c onto a clamped beta", () => {
  closeTo(betaFrom(0.5 * C_REAL, C_REAL), 0.5, 1e-12, 'betaFrom(0.5c, c)');
  assert.equal(betaFrom(0, C_REAL), 0);
  assert.equal(betaFrom(1234, 0), 0, 'zero c must not divide by zero');
  assert.ok(betaFrom(1e12, 1) < 1, 'beta is always clamped below 1');
  closeTo(betaFrom(-0.25 * C_REAL, C_REAL), 0.25, 1e-12, 'beta is non-negative');
});

// ---------------------------------------------------------------------------
// relativistic Doppler
// ---------------------------------------------------------------------------

test("dopplerFactor at beta=0.5, head-on, is sqrt(3)", () => {
  closeTo(dopplerFactor(0.5, 1), Math.sqrt(3), 1e-9, 'D(0.5, cosTheta=1)');
  closeTo(dopplerFactor(0.5, 1), 1.7320508, 1e-7, 'D(0.5, approaching)');
});

test("dopplerFactor at beta=0.5, receding, is 1/sqrt(3)", () => {
  closeTo(dopplerFactor(0.5, -1), 1 / Math.sqrt(3), 1e-9, 'D(0.5, cosTheta=-1)');
  closeTo(dopplerFactor(0.5, -1), 0.5773503, 1e-7, 'D(0.5, receding)');
});

test("dopplerFactor matches 1/(gamma(1-beta cosTheta)) everywhere", () => {
  for (const b of [0.05, 0.3, 0.6, 0.95]) {
    for (let i = 0; i <= 40; i++) {
      const ct = -1 + i / 20;
      closeTo(
        dopplerFactor(b, ct),
        1 / (gamma(b) * (1 - b * ct)),
        1e-12,
        `D(${b}, ${ct})`
      );
    }
  }
});

test("forward is blue (D > 1) and backward is red (D < 1) for every beta > 0", () => {
  for (const b of [1e-6, 0.001, 0.1, 0.5, 0.75, 0.9, 0.99, 0.999]) {
    const forward = dopplerFactor(b, 1);
    const backward = dopplerFactor(b, -1);
    assert.ok(forward > 1, `forward D must be > 1 at beta=${b}, got ${forward}`);
    assert.ok(backward < 1, `backward D must be < 1 at beta=${b}, got ${backward}`);
    assert.ok(forward > backward, `forward must out-blue backward at beta=${b}`);
  }
});

test("dopplerFactor is symmetric about theta = 90 deg (sees gamma, not beta)", () => {
  for (const b of [0.2, 0.5, 0.9]) {
    closeTo(dopplerFactor(b, 0), 1 / gamma(b), 1e-12, `D(${b}, 0)`);
    closeTo(dopplerFactor(b, -0), 1 / gamma(b), 1e-12, 'transverse is the same from both sides');
  }
});

test("transverse Doppler is a pure redshift at any beta > 0", () => {
  for (const b of [0.1, 0.5, 0.99]) {
    assert.ok(dopplerFactor(b, 0) < 1, 'at 90 deg the observed light is redshifted');
  }
});

test("wavelength ratio is the reciprocal of the Doppler factor", () => {
  for (const b of [0.1, 0.5, 0.9]) {
    for (const ct of [-1, -0.4, 0, 0.6, 1]) {
      closeTo(dopplerWavelengthRatio(b, ct), 1 / dopplerFactor(b, ct), 1e-15, 'lambda_obs/lambda_rest');
    }
  }
  closeTo(dopplerWavelengthRatio(0.5, 1), 1 / Math.sqrt(3), 1e-12, 'blue light is shortened');
});

test("energy consistency: D(beta,cosT) * D(beta,-cosT) = 1 / (gamma^2 (1 - beta^2 cosT^2))", () => {
  for (const b of [0.1, 0.5, 0.9, 0.99]) {
    for (const ct of [-1, -0.3, 0, 0.7, 1]) {
      const g = gamma(b);
      const product = dopplerFactor(b, ct) * dopplerFactor(b, -ct);
      const expected = 1 / (g * g * (1 - b * b * ct * ct));
      closeTo(product, expected, 1e-12, `D*D' at beta=${b}, cosT=${ct}`);
    }
  }
});

test("energy consistency: the product is exactly 1 head-on vs receding (approaching x receding)", () => {
  for (const b of [0.1, 0.5, 0.9, 0.999]) {
    const product = dopplerFactor(b, 1) * dopplerFactor(b, -1);
    closeTo(product, 1, 1e-12, `D_forward * D_backward at beta=${b}`);
  }
});

test("energy consistency: reciprocal frames agree through aberration, D(beta,cosT) * D(-beta,cosT') = 1", () => {
  // Aberrate the ray into the other frame, then ask what it sees: it must be the
  // exact inverse boost, i.e. the two observers disagree by a pure factor of 1.
  for (const b of [0.1, 0.5, 0.9, 0.99]) {
    for (let i = 0; i <= 20; i++) {
      const ct = -1 + i / 10;
      const ctPrime = aberrationCos(b, ct);
      const product = dopplerFactor(b, ct) * dopplerFactor(-b, ctPrime);
      closeTo(product, 1, 1e-10, `reciprocity at beta=${b}, cosT=${ct}`);
    }
  }
});

// ---------------------------------------------------------------------------
// aberration
// ---------------------------------------------------------------------------

test("aberrationCos leaves theta = 0 untouched (exactly 1)", () => {
  for (const b of [0.001, 0.25, 0.5, 0.9]) {
    assert.equal(aberrationCos(b, 1), 1);
    assert.equal(aberrationCos(b, -1), -1);
  }
});

test("aberrationCos(0.5, cos 90 deg) === -0.5", () => {
  // Exactly -0.5 in exact arithmetic; the implementation returns a value that is
  // 5.5e-17 away from -0.5, so this is asserted to double precision, not equality.
  closeTo(aberrationCos(0.5, Math.cos(90 * DEG)), -0.5, 1e-15, 'aberrationCos(0.5, cos 90)');
  assert.ok(aberrationCos(0.5, 0) < 0, 'a 90 deg ray is dragged forward past the transverse plane');
  assert.ok(aberrationCos(0.5, 0) > -0.6, 'and not much past it');
});

test("aberrationTheta keeps the endpoints and matches acos(aberrationCos)", () => {
  for (const b of [0.1, 0.5, 0.9]) {
    closeTo(aberrationTheta(b, 0), 0, 1e-12, `theta'(${b}, 0)`);
    closeTo(aberrationTheta(b, Math.PI), Math.PI, 1e-12, `theta'(${b}, PI)`);
    closeTo(aberrationTheta(b, 0.7), Math.acos(aberrationCos(b, Math.cos(0.7))), 1e-12, 'acos round-trip');
  }
});

test("aberration swings light toward the direction of motion for beta > 0", () => {
  // The headlight effect is a *forward* swing: every ray except the exact axis
  // moves toward theta = 0, so theta' > theta for every 0 < theta < PI.
  for (const b of [0.001, 0.1, 0.3, 0.5, 0.75, 0.9]) {
    for (let deg = 1; deg < 180; deg++) {
      const theta = deg * DEG;
      assert.ok(
        aberrationTheta(b, theta) > theta,
        `beta=${b}: ray at ${deg} deg must swing forward (got ${(aberrationTheta(b, theta) / DEG).toFixed(3)} deg)`
      );
    }
  }
});

test("aberration is monotonic in theta for a fixed beta (no folding)", () => {
  const b = 0.6;
  let prev = aberrationTheta(b, 0);
  for (let i = 1; i <= 180; i++) {
    const next = aberrationTheta(b, i * DEG);
    assert.ok(next > prev, `theta' must grow with theta at ${i} deg`);
    prev = next;
  }
});

test("aberration is a reversible Lorentz boost pair", () => {
  for (const b of [0.1, 0.5, 0.9]) {
    for (let i = 0; i <= 50; i++) {
      const ct = -1 + i / 25;
      closeTo(aberrationCos(-b, aberrationCos(b, ct)), ct, 1e-12, 'boost then inverse boost');
    }
  }
});

test("aberration of a 90 deg ray is the classic cos(theta') = -beta", () => {
  for (const b of [0.1, 0.5, 0.9]) {
    closeTo(aberrationCos(b, 0), -b, 1e-12, `cos(theta') at beta=${b}`);
  }
});

// ---------------------------------------------------------------------------
// contraction / dilation
// ---------------------------------------------------------------------------

test("contractLength(100, 0.6) is 80 m (gamma = 1.25)", () => {
  closeTo(contractLength(100, 0.6), 80, 1e-12, 'L = L0 / gamma');
  closeTo(gamma(0.6), 1.25, 1e-12, 'gamma(0.6)');
});

test("properTime(100, 0.6) is 80 s", () => {
  closeTo(properTime(100, 0.6), 80, 1e-12, 'Delta tau = Delta t / gamma');
});

test("contraction and dilation share the same 1/gamma factor and vanish at rest", () => {
  for (const b of [0, 0.1, 0.5, 0.9, 0.99]) {
    const g = gamma(b);
    closeTo(contractLength(1000, b), 1000 / g, 1e-12, 'contraction');
    closeTo(properTime(1000, b), 1000 / g, 1e-12, 'dilation');
  }
  assert.equal(contractLength(250, 0), 250);
  assert.equal(properTime(250, 0), 250);
});

test("contraction is monotonic: faster means shorter", () => {
  let prev = Infinity;
  for (let i = 0; i <= 99; i++) {
    const L = contractLength(100, i / 100);
    assert.ok(L < prev || i === 0, 'length must shrink as beta grows');
    prev = L;
  }
});

// ---------------------------------------------------------------------------
// beaming
// ---------------------------------------------------------------------------

test("beamingFactor is the Doppler factor cubed by default", () => {
  for (const b of [0.1, 0.5, 0.9]) {
    for (const ct of [-1, -0.5, 0, 0.5, 1]) {
      closeTo(beamingFactor(b, ct), Math.pow(dopplerFactor(b, ct), 3), 1e-12, 'I ~ D^3');
    }
  }
});

test("beamingFactor forward far exceeds beamingFactor backward", () => {
  for (const b of [0.1, 0.5, 0.9, 0.99]) {
    const fwd = beamingFactor(b, 1);
    const bwd = beamingFactor(b, -1);
    assert.ok(fwd > bwd, `forward beaming must win at beta=${b}`);
    assert.ok(fwd > 1 && bwd < 1, `beaming must brighten forward, dim backward at beta=${b}`);
  }
});

test("beamingFactor honours an explicit bolometric power (D^4)", () => {
  closeTo(beamingFactor(0.5, 1, 4), Math.pow(dopplerFactor(0.5, 1), 4), 1e-12, 'bolometric D^4');
});

// ---------------------------------------------------------------------------
// colour
// ---------------------------------------------------------------------------

test("blackbodyRGB returns 3 components, all inside [0, 1]", () => {
  for (let T = 500; T <= 50000; T += 500) {
    const rgb = blackbodyRGB(T);
    assert.equal(rgb.length, 3, 'must be an RGB triple');
    for (const [i, v] of rgb.entries()) {
      assert.ok(Number.isFinite(v), `channel ${i} at ${T} K is not finite`);
      assert.ok(v >= 0 && v <= 1, `channel ${i} at ${T} K is out of range: ${v}`);
    }
  }
});

test("blackbodyRGB handles out-of-range temperatures without leaving [0, 1]", () => {
  for (const T of [-1000, 0, 1, 1e9]) {
    const rgb = blackbodyRGB(T);
    assert.ok(rgb.every((v) => v >= 0 && v <= 1), `clamped output expected at T=${T}, got ${rgb}`);
  }
});

test("blackbodyRGB is cool-red at 2000 K and hot-blue at 20000 K", () => {
  const cool = blackbodyRGB(2000);
  assert.ok(cool[0] > cool[2], `2000 K should be red-dominant, got ${cool}`);
  const hot = blackbodyRGB(20000);
  assert.ok(hot[2] > hot[0], `20000 K should be blue-dominant, got ${hot}`);
});

test("wienPeak shifts the peak by exactly the Doppler factor", () => {
  closeTo(wienPeak(550, 1), 550, 1e-12, 'unshifted');
  closeTo(wienPeak(550, 2), 275, 1e-12, 'blueshift halves the wavelength');
  closeTo(wienPeak(550, 0.5), 1100, 1e-12, 'redshift doubles the wavelength');
});

test("wavelengthToRGB stays inside [0, 1] across the visible band", () => {
  for (let nm = 380; nm <= 780; nm += 1) {
    const rgb = wavelengthToRGB(nm);
    assert.equal(rgb.length, 3);
    for (const v of rgb) {
      assert.ok(Number.isFinite(v) && v >= 0 && v <= 1, `bad channel at ${nm} nm: ${v}`);
    }
  }
});

test("wavelengthToRGB is red at 650 nm, green at 550 nm, blue at 450 nm", () => {
  const red = wavelengthToRGB(650);
  const green = wavelengthToRGB(550);
  const blue = wavelengthToRGB(450);
  assert.ok(red[0] > red[1] && red[0] > red[2], 'red should dominate at 650 nm');
  assert.ok(green[1] > green[0] && green[1] > green[2], 'green should dominate at 550 nm');
  assert.ok(blue[2] > blue[0] && blue[2] > blue[1], 'blue should dominate at 450 nm');
});

// ---------------------------------------------------------------------------
// constants
// ---------------------------------------------------------------------------

test("C_REAL is the exact SI speed of light", () => {
  assert.equal(C_REAL, 299792458);
});
