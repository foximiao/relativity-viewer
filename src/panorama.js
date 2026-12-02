// panorama.js — render the scene into an equirectangular light field.
//
// WHY EQUIRECTANGULAR, NOT A CUBE MAP
// -----------------------------------
// three.js's CubeCamera is six hidden render passes with state I do not control, and
// under this custom render loop it produced a black field. An equirectangular
// panorama is one render target, one composite pass, and the projection maths is
// written here rather than hidden in the library, so a failure is findable.
//
// HOW
// ---
// six 90-degree perspective cameras around the horizon, plus two for the poles, each
// rendered into its own small target. A composite pass then walks the lat/long
// output and pulls each pixel from whichever tile contains that direction. 90-degree
// frusta with a square aspect exactly tile the sphere without overlap, so the
// composite is a pure gather.

import * as THREE from 'three';

// Pixels per 90-degree face.
//
// This is the real resolution bottleneck, not the equirect size. The warp magnifies the
// panorama by the ratio between the lens angle and the world cone it consumes: at beta
// 0.7 a 46-degree lens covers 103 degrees, so the frame needs about 13.8 px/deg while a
// 512-px face supplies only 5.7. Everything above the face resolution is interpolation,
// which is why the city smeared into flat surfaces under magnification.
// 2048 gives 22.8 px/deg -- enough headroom for the whole useful beta range.
const TILE = 2048;
const OUT_W = 4096;
const OUT_H = 2048;

// Direction of each face centre, in world space. Order matters only for bookkeeping.
const FACES = [
  { dir: [0, 0, -1], up: [0, 1, 0] },   // forward
  { dir: [1, 0, 0], up: [0, 1, 0] },    // right
  { dir: [0, 0, 1], up: [0, 1, 0] },    // back
  { dir: [-1, 0, 0], up: [0, 1, 0] },   // left
  { dir: [0, 1, 0], up: [0, 0, 1] },    // up
  { dir: [0, -1, 0], up: [0, 0, -1] },  // down
];

// The composite: for each output pixel, find which face holds that direction and
// convert the direction into that face's uv.
const COMPOSITE_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;

uniform sampler2D tFwd, tRight, tBack, tLeft, tUp, tDown;

// Frame bases taken from the ACTUAL three.js camera matrices for each face.
// Using anything else means adjacent faces do not line up at the 45-degree boundaries,
// which shows up as vertical seams down the image.
const vec3 FWD_R = vec3(1.0, 0.0, 0.0);
const vec3 FWD_U = vec3(0.0, 1.0, 0.0);
const vec3 RIGHT_R = vec3(0.0, 0.0, 1.0);
const vec3 RIGHT_U = vec3(0.0, 1.0, 0.0);
const vec3 BACK_R = vec3(-1.0, 0.0, 0.0);
const vec3 BACK_U = vec3(0.0, 1.0, 0.0);
const vec3 LEFT_R = vec3(0.0, 0.0, -1.0);
const vec3 LEFT_U = vec3(0.0, 1.0, 0.0);
const vec3 UP_R = vec3(1.0, 0.0, 0.0);
const vec3 UP_U = vec3(0.0, 0.0, 1.0);
const vec3 DOWN_R = vec3(1.0, 0.0, 0.0);
const vec3 DOWN_U = vec3(0.0, 0.0, -1.0);

void main() {
  float lon = (vUv.x - 0.5) * 6.283185307179586;
  float lat = (vUv.y - 0.5) * 3.141592653589793;
  vec3 d = normalize(vec3(cos(lat) * sin(lon), sin(lat), -cos(lat) * cos(lon)));

  float ax = abs(d.x), ay = abs(d.y), az = abs(d.z);

  // Pick the DOMINANT face; blend only in a narrow band around its boundary.
  //
  // Blending all six faces by angular proximity sounds smooth, but it is a box blur
  // applied to the whole image: even a neighbour with 2% weight changes the value, so
  // every edge is softened. The measured sharpness through this path was 3.5 versus 9.3
  // for the direct render, and raising the face resolution to 2048 only got to 4.1 --
  // the blur, not the resolution, was the ceiling.
  //
  // Now the dominant face supplies the colour and a neighbour is mixed in only within
  // 0.12 of the boundary, which is enough to hide the seam without touching the middle
  // of any face.
  float ax2 = abs(d.x), ay2 = abs(d.y), az2 = abs(d.z);
  float best = max(ax2, max(ay2, az2));
  float second = ax2 + ay2 + az2 - best - min(ax2, min(ay2, az2));
  float edge = smoothstep(0.0, 0.12, best - second);
  float wFwd = 0.0, wBack = 0.0, wRight = 0.0, wLeft = 0.0, wUp = 0.0, wDown = 0.0;
  if (best == az2 && d.z <= 0.0) wFwd = 1.0;
  else if (best == az2) wBack = 1.0;
  else if (best == ax2 && d.x >= 0.0) wRight = 1.0;
  else if (best == ax2) wLeft = 1.0;
  else if (d.y >= 0.0) wUp = 1.0;
  else wDown = 1.0;
  // in the boundary band, feather toward the neighbours by angular proximity
  float feather = 1.0 - edge;
  if (feather > 0.001) {
    wFwd   = mix(wFwd,   pow(max(0.0, -d.z), 4.0), feather);
    wBack  = mix(wBack,  pow(max(0.0,  d.z), 4.0), feather);
    wRight = mix(wRight, pow(max(0.0,  d.x), 4.0), feather);
    wLeft  = mix(wLeft,  pow(max(0.0, -d.x), 4.0), feather);
    wUp    = mix(wUp,    pow(max(0.0,  d.y), 4.0), feather);
    wDown  = mix(wDown,  pow(max(0.0, -d.y), 4.0), feather);
  }
  float wsum = max(wFwd + wBack + wRight + wLeft + wUp + wDown, 1e-6);
  // Maps a 90-degree projection onto the 94-degree face render.
  //
  // The face camera half-angle is 47 deg, so the horizontal scale is 1/tan(47) = 0.9325.
  // The previous constant was tan(45)/tan(46.5) = 0.9657, which left the outer ring of
  // every face unmapped: the composite sampled a slightly shrunken image and the gaps
  // between faces showed up as black rectangles in the warped view.
  const float SCALE = 0.9325151;

  vec3 acc = vec3(0.0);
  vec2 uv;

  uv = clamp(vec2(dot(d, FWD_R), dot(d, FWD_U)) / max(az, 1e-4) * SCALE * 0.5 + 0.5, vec2(0.004), vec2(0.996));
  acc += texture2D(tFwd, uv).rgb * (wFwd / wsum);

  uv = clamp(vec2(dot(d, BACK_R), dot(d, BACK_U)) / max(az, 1e-4) * SCALE * 0.5 + 0.5, vec2(0.004), vec2(0.996));
  acc += texture2D(tBack, uv).rgb * (wBack / wsum);

  uv = clamp(vec2(dot(d, RIGHT_R), dot(d, RIGHT_U)) / max(ax, 1e-4) * SCALE * 0.5 + 0.5, vec2(0.004), vec2(0.996));
  acc += texture2D(tRight, uv).rgb * (wRight / wsum);

  uv = clamp(vec2(dot(d, LEFT_R), dot(d, LEFT_U)) / max(ax, 1e-4) * SCALE * 0.5 + 0.5, vec2(0.004), vec2(0.996));
  acc += texture2D(tLeft, uv).rgb * (wLeft / wsum);

  uv = clamp(vec2(dot(d, UP_R), dot(d, UP_U)) / max(ay, 1e-4) * SCALE * 0.5 + 0.5, vec2(0.004), vec2(0.996));
  acc += texture2D(tUp, uv).rgb * (wUp / wsum);

  uv = clamp(vec2(dot(d, DOWN_R), dot(d, DOWN_U)) / max(ay, 1e-4) * SCALE * 0.5 + 0.5, vec2(0.004), vec2(0.996));
  acc += texture2D(tDown, uv).rgb * (wDown / wsum);

  gl_FragColor = vec4(acc, 1.0);
}

`;

export class Panorama {
  constructor(renderer, outW = OUT_W, outH = OUT_H, tile = TILE) {
    this.renderer = renderer;
    this.outW = outW;
    this.outH = outH;
    this.tile = tile;

    this.target = new THREE.WebGLRenderTarget(outW, outH, {
      minFilter: THREE.LinearMipmapLinearFilter,
      magFilter: THREE.LinearFilter,
      // UnsignedByte explicitly: HalfFloat targets silently render nothing on GPUs and
      // software rasterisers that lack the format.
      type: THREE.UnsignedByteType,
      depthBuffer: false,
      stencilBuffer: false,
    });
    this.target.texture.generateMipmaps = true;
    this.target.texture.wrapS = THREE.RepeatWrapping;
    this.target.texture.wrapT = THREE.ClampToEdgeWrapping;
    this.target.texture.minFilter = THREE.LinearMipmapLinearFilter;

    this.faceTargets = FACES.map(() => new THREE.WebGLRenderTarget(tile, tile, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      // UnsignedByte explicitly: HalfFloat targets silently render nothing on GPUs and
      // software rasterisers that lack the format.
      type: THREE.UnsignedByteType,
      depthBuffer: true,
      stencilBuffer: false,
    }));

    // Screen-resolution render of the camera frustum.
    //
    // Sharpness measured 9.3 for a direct render against 4.1 for the panorama at
    // 6144x3072, and raising the panorama further did not help. Most of the warped
    // frame is still inside the original frustum, so take those pixels from a direct
    // render and reserve the light field for the outer ring.
    this.directTarget = new THREE.WebGLRenderTarget(1024, 1024, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      type: THREE.UnsignedByteType,
      depthBuffer: true,
      stencilBuffer: false,
    });
    this._directVP = new THREE.Matrix4();
    // 94 degrees rather than exactly 90: a small skirt means the composite never
    // samples a clamped face edge at the 45-degree boundaries.
    this.faceCam = new THREE.PerspectiveCamera(94, 1, 0.4, 12000);

    // High-resolution forward cone.
    //
    // At beta 0.7 the lens consumes about 110 degrees of world spread over the full
    // frame; the equirect map only has ~700 px of real data across that span, so
    // everything smears. This target renders just the consumed cone at full size.
    this.fwdSize = 2048;
    this.fwdTarget = new THREE.WebGLRenderTarget(this.fwdSize, this.fwdSize, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      // UnsignedByte explicitly: HalfFloat targets silently render nothing on GPUs and
      // software rasterisers that lack the format.
      type: THREE.UnsignedByteType,
      depthBuffer: true,
      stencilBuffer: false,
    });
    this.fwdCam = new THREE.PerspectiveCamera(70, 1, 0.4, 12000);
    this._fwdVP = new THREE.Matrix4();
    this._fwdDir = new THREE.Vector3(0, 0, -1);
    this._pos = new THREE.Vector3();
    this._basis = new THREE.Matrix3();

    // composite rig
    this.compScene = new THREE.Scene();
    this.compCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.compMat = new THREE.ShaderMaterial({
      uniforms: {
        tFwd: { value: null }, tRight: { value: null }, tBack: { value: null },
        tLeft: { value: null }, tUp: { value: null }, tDown: { value: null },
        uCamBasis: { value: new THREE.Matrix3() },
      },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: COMPOSITE_FRAG,
      depthTest: false,
      depthWrite: false,
    });
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.compMat);
    quad.frustumCulled = false;
    this.compScene.add(quad);
  }

  setSize(w, h) {
    if (this.outW === w && this.outH === h) return;
    this.outW = w;
    this.outH = h;
    this.target.setSize(w, h);
  }

  /** Change the per-face resolution (cheap quality knob). */
  setFaceSize(px) {
    if (this.tile === px) return;
    this.tile = px;
    for (const t of this.faceTargets) t.setSize(px, px);
  }

  /**
   * Render the light field from `position`, or reuse the previous bake.
   *
   * The bake costs six full-screen scene renders plus the composite — millions of pixels
   * at full scene complexity. It only needs to happen again when the viewpoint or the
   * scene actually changes; otherwise it is pure waste, and on a slow GPU it is the
   * difference between an interactive page and 0.09 fps.
   */
  render(scene, position, forward, coneDeg, force, mainCamera) {
    if (mainCamera) {
      if (!this.directCam) {
        this.directCam = new THREE.PerspectiveCamera(mainCamera.fov, mainCamera.aspect, mainCamera.near, mainCamera.far);
      }
      this.directCam.fov = mainCamera.fov;
      this.directCam.aspect = mainCamera.aspect;
      this.directCam.updateProjectionMatrix();
      this.directCam.position.copy(mainCamera.position);
      this.directCam.quaternion.copy(mainCamera.quaternion);
      this.directCam.updateMatrixWorld(true);
    }
    // Rate-limit the bake.
    //
    // Profiles on a software rasteriser show one 512px face taking over six seconds on a
    // 1.8 M-vertex scene, so six faces per frame is hopeless. Even on a fast GPU the bake
    // is the most expensive thing in the frame and re-doing it for every centimetre of
    // walking is wasted work: aberration is dominated by beta, not by position. Bake at
    // most every MIN_BAKE_MS and reuse the previous texture in between.
    // Distance-based staleness, not time-based.
    //
    // A time limit let the camera travel several metres between bakes, so the relativistic
    // pass was sampling a light field captured from where the player used to be. That
    // parallax error is what produced the black patches and the torn look. Re-bake as soon
    // as the viewpoint has actually shifted enough to matter.
    const moved =
      !this._lastPos ||
      Math.abs(position.x - this._lastPos.x) > 0.35 ||
      Math.abs(position.y - this._lastPos.y) > 0.35 ||
      Math.abs(position.z - this._lastPos.z) > 0.35;

    if (!moved && !force && this._baked) {
      return { wide: this.target.texture, direct: this.directTarget.texture, directVP: this._directVP };
    }

    this._lastPos = this._lastPos || new THREE.Vector3();
    this._lastPos.copy(position);
    this._pos.copy(position);

    // --- six faces ---
    const prevTarget = this.renderer.getRenderTarget();
    for (let i = 0; i < FACES.length; i++) {
      const f = FACES[i];
      const cam = this.faceCam;
      cam.position.copy(this._pos);
      cam.up.set(f.up[0], f.up[1], f.up[2]);
      cam.lookAt(
        this._pos.x + f.dir[0],
        this._pos.y + f.dir[1],
        this._pos.z + f.dir[2]
      );
      cam.updateMatrixWorld(true);

      this.renderer.setRenderTarget(this.faceTargets[i]);
      this.renderer.clear();
      this.renderer.render(scene, cam);
    }
    // --- high-resolution forward cone ---
    // Only the cone the lens actually consumes gets the extra samples.
    if (false && forward && coneDeg) {
      // The cone must comfortably exceed the lens so its border never enters the frame.
      const fov = Math.min(150, Math.max(30, coneDeg * 1.45));
      this.fwdCam.fov = fov;
      this.fwdCam.aspect = 1;
      this.fwdCam.updateProjectionMatrix();
      this.fwdCam.position.copy(this._pos);
      this.fwdCam.up.set(0, 1, 0);
      this._fwdDir.set(forward[0] || 0, 0, forward[1] || 0);
      if (this._fwdDir.lengthSq() < 1e-6) this._fwdDir.set(0, 0, -1);
      this._fwdDir.normalize();
      this.fwdCam.lookAt(
        this._pos.x + this._fwdDir.x,
        this._pos.y + this._fwdDir.y,
        this._pos.z + this._fwdDir.z
      );
      this.fwdCam.updateMatrixWorld(true);
      this._fwdVP.multiplyMatrices(this.fwdCam.projectionMatrix, this.fwdCam.matrixWorldInverse);

      this.renderer.setRenderTarget(this.fwdTarget);
      this.renderer.clear();
      this.renderer.render(scene, this.fwdCam);
      // direct frustum render: the sharp source for the inner frame
    if (this.directCam) {
      this.renderer.setRenderTarget(this.directTarget);
      this.renderer.clear();
      this.renderer.render(scene, this.directCam);
      this.renderer.setRenderTarget(prevTarget);
      this._directVP.multiplyMatrices(this.directCam.projectionMatrix, this.directCam.matrixWorldInverse);
    }
    this.renderer.setRenderTarget(prevTarget);
    }
    this.renderer.setRenderTarget(prevTarget);

    // --- composite into lat-long ---
    const u = this.compMat.uniforms;
    // The panorama is axis-aligned with the world (each face camera is oriented in
    // world space), so the composite basis is the identity.
    u.uCamBasis.value.set(1, 0, 0, 0, 1, 0, 0, 0, 1);
    u.tFwd.value = this.faceTargets[0].texture;
    u.tRight.value = this.faceTargets[1].texture;
    u.tBack.value = this.faceTargets[2].texture;
    u.tLeft.value = this.faceTargets[3].texture;
    u.tUp.value = this.faceTargets[4].texture;
    u.tDown.value = this.faceTargets[5].texture;

    this.renderer.setRenderTarget(this.target);
    this.renderer.render(this.compScene, this.compCam);
    this.renderer.setRenderTarget(prevTarget);

    this._baked = true;
    return this._bundle();
  }

  /** The texture set the pass expects. Both return paths must produce this shape. */
  _bundle() {
    return {
      wide: this.target.texture,
      direct: this.directTarget ? this.directTarget.texture : null,
      directVP: this._directVP,
    };
  }

  dispose() {
    this.target.dispose();
    this.faceTargets.forEach((t) => t.dispose());
  }
}
