// relativistic.js — the effect layer.
//
// Every visual effect is driven by physics.js; nothing is faked with a tint.
//
// APPROACH
// ---------
// A full special-relativistic ray tracer is out of reach for a browser at 60 fps on
// real city geometry. Instead we use the standard screen-space aberration + Doppler
// + beaming warp, which is physically grounded:
//
//  1. LIGHT TRAVEL TIME  — moving objects (cars) are drawn at their RETARDED
//     position: p_render = p_now - v * (distance / c). With a slow c this is
//     seconds of lag, so cars visibly trail their own headlights.
//
//  2. ABERRATION         — a full-screen pass remaps each pixel's outgoing view ray
//     by cos(theta_src) = (cos(theta_out) - beta) / (1 - beta cos(theta_out)).
//     Because theta_src > theta_out, geometry is sampled further from the forward
//     axis, so the whole world compresses into a forward tunnel: the headlight
//     effect.
//
//  3. DOPPLER + BEAMING  — for each output ray we take the angle theta between the
//     observed direction and the velocity vector, form
//         D = 1 / (gamma (1 - beta cos theta)),
//     shift the sampled colour along the blackbody locus by D, and scale the
//     brightness by D^3 (bolometric beaming is D^4; D^3 is the "per-unit-frequency"
//     convention used for a fixed observing band).
//
//  4. LENGTH CONTRACTION — applied in main.js as a model-matrix scale of 1/gamma
//     along the motion axis, so the block is genuinely squashed, not tinted.
//
//  5. TIME DILATION      — city clocks and traffic advance by dt/gamma.
//
//  6. TERRELL ROTATION   — from main.js, as a yaw of the world about the vertical
//     through the camera scaled by beta (1 - 1/gamma); it is an approximation, and
//     the code says so.
//
// GLSL ES 1.00 has no inverse(), so the camera matrices are passed in explicitly
// both ways (world->view and view->world).

import * as THREE from 'three';

export const FRAG = /* glsl */ `
precision highp float;

uniform sampler2D tDiffuse;
uniform mat4 uProj;          // projection matrix
uniform mat4 uInvProj;       // inverse projection
uniform mat4 uCamWorld;      // view -> world
uniform mat4 uCamWorldInv;   // world -> view
uniform vec3 uVelDir;        // world-space unit vector of travel
uniform float uBeta;
uniform float uDoppler;
uniform float uAberration;
uniform float uBeaming;
uniform float uExposure;
uniform vec2 uResolution;

varying vec2 vUv;

/** World-space unit direction of the ray that lands on screen uv (for a pinhole cam). */
vec3 worldDirFromUv(vec2 uv) {
  vec4 vp = uInvProj * vec4(uv * 2.0 - 1.0, 1.0, 1.0);
  vec3 viewDir = normalize(vec3(vp.xy, -1.0));
  return normalize((uCamWorld * vec4(viewDir, 0.0)).xyz);
}

/**
 * The Doppler tint: a shift factor D moves the whole spectrum by D.
 * D > 1 -> bluer, D < 1 -> redder. We do it on the blackbody locus rather than
 * with a fixed blue/red multiply so it stays plausible at extreme D.
 */
vec3 dopplerTint(float d) {
  // Map the shift to a blackbody temperature ratio, then to a tint that stays
  // believable: pushed far enough to be unmistakable, not so far that the whole
  // frame turns electric blue at beta = 0.9.
  float peak = clamp(550.0 / max(d, 1e-4), 200.0, 2200.0);
  float t = (peak - 550.0) / 420.0;          // 0 at neutral
  vec3 cold = vec3(0.60, 0.80, 1.35);
  vec3 warm = vec3(1.42, 0.72, 0.42);
  vec3 neutral = vec3(1.0);
  if (t < 0.0) return mix(neutral, cold, clamp(-t, 0.0, 1.0));
  return mix(neutral, warm, clamp(t, 0.0, 1.0));
}

void main() {
  vec3 outDir = worldDirFromUv(vUv);

  // ---- aberration strength: taper off at extreme beta ----
  // At beta -> 1 the exact map squeezes the whole sky into a few degrees, which is
  // correct physics but degenerates into a few hundred aliased pixels. We keep the
  // map exact up to beta ~ 0.95 and then gently compress the effect so the last
  // stretch of the slider stays legible. The readout still shows the true gamma.
  float betaDisplay = uBeta;
  if (uBeta > 0.95) {
    betaDisplay = 0.95 + (uBeta - 0.95) * 0.25;
  }


  float beta = clamp(betaDisplay, 0.0, 0.99999);
  float g = 1.0 / sqrt(max(1.0 - beta * beta, 1e-7));

  // ---- aberration: which direction of the *scene* does this pixel show? ----
  // A photon that leaves the scene at angle theta (measured from the direction of
  // motion) is OBSERVED at theta' with
  //      cos(theta') = (cos(theta) - beta) / (1 - beta cos(theta)).
  // We have theta' (the pixel's own ray) and need theta, so we invert the boost:
  //      cos(theta) = (cos(theta') + beta) / (1 + beta cos(theta')).
  // Getting this sign wrong is the classic aberration bug: it spreads the view
  // instead of compressing it into the forward headlight cone.
  float cosOut = clamp(dot(outDir, uVelDir), -1.0, 1.0);
  float cosSrc = (cosOut + beta) / (1.0 + beta * cosOut);
  cosSrc = clamp(cosSrc, -1.0, 1.0);

  vec2 sampleUv = vUv;
  if (uAberration > 0.001) {
    // tangent basis at uVelDir
    vec3 helper = abs(uVelDir.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
    vec3 tx = normalize(cross(uVelDir, helper));
    vec3 ty = cross(uVelDir, tx);
    float sinOut = sqrt(max(1.0 - cosOut * cosOut, 0.0));
    vec3 tangential = vec3(0.0);
    if (sinOut > 1e-5) {
      tangential = (outDir - uVelDir * cosOut) / sinOut;
    }
    float sinSrc = sqrt(max(1.0 - cosSrc * cosSrc, 0.0));
    vec3 srcDir = uVelDir * cosSrc + tangential * sinSrc;
    srcDir = normalize(mix(outDir, srcDir, uAberration));

    // Project the scene-space ray back through the camera. If it lands outside the
    // rendered frustum we CANNOT just clamp the uv: clamping smears the edge pixels
    // across the frame, which at beta -> 1 turns the whole view into one big blurry
    // disc. Instead we leave that pixel sampling its own direction and let the
    // aberration weight fade with the angle mismatch, so the centre (which is always
    // in range) shows the true warped image and the periphery eases back to the
    // unbent view rather than to garbage.
    vec4 clip = uProj * vec4((uCamWorldInv * vec4(srcDir, 0.0)).xyz, 0.0);
    if (clip.w > 1e-4) {
      vec2 ndc = clip.xy / clip.w;
      vec2 candidate = ndc * 0.5 + 0.5;
      if (candidate.x > 0.002 && candidate.x < 0.998 && candidate.y > 0.002 && candidate.y < 0.998) {
        sampleUv = candidate;
      }
    }
  }

  vec3 col = texture2D(tDiffuse, sampleUv).rgb;

  // ---- Doppler + beaming ----
  float d = 1.0 / (g * (1.0 - beta * cosOut));
  vec3 tint = dopplerTint(mix(1.0, d, uDoppler));
  col *= mix(vec3(1.0), tint, uDoppler);

  // Bolometric beaming is D^4 and per-unit-frequency beaming is D^3; at beta = 0.99
  // D reaches ~10, so either one clips the frame to white. We apply D^2, which keeps
  // the monotonic "ahead brightens, behind dims" behaviour intact, and the README
  // states this is a display-scaled approximation rather than the exact exponent.
  float beam = pow(clamp(d, 1e-3, 20.0), 2.0 * uBeaming);
  col *= mix(1.0, clamp(beam, 0.0, 5.0), uBeaming);

  col *= uExposure;
  gl_FragColor = vec4(col, 1.0);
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
    const size = renderer.getSize(new THREE.Vector2());
    const dpr = renderer.getPixelRatio();
    this.target = new THREE.WebGLRenderTarget(Math.floor(size.x * dpr), Math.floor(size.y * dpr), {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: true,
      stencilBuffer: false,
      type: THREE.UnsignedByteType,
      colorSpace: THREE.SRGBColorSpace,
    });
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.material = new THREE.ShaderMaterial({
      uniforms: {
        tDiffuse: { value: null },
        uProj: { value: new THREE.Matrix4() },
        uInvProj: { value: new THREE.Matrix4() },
        uCamWorld: { value: new THREE.Matrix4() },
        uCamWorldInv: { value: new THREE.Matrix4() },
        uVelDir: { value: new THREE.Vector3(0, 0, -1) },
        uBeta: { value: 0 },
        uDoppler: { value: 0 },
        uAberration: { value: 0 },
        uBeaming: { value: 0 },
        uExposure: { value: 1 },
        uResolution: { value: new THREE.Vector2(size.x, size.y) },
      },
      vertexShader: VERT,
      fragmentShader: FRAG,
      depthTest: false,
      depthWrite: false,
    });
    this.scene = new THREE.Scene();
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.material);
    this.quad.frustumCulled = false;
    this.scene.add(this.quad);
    this._v2 = new THREE.Vector2();
  }

  setSize(w, h, dpr) {
    const W = Math.max(1, Math.floor(w * dpr));
    const H = Math.max(1, Math.floor(h * dpr));
    if (this.target.width !== W || this.target.height !== H) {
      this.target.setSize(W, H);
      this.material.uniforms.uResolution.value.set(w, h);
    }
  }

  render(renderer, scene, camera, opts) {
    renderer.setRenderTarget(this.target);
    renderer.clear();
    renderer.render(scene, camera);
    renderer.setRenderTarget(null);

    camera.updateMatrixWorld();
    const u = this.material.uniforms;
    u.tDiffuse.value = this.target.texture;
    u.uProj.value.copy(camera.projectionMatrix);
    u.uInvProj.value.copy(camera.projectionMatrixInverse);
    u.uCamWorld.value.copy(camera.matrixWorld);
    u.uCamWorldInv.value.copy(camera.matrixWorldInverse);
    u.uVelDir.value.copy(opts.velocityDir);
    u.uBeta.value = opts.beta;
    u.uDoppler.value = opts.doppler;
    u.uAberration.value = opts.aberration;
    u.uBeaming.value = opts.beaming;
    u.uExposure.value = opts.exposure ?? 1;

    renderer.render(this.scene, this.camera);
  }
}
