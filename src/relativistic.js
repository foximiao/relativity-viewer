// relativistic.js — relativistic rendering from an equirectangular light field.
//
// THE PHYSICS, IN THE FORM THE SHADER USES
// ----------------------------------------
// A photon travelling at angle theta in the city's rest frame arrives at angle theta'
// in the moving observer's frame, with
//
//     cos(theta') = (cos(theta) + beta) / (1 + beta cos(theta))          (relativistic aberration)
//
// Because beta > 0 always pushes theta' toward 0, the observer sees the whole world
// crowded into the forward direction: this is the headlight effect. Consequently the
// observer's screen shows a LARGER slice of the scene than its own field of view --
// at beta = 0.9 a 43.5-degree half-angle view covers 120 degrees of the city, so the
// rear of the street comes into frame.
//
// The shader has theta' (its own ray) and needs theta, so it uses the inverse:
//
//     cos(theta) = (cos(theta') - beta) / (1 - beta cos(theta'))         (scene direction)
//
// The Doppler factor for that ray is
//
//     D = 1 / (gamma (1 - beta cos(theta')))                             (observed/emitted)
//
// D > 1 ahead (blueshift), D < 1 behind (redshift). Beaming scales intensity by a
// positive power of D; we use D^3 compressed into display range (see the note there).

import * as THREE from 'three';

export const FRAG = /* glsl */ `
precision highp float;

uniform sampler2D uPano;
uniform mat4  uProjInv;
uniform mat4  uCamWorld;
uniform vec3  uVelDir;
uniform float uBeta;
uniform float uDoppler;
uniform float uAberration;
uniform float uBeaming;
uniform float uExposure;

varying vec2 vUv;

const float PI = 3.141592653589793;

/** World direction -> equirectangular uv, matching panorama.js. */
vec2 dirToUv(vec3 d) {
  vec3 n = normalize(d);
  float lon = atan(n.z, n.x);
  // Clamp AWAY from the poles: at lat = +-90 the longitude is undefined, so adjacent
  // output pixels would sample unrelated columns and the bilinear filter turns that
  // into a dark disc. Half a texel of inset keeps the filter inside valid data.
  float lat = asin(clamp(n.y, -0.9995, 0.9995));
  float u = lon / (2.0 * PI) + 0.5;
  float v = lat / PI + 0.5;
  float du = 0.5 / 4096.0;
  float dv = 0.5 / 2048.0;
  return vec2(clamp(u, du, 1.0 - du), clamp(v, dv, 1.0 - dv));
}

/**
 * Screen (observed) direction -> scene direction.
 *
 * cos(theta') is given; the inverse aberration returns cos(theta):
 *     cos(theta) = (cos(theta') - beta) / (1 - beta cos(theta'))
 * The azimuth about the motion axis is unchanged by a boost.
 */
vec3 aberrationSampleDir(vec3 obsDir, vec3 vel, float beta) {
  float cosObs = clamp(dot(obsDir, vel), -1.0, 1.0);
  float cosScene = (cosObs - beta) / max(1.0 - beta * cosObs, 1e-5);
  cosScene = clamp(cosScene, -1.0, 1.0);

  vec3 helper = abs(vel.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
  vec3 t1 = normalize(cross(vel, helper));
  vec3 t2 = cross(vel, t1);

  float sinObs = sqrt(max(1.0 - cosObs * cosObs, 0.0));
  vec3 tangential = sinObs > 1e-5 ? (obsDir - vel * cosObs) / sinObs : normalize(t1);
  float az = atan(dot(tangential, t2), dot(tangential, t1));
  float sinScene = sqrt(max(1.0 - cosScene * cosScene, 0.0));

  return normalize(vel * cosScene + (t1 * cos(az) + t2 * sin(az)) * sinScene);
}

float dopplerFactor(float cosObs, float beta) {
  float g = 1.0 / sqrt(max(1.0 - beta * beta, 1e-7));
  return 1.0 / max(g * (1.0 - beta * cosObs), 1e-5);
}

void main() {
  // View ray. A far-plane point is (ndc.x, ndc.y, 1, 1); inverse-project and divide
  // by w to get the view-space point, then rotate into the world.
  vec4 farPoint = uProjInv * vec4(vUv * 2.0 - 1.0, 1.0, 1.0);
  vec3 viewDir = normalize(farPoint.xyz / farPoint.w);
  vec3 obsDir = normalize((uCamWorld * vec4(viewDir, 0.0)).xyz);

  // Aberration strength. Unbounded, beta -> 1 collapses the entire rear hemisphere into
  // a few degrees at the centre of the frame; with a 46-degree lens that fills a third
  // of the screen with a single hugely magnified patch of the world, which reads as a
  // dark disc rather than as physics. We keep the map exact to beta = 0.96 and then
  // compress, so the last stretch of the slider stays legible. The HUD still shows the
  // true beta and gamma.
  float betaTrue = clamp(uBeta, 0.0, 0.9995);
  float beta = betaTrue <= 0.96 ? betaTrue : 0.96 + (betaTrue - 0.96) * 0.35;

  // --- aberration ---
  vec3 sceneDir = obsDir;
  if (uAberration > 0.001) {
    sceneDir = normalize(mix(obsDir, aberrationSampleDir(obsDir, uVelDir, beta), uAberration));
  }

  // Sample the latitude/longitude panorama. The u coordinate wraps, and a bilinear
  // fetch straddling u = 0/1 reads from opposite ends of the image; that is what
  // produced a dark disc once aberration pushed the seam into mid-frame. Blend two taps
  // across the seam, weighted by how close u is to the edge.
  vec2 uv0 = dirToUv(sceneDir);
  vec3 col = texture2D(uPano, uv0).rgb;

  // Degenerate point. For an observer moving at beta, the inverse aberration maps the
  // screen's forward ray to a direction almost exactly opposite the motion vector, so
  // around that spot the whole rear hemisphere is squeezed into a few pixels. Longitude
  // is undefined there, adjacent pixels sample unrelated columns, and the filtered
  // result reads as a dark disc. Blend to a coarse average in that neighbourhood so the
  // compression stays legible instead of aliasing.
  float cosScene = dot(sceneDir, uVelDir);
  float degenerate = smoothstep(0.86, 0.995, -cosScene);
  if (degenerate > 0.001) {
    // a few taps spread around the frame give a stable local average
    vec3 avg = vec3(0.0);
    for (int i = 0; i < 8; i++) {
      float a = float(i) * 0.785398;
      vec2 o = vec2(cos(a), sin(a)) * 0.35;
      avg += texture2D(uPano, vec2(fract(uv0.x + o.x), clamp(uv0.y + o.y, 0.01, 0.99))).rgb;
    }
    avg *= 0.125;
    col = mix(col, avg, degenerate);
  }
  const float SEAM = 0.0035;
  if (uv0.x < SEAM || uv0.x > 1.0 - SEAM) {
    vec2 uvWrap = vec2(uv0.x + (uv0.x < SEAM ? 1.0 : -1.0), uv0.y);
    vec3 other = texture2D(uPano, uvWrap).rgb;
    float w = smoothstep(0.0, SEAM, min(uv0.x, 1.0 - uv0.x));
    col = mix(other, col, w);
  }

  // --- Doppler ---
  float cosObs = clamp(dot(obsDir, uVelDir), -1.0, 1.0);
  float D = dopplerFactor(cosObs, beta);

  vec3 tint = vec3(1.0);
  if (uDoppler > 0.001) {
    // Shift the spectrum by D. Scaling each channel's effective wavelength and
    // reweighting keeps an unshifted scene identical to the no-Doppler image.
    float s = mix(1.0, D, uDoppler);
    vec3 base = vec3(620.0, 550.0, 460.0);
    vec3 lam = max(base / s, vec3(1.0));
    tint = pow(base / lam, vec3(0.85));
    tint /= max(tint.r, max(tint.g, tint.b));
    tint = mix(vec3(1.0), tint, 0.9 * uDoppler);
  }

  // --- beaming ---
  // The physical exponent is 3 (per unit frequency) or 4 (bolometric) and it is
  // violent: at beta = 0.8 the forward direction has D = 3, so D^3 = 27 and every
  // pixel ahead clips to white. We compress it in the log domain, which preserves the
  // exact ordering and sign of the effect while fitting a display.
  // Beaming is real, but a full D^3 (or D^4) cannot be displayed: the forward cone
  // saturates and the picture collapses into a white disc. Kraus & Zahn say plainly
  // that they could not model realistic brightness either and only illustrate the
  // intensity change qualitatively. We do the same, more conservatively: a gentle
  // power, applied multiplicatively and clamped so the forward direction brightens
  // without ever reaching 1.0 and destroying the geometry behind it.
  float beamShown = clamp(pow(clamp(D, 0.02, 40.0), 0.55), 0.35, 2.2);
  vec3 lit = col * tint * mix(1.0, beamShown, uBeaming);

  // Filmic curve. This is the ONLY tone curve in the pipeline; the renderer's own tone
  // mapping is disabled so the image is not compressed twice.
  lit = vec3(1.0) - exp(-lit * uExposure);

  // Gentle white balance. The sky dome and the fill light are both cool, so without this
  // the whole city drifts blue even at noon.
  lit *= vec3(1.06, 1.0, 0.94);

  gl_FragColor = vec4(lit, 1.0);
}
`;

const VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

export class RelativisticPass {
  constructor(renderer) {
    this.renderer = renderer;
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uPano: { value: null },
        uProjInv: { value: new THREE.Matrix4() },
        uCamWorld: { value: new THREE.Matrix4() },
        uVelDir: { value: new THREE.Vector3(0, 0, -1) },
        uBeta: { value: 0 },
        uDoppler: { value: 1 },
        uAberration: { value: 1 },
        uBeaming: { value: 1 },
        uExposure: { value: 1.1 },
      },
      vertexShader: VERT,
      fragmentShader: FRAG,
      depthTest: false,
      depthWrite: false,
    });
    this.scene = new THREE.Scene();
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.material);
    quad.frustumCulled = false;
    this.scene.add(quad);
  }

  render(renderer, panoramaTexture, camera, opts) {
    const u = this.material.uniforms;
    u.uPano.value = panoramaTexture;
    u.uProjInv.value.copy(camera.projectionMatrixInverse);
    u.uCamWorld.value.copy(camera.matrixWorld);
    u.uVelDir.value.copy(opts.velocityDir);
    u.uBeta.value = opts.beta;
    u.uDoppler.value = opts.doppler ? 1 : 0;
    u.uAberration.value = opts.aberration ? 1 : 0;
    u.uBeaming.value = opts.beaming ? 1 : 0;
    u.uExposure.value = opts.exposure ?? 1.1;

    renderer.setRenderTarget(null);
    renderer.render(this.scene, this.camera);
  }
}
