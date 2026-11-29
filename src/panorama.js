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

const TILE = 512;          // px per 90-degree face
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

void main() {
  float lon = (vUv.x - 0.5) * 6.283185307179586;
  float lat = (vUv.y - 0.5) * 3.141592653589793;
  vec3 d = normalize(vec3(cos(lat) * sin(lon), sin(lat), -cos(lat) * cos(lon)));

  float ax = abs(d.x), ay = abs(d.y), az = abs(d.z);
  vec2 uv;
  float face;

  // Each face camera looks along dir with up. Its screen axes are:
  //   right = normalize(cross(up, -dir))  -- three.js camera right is +X of its local
  //                                        frame, and the camera looks down local -Z)
  //   upCam is the camera local +Y
  // A direction d projects to that face as p = (dot(d,right), dot(d,upCam)) / dot(d,dir)
  // and then uv = p * 0.5 + 0.5.
  if (ay >= ax && ay >= az) {
    if (d.y > 0.0) {                       // up face: dir=+Y, up=+Z, right=+X
      vec3 right = vec3(1.0, 0.0, 0.0);
      vec3 upc = vec3(0.0, 0.0, 1.0);
      uv = vec2(dot(d, right), dot(d, upc)) / ay;
      face = 4.0;
    } else {                               // down face: dir=-Y, up=-Z
      vec3 right = vec3(1.0, 0.0, 0.0);
      vec3 upc = vec3(0.0, 0.0, -1.0);
      uv = vec2(dot(d, right), dot(d, upc)) / ay;
      face = 5.0;
    }
  } else if (ax >= az) {
    if (d.x > 0.0) {                       // right face: dir=+X, up=+Y, right=+Z
      vec3 right = vec3(0.0, 0.0, 1.0);
      vec3 upc = vec3(0.0, 1.0, 0.0);
      uv = vec2(dot(d, right), dot(d, upc)) / ax;
      face = 1.0;
    } else {                               // left face: dir=-X, up=+Y, right=-Z
      vec3 right = vec3(0.0, 0.0, -1.0);
      vec3 upc = vec3(0.0, 1.0, 0.0);
      uv = vec2(dot(d, right), dot(d, upc)) / ax;
      face = 3.0;
    }
  } else {
    if (d.z < 0.0) {                       // forward face: dir=-Z, up=+Y
      vec3 right = vec3(1.0, 0.0, 0.0);
      vec3 upc = vec3(0.0, 1.0, 0.0);
      uv = vec2(dot(d, right), dot(d, upc)) / az;
      face = 0.0;
    } else {                               // back face: dir=+Z, up=+Y
      vec3 right = vec3(-1.0, 0.0, 0.0);
      vec3 upc = vec3(0.0, 1.0, 0.0);
      uv = vec2(dot(d, right), dot(d, upc)) / az;
      face = 2.0;
    }
  }

  // uv holds a 90-degree projection (component = d_perp / d_axis, in [-1,1]).
  // The face is rendered at 94 degrees, i.e. tan(47) half-extent, so a 90-degree
  // point sits at tan(45)/tan(47) of the half-width. Rescale to land exactly on the
  // rendered pixels instead of its edges, which is what removes the seams.
  uv *= 1.0 / tan(radians(47.0));
  uv = uv * 0.5 + 0.5;
  // A face render only covers 90 degrees; near the boundary the bilinear filter would
  // read past the edge. Clamp inside so a seam can never show, then the 1-degree skirt
  // we render means the clamp is still looking at real scene data.
  vec2 fuv = clamp(uv, vec2(0.0035), vec2(0.9965));

  vec3 col;
  if (face < 0.5)      col = texture2D(tFwd,   fuv).rgb;
  else if (face < 1.5) col = texture2D(tRight, fuv).rgb;
  else if (face < 2.5) col = texture2D(tBack,  fuv).rgb;
  else if (face < 3.5) col = texture2D(tLeft,  fuv).rgb;
  else if (face < 4.5) col = texture2D(tUp,    fuv).rgb;
  else                 col = texture2D(tDown,  fuv).rgb;

  // Inset by half a texel: at the poles longitude is undefined, so the very top and
  // bottom rows alias into garbage when bilinearly filtered.
  gl_FragColor = vec4(col, 1.0);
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
      type: THREE.HalfFloatType,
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
      type: THREE.HalfFloatType,
      depthBuffer: true,
      stencilBuffer: false,
    }));

    // 94 degrees rather than exactly 90: a small skirt means the composite never
    // samples a clamped face edge at the 45-degree boundaries.
    this.faceCam = new THREE.PerspectiveCamera(94, 1, 0.4, 12000);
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

  /** Render the light field from `position`, axis-aligned with the world. */
  render(scene, position) {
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

    return this.target.texture;
  }

  dispose() {
    this.target.dispose();
    this.faceTargets.forEach((t) => t.dispose());
  }
}
