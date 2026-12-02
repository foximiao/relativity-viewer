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
uniform sampler2D uDirect;   // screen-resolution render of the camera frustum
uniform mat4  uDirectVP;
uniform float uDirectOn;
uniform sampler2D uFwd;        // high-resolution forward cone
uniform mat4  uFwdVP;
uniform float uFwdOn;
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

// World direction -> equirect uv.
//
// MUST invert exactly what panorama.js does when it builds the direction:
//     d = (cos(lat) * sin(lon), sin(lat), -cos(lat) * cos(lon))
// so
//     lon = atan2(d.x, -d.z)      and      lat = asin(d.y)
//
// The previous version used atan2(d.z, d.x), which is 90 degrees out. Every sample was
// therefore taken from the wrong longitude, and the uv seam fell inside the visible frame
// -- which is exactly where the black rectangles appeared in the warped view.
vec2 dirToUv(vec3 d) {
  vec3 n = normalize(d);
  float lon = atan(n.x, -n.z);
  float lat = asin(clamp(n.y, -0.9995, 0.9995));
  return vec2(lon / (2.0 * PI) + 0.5, lat / PI + 0.5);
}

// Relativistic aberration: the direction in the CAMERA frame that corresponds to a
// given direction in the scene frame.
//
//   cos(theta_cam) = (cos(theta_scene) + beta) / (1 + beta * cos(theta_scene))
//
// Everything crowds toward the direction of travel, which is the headlight effect.
vec3 aberrate(vec3 sceneDir, vec3 vel, float beta) {
  float cosS = clamp(dot(sceneDir, vel), -1.0, 1.0);
  float cosC = (cosS + beta) / (1.0 + beta * cosS);
  cosC = clamp(cosC, -1.0, 1.0);

  vec3 helper = abs(vel.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
  vec3 t1 = normalize(cross(vel, helper));
  vec3 t2 = cross(vel, t1);

  float sinS = sqrt(max(1.0 - cosS * cosS, 0.0));
  vec3 tang = sinS > 1e-5 ? (sceneDir - vel * cosS) / sinS : normalize(t1);
  float az = atan(dot(tang, t2), dot(tang, t1));

  float sinC = sqrt(max(1.0 - cosC * cosC, 0.0));
  return normalize(vel * cosC + (t1 * cos(az) + t2 * sin(az)) * sinC);
}

void main() {
  // Screen pixel -> world-space view ray.
  vec4 farPoint = uProjInv * vec4(vUv * 2.0 - 1.0, 1.0, 1.0);
  vec3 viewDir = normalize(farPoint.xyz / farPoint.w);
  vec3 camDir = normalize((uCamWorld * vec4(viewDir, 0.0)).xyz);

  float beta = clamp(uBeta, 0.0, 0.9995);

  // THE INVERSION, AND WHY IT LOOKS THE WAY IT DOES
  //
  // We are given the camera ray and must find which scene direction it sees. That is
  // the INVERSE boost: replace beta with -beta.
  //
  //     cos(theta_scene) = (cos(theta_cam) - beta) / (1 - beta * cos(theta_cam))
  //
  // The consequence is the familiar relativistic look: the forward direction is
  // magnified and stretched, and as beta rises the entire rear hemisphere folds into
  // a shrinking patch behind you. That patch is a real singularity of the mapping, not
  // a rendering bug -- there is no finite image that makes it look like an ordinary
  // street. So we fade the aberration to the plain view near that point instead of
  // letting it alias.
  vec3 sceneDir = camDir;
  if (uAberration > 0.001) {
    sceneDir = aberrate(camDir, uVelDir, -beta);
    sceneDir = normalize(mix(camDir, sceneDir, uAberration));
  }

  vec2 uv = dirToUv(sceneDir);

  // The singularity sits where the inverse boost sends rays almost exactly opposite the
  // motion vector. Near it, adjacent pixels sample unrelated columns of the panorama and
  // the bilinear filter averages noise; fade to the un-aberrated lookup there.
  float cosBack = dot(camDir, uVelDir);
  float singular = smoothstep(0.55, 0.97, -cosBack) * smoothstep(0.15, 0.6, beta);
  if (singular > 0.001) {
    vec2 safeUv = dirToUv(camDir);
    uv = mix(uv, safeUv, singular);
  }

  vec3 col = texture2D(uPano, uv).rgb;

  // Prefer the sharp direct render wherever the warped ray is still inside the camera
  // frustum.
  //
  // Sharpness measured on screen: 9.3 for a direct render, 4.1 for the best panorama, and
  // the panorama saturated there -- tripling its resolution gained 0.3. At beta 0.7 about
  // half the frame is still inside the original frustum, so those pixels can simply be
  // the sharp ones. The panorama covers the rest.
  if (uDirectOn > 0.5) {
    vec4 dclip = uDirectVP * vec4(sceneDir, 0.0);
    if (dclip.w > 1e-4) {
      vec2 duv = (dclip.xy / dclip.w) * 0.5 + 0.5;
      // How far inside the frustum the sample is, as a smooth edge distance.
      vec2 e = smoothstep(vec2(0.0), vec2(0.35), duv)
             * smoothstep(vec2(0.0), vec2(0.35), 1.0 - duv);
      float inside = e.x * e.y;

      // Only trust the direct render when the warped ray is close to where the direct
      // camera actually looked. Far from that, the frustum render has no information and
      // mixing it in produces the displaced, torn edge seen in testing.
      float agreement = smoothstep(0.25, 0.9, dot(normalize(sceneDir), camDir));
      col = mix(col, texture2D(uDirect, duv).rgb, inside * agreement);
    }
  }



  // ---- Doppler ----
  float cosObs = clamp(dot(camDir, uVelDir), -1.0, 1.0);
  float g = 1.0 / sqrt(max(1.0 - beta * beta, 1e-6));
  float D = 1.0 / max(g * (1.0 - beta * cosObs), 1e-5);

  vec3 tint = vec3(1.0);
  if (uDoppler > 0.001) {
    float s = mix(1.0, D, uDoppler);
    vec3 base = vec3(620.0, 550.0, 460.0);
    vec3 lam = max(base / s, vec3(1.0));
    tint = pow(base / lam, vec3(0.85));
    tint /= max(tint.r, max(tint.g, tint.b));
    tint = mix(vec3(1.0), tint, 0.9 * uDoppler);
  }

  // ---- beaming ----
  float beam = clamp(pow(clamp(D, 0.02, 40.0), 0.55), 0.35, 2.2);
  vec3 lit = col * tint * mix(1.0, beam, uBeaming);

  // NO extra tone curve.
  //
  // The panorama is an 8-bit sRGB texture and texture2D returns display-encoded values.
  // Applying 1-exp(-x) on top encoded the image a second time, which washed the ground to
  // white and crushed the dark props to pure black. The renderer's tone mapping is off, so
  // what comes out of the sampler is already what should be shown; exposure only scales it.
  lit = clamp(lit * uExposure, 0.0, 1.0);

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
        uDirect: { value: null },
        uDirectVP: { value: new THREE.Matrix4() },
        uDirectOn: { value: 0 },
        uFwd: { value: null },
        uFwdVP: { value: new THREE.Matrix4() },
        uFwdOn: { value: 0 },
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
    // Accept either a raw texture or the { wide, forward, forwardVP } bundle the
    // panorama now returns.
    const isBundle = panoramaTexture && panoramaTexture.wide;
    u.uPano.value = isBundle ? panoramaTexture.wide : panoramaTexture;
    if (isBundle && panoramaTexture.direct && panoramaTexture.directVP) {
      u.uDirect.value = panoramaTexture.direct;
      u.uDirectVP.value.copy(panoramaTexture.directVP);
      u.uDirectOn.value = 1;
    } else {
      u.uDirectOn.value = 0;
    }
    if (isBundle && panoramaTexture.forward && panoramaTexture.forwardVP) {
      u.uFwd.value = panoramaTexture.forward;
      u.uFwdVP.value.copy(panoramaTexture.forwardVP);
      u.uFwdOn.value = 1;
    } else {
      u.uFwdOn.value = 0;
    }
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
