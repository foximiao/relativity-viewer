// controls.js — first-person walking controls for free exploration.
//
// The previous build drove the camera along a fixed rail, which made the site a
// demo you could only watch. This module makes the city walkable: WASD to move,
// mouse-drag or pointer lock to look, shift to run, and a collision solver that
// keeps you out of the buildings.

import * as THREE from 'three';

const MOVE_ACCEL = 48;
const MOVE_MAX = 9;        // fallback when state.walkSpeed is missing
const RUN_FACTOR = 2.6;    // Shift multiplier
const ACCEL_FACTOR = 5.5;  // acceleration as a multiple of the target speed
const DAMPING = 9;
const LOOK_SENS = 0.0022;
const PITCH_LIMIT = Math.PI / 2 - 0.08;
const PLAYER_RADIUS = 1.1;

export class Walker {
  constructor(camera, city, canvas) {
    this.camera = camera;
    this.city = city;
    this.canvas = canvas;

    this.yaw = 0;
    this.pitch = 0;
    this.velocity = new THREE.Vector3();
    this.position = new THREE.Vector3(0, 0, 0);
    this.eyeHeight = 1.75;
    this.enabled = true;

    this.keys = new Set();
    this.dragging = false;
    this.lastX = 0;
    this.lastY = 0;
    this.locked = false;

    this._bind();
    this.spawn();
  }

  /**
   * Pick a free spawn point.
   *
   * Taking the middle of the road centreline put the player INSIDE a building: the
   * traced road leaves the carved corridor in places, so its midpoint can be anywhere.
   * We now walk the avenue and take the first point whose whole footprint is clear.
   */
  spawn() {
    const path = this.city.avenue;
    if (!path || path.length < 2) {
      this.position.set(0, 0, 0);
      this.yaw = 0;
      return;
    }

    const a = path[0];
    const b = path[path.length - 1];
    const defaultYaw = Math.atan2(-(b[0] - a[0]), -(b[1] - a[1]));

    // Pick the point with the LONGEST open view down the corridor, not merely a point
    // that is not inside a wall. The old test only checked the footprint, so the camera
    // could spawn in a clear pocket three metres from a facade -- which is exactly how a
    // wall ends up filling the screen.
    const forwardClear = (x, z, yaw) => {
      const dx = -Math.sin(yaw), dz = -Math.cos(yaw);
      for (var d = 3; d <= 220; d += 3) {
        if (this.blocked(x + dx * d, z + dz * d)) return d;
      }
      return 220;
    };

    // Scan every candidate point in every direction and keep the best (point, heading).
    //
    // Following the avenue tangent was not enough: the centreline runs into a block
    // corner at both ends, so the tangent often points straight at a facade. Asking
    // "from where, looking which way, can I see furthest?" is the question a street view
    // actually needs.
    let best = null;
    let bestScore = -1;
    for (var i = 0; i < path.length; i++) {
      var p = path[i];
      if (this.blocked(p[0], p[1])) continue;
      for (var a2 = 0; a2 < 32; a2++) {
        var yaw2 = (a2 / 32) * Math.PI * 2;
        var reach = forwardClear(p[0], p[1], yaw2);
        if (reach > bestScore) { bestScore = reach; best = { p: p, yaw: yaw2 }; }
        if (bestScore >= 200) break;
      }
      if (bestScore >= 200) break;
    }

    if (!best) {
      // last resort: scan a coarse grid near the centre
      for (let r = 0; r <= 400 && !best; r += 8) {
        for (let ang = 0; ang < Math.PI * 2; ang += Math.PI / 8) {
          const x = Math.cos(ang) * r;
          const z = Math.sin(ang) * r;
          if (!this.blocked(x, z)) { best = [x, z]; break; }
        }
      }
    }

    if (best && best.p) {
      this.position.set(best.p[0], 0, best.p[1]);
      this.yaw = best.yaw;
    } else {
      var mid = Math.floor(path.length / 2);
      this.position.set(path[mid][0], 0, path[mid][1]);
      this.yaw = defaultYaw;
    }
    // Look slightly down: at eye height a level gaze puts the horizon dead centre and
    // wastes the upper half of the frame on sky.
    this.pitch = -0.06;
  }

  _bind() {
    const c = this.canvas;
    const self = this;

    addEventListener('keydown', function (e) {
      if (!self.enabled) return;
      if (e.code === 'Escape') { self.exitLock(); return; }
      self.keys.add(e.code);
      if (['ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Space'].indexOf(e.code) >= 0) {
        e.preventDefault();
      }
    });
    addEventListener('keyup', function (e) { self.keys.delete(e.code); });
    addEventListener('blur', function () { self.keys.clear(); });

    c.addEventListener('click', function () {
      if (!self.enabled) return;
      if (!self.locked && c.requestPointerLock) c.requestPointerLock();
    });

    document.addEventListener('pointerlockchange', function () {
      self.locked = document.pointerLockElement === c;
      c.classList.toggle('locked', self.locked);
    });

    addEventListener('mousemove', function (e) {
      if (!self.enabled) return;
      if (self.locked) {
        self.look(e.movementX, e.movementY);
      } else if (self.dragging) {
        self.look(e.clientX - self.lastX, e.clientY - self.lastY);
        self.lastX = e.clientX;
        self.lastY = e.clientY;
      }
    });

    c.addEventListener('mousedown', function (e) {
      if (!self.enabled) return;
      if (e.button === 0) {
        self.dragging = true;
        self.lastX = e.clientX;
        self.lastY = e.clientY;
      }
    });
    addEventListener('mouseup', function () { self.dragging = false; });

    var touchId = null, tx = 0, ty = 0;
    c.addEventListener('touchstart', function (e) {
      if (!self.enabled) return;
      var t = e.changedTouches[0];
      touchId = t.identifier; tx = t.clientX; ty = t.clientY;
    }, { passive: true });
    c.addEventListener('touchmove', function (e) {
      if (!self.enabled || touchId === null) return;
      for (var i = 0; i < e.changedTouches.length; i++) {
        var t = e.changedTouches[i];
        if (t.identifier !== touchId) continue;
        self.look((t.clientX - tx) * 1.4, (t.clientY - ty) * 1.4);
        tx = t.clientX; ty = t.clientY;
      }
    }, { passive: true });
    c.addEventListener('touchend', function () { touchId = null; }, { passive: true });
  }

  look(dx, dy) {
    this.yaw -= dx * LOOK_SENS;
    this.pitch -= dy * LOOK_SENS;
    this.pitch = Math.max(-PITCH_LIMIT, Math.min(PITCH_LIMIT, this.pitch));
  }

  exitLock() {
    if (document.pointerLockElement) document.exitPointerLock();
    this.locked = false;
    this.keys.clear();
  }

  blocked(x, z) {
    const occ = this.city.occupancy;
    if (!occ) return false;

    // Hard boundary at the edge of the modelled block. Without it you can walk straight
    // out of the city and stare into empty space, which is what made the world look like
    // it fell apart at high speed.
    const LIMIT = (occ.N / 2 - 3) * occ.CELL;
    if (Math.abs(x) > LIMIT || Math.abs(z) > LIMIT) return true;

    const grid = occ.grid, N = occ.N, CELL = occ.CELL;
    const r = PLAYER_RADIUS;
    for (var a = 0; a < 8; a++) {
      var ang = (a / 8) * Math.PI * 2;
      var px = x + Math.cos(ang) * r;
      var pz = z + Math.sin(ang) * r;
      var i = Math.floor(px / CELL + N / 2);
      var j = Math.floor(pz / CELL + N / 2);
      if (i < 0 || i >= N || j < 0 || j >= N) return true;
      if (grid[j * N + i] === 1) return true;
    }
    return false;
  }

  update(dt, state) {
    if (!this.enabled) return { moving: false, speed: 0 };

    var fwd = 0, strafe = 0;
    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) fwd += 1;
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) fwd -= 1;
    if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) strafe += 1;
    if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) strafe -= 1;

    // Walk speed comes from the UI slider (state.walkSpeed). It used to be hardcoded
    // here as MOVE_MAX = 9, which is why dragging the speed slider did nothing at all:
    // the value was written to state and then never read by the mover.
    var base = (state && typeof state.walkSpeed === 'number') ? state.walkSpeed : MOVE_MAX;
    base = Math.max(0.2, Math.min(400, base));

    // Shift is a multiplier rather than a fixed ceiling, so sprinting stays meaningful
    // at every speed setting instead of snapping back down to 26 m/s.
    var running = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight');
    var maxSpeed = running ? base * RUN_FACTOR : base;

    var sin = Math.sin(this.yaw), cos = Math.cos(this.yaw);
    var dirX = -sin * fwd + cos * strafe;
    var dirZ = -cos * fwd - sin * strafe;
    var len = Math.hypot(dirX, dirZ);

    if (len > 1e-4) {
      // Accelerate proportionally to the target speed, so reaching 900 m/s does not take
      // ninety times longer than reaching 9 m/s.
      var accel = Math.max(24, maxSpeed * ACCEL_FACTOR);
      this.velocity.x += (dirX / len) * accel * dt;
      this.velocity.z += (dirZ / len) * accel * dt;

      // While a key is held we steer straight to the target speed rather than letting
      // damping fight the acceleration. Previously exp(-9*dt) bled velocity faster than
      // it could be added, so the character only ever reached about half the speed the
      // slider asked for.
      var sp0 = Math.hypot(this.velocity.x, this.velocity.z);
      if (sp0 > maxSpeed) {
        this.velocity.x = (this.velocity.x / sp0) * maxSpeed;
        this.velocity.z = (this.velocity.z / sp0) * maxSpeed;
      }
    } else {
      // No input: glide to a stop.
      var damp = Math.exp(-DAMPING * dt);
      this.velocity.x *= damp;
      this.velocity.z *= damp;
    }

    var speed = Math.hypot(this.velocity.x, this.velocity.z);
    if (speed > maxSpeed) {
      this.velocity.x = (this.velocity.x / speed) * maxSpeed;
      this.velocity.z = (this.velocity.z / speed) * maxSpeed;
      speed = maxSpeed;
    }

    // Swept collision.
    //
    // The old code tested only the destination point. At 250 m/s a frame advances about
    // 12 m, so the test sampled a point beyond the wall and the player walked straight
    // through buildings. Subdivide each step into pieces no longer than half the player
    // radius and stop at the last free sub-step.
    var stepX = this.velocity.x * dt;
    var stepZ = this.velocity.z * dt;
    var dist = Math.hypot(stepX, stepZ);
    var maxSub = PLAYER_RADIUS * 0.5;
    var subs = Math.max(1, Math.min(400, Math.ceil(dist / maxSub)));

    // Each axis is resolved independently and only the BLOCKED axis loses its velocity.
    //
    // The previous version killed BOTH axes the moment either one hit something. Walking
    // diagonally along a wall therefore stopped dead, which is the stutter that made
    // strafing unusable -- and because speed is what feeds beta, the relativistic effect
    // vanished at the same instant. Sliding along walls is the fix for all three.
    var sx = stepX / subs;
    var sz = stepZ / subs;
    for (var sIdx = 0; sIdx < subs; sIdx++) {
      var blockedX = sx !== 0 && this.blocked(this.position.x + sx, this.position.z);
      var blockedZ = sz !== 0 && this.blocked(this.position.x, this.position.z + sz);

      if (!blockedX) this.position.x += sx;
      else this.velocity.x = 0;

      if (!blockedZ) this.position.z += sz;
      else this.velocity.z = 0;

      // Both axes are pinned: nothing more can happen this frame.
      if (blockedX && blockedZ) break;
      // The remaining sub-steps would slide along the wall; keep going so a diagonal
      // approach still travels the full distance along the free axis.
      if (blockedX) { sx = 0; stepX = 0; }
      if (blockedZ) { sz = 0; stepZ = 0; }
      if (sx === 0 && sz === 0) break;
    }

    this.camera.position.set(this.position.x, this.eyeHeight, this.position.z);
    var cp = Math.cos(this.pitch), sp = Math.sin(this.pitch);
    this.camera.lookAt(
      this.position.x - Math.sin(this.yaw) * cp * 100,
      this.eyeHeight + sp * 100,
      this.position.z - Math.cos(this.yaw) * cp * 100
    );
    this.camera.updateMatrixWorld();

    return { moving: speed > 0.05, speed: speed };
  }

  get motionDir() {
    var s = Math.hypot(this.velocity.x, this.velocity.z);
    if (s < 1e-3) return new THREE.Vector3(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
    return new THREE.Vector3(this.velocity.x / s, 0, this.velocity.z / s);
  }
}
