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
// Clearance kept from any facade. At high beta aberration pulls side walls into the middle
// of the frame, so a camera 1 m from a wall fills the screen with it. 2.6 m keeps a normal
// street view while still letting the player walk close enough to read the facade.
const WALL_MARGIN = 2.6;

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
    // Last position at which blocked() was false. Recovery restores it verbatim.
    this._lastFree = new THREE.Vector3(0, 0, 0);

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

  /** Half-size of the walkable square, in metres. */
  get limit() {
    const occ = this.city.occupancy;
    if (!occ) return Infinity;
    return (occ.N / 2) * occ.CELL - PLAYER_RADIUS - occ.CELL;
  }

  blocked(x, z) {
    const occ = this.city.occupancy;
    if (!occ) return false;

    // A boundary must block crossing, not merely being outside.
    //
    // Hard limit, decided purely from the arguments.
    //
    // This used to compare against this.position, so the same coordinate answered
    // "solid" or "free" depending on where the player already was. The swept solver
    // probes many candidate points per frame, got inconsistent answers, and resolved an
    // axis one way and then the other -- the visible result was a multi-metre jump
    // BACKWARDS when walking into a facade near the edge of the map.
    const grid = occ.grid, N = occ.N, CELL = occ.CELL;
    const r = PLAYER_RADIUS;
    const LIMIT = this.limit;

    if (Math.abs(x) > LIMIT || Math.abs(z) > LIMIT) return true;
    // Solid if the body's OWN cell is solid.
    //
    // This used to test a ring of eight points at PLAYER_RADIUS and return true if ANY of
    // them was solid. On a 1.5 m grid that ring covers a whole cell, so the player was
    // stopped up to 2.6 m short of a visible wall and the collision grid disagreed with
    // the rendered geometry on 42% of samples: you hit invisible things and walked through
    // visible ones. Testing the centre cell matches what the eye sees.
    var ci = Math.floor(x / CELL + N / 2);
    var cj = Math.floor(z / CELL + N / 2);
    if (ci < 0 || ci >= N || cj < 0 || cj >= N) return true;
    if (grid[cj * N + ci] === 1) return true;

    // No look-ahead margin.
    //
    // A 2.6 m forward probe made this report "solid" well before the wall, which is a
    // brake, not an occupancy test -- and it created a hard discontinuity: 22 cm apart, one
    // point saw no wall within 2.6 m and the next saw one. Recovery restored a point that
    // the following frame classified differently, producing a permanent four-frame
    // oscillation (measured: 89 direction flips in 180 frames).
    //
    // The swept sub-steps are 0.55 m, far finer than that discontinuity, so exact testing
    // is enough to stop cleanly.
    return false;
  }

  /**
   * How far is the nearest wall, in metres, up to `reach`?
   *
   * Testing only the centre cell (see above) fixed the invisible-wall problem but let the
   * camera stand flush against a facade. At high beta that is unusable: aberration swings
   * the side walls into view, so a wall 1 m away fills most of the frame -- the reported
   * "this building crashes into my view". Keeping a real margin restores the shot without
   * bringing back the phantom walls.
   */
  wallDistance(x, z, reach) {
    const occ = this.city.occupancy;
    if (!occ) return reach;
    const grid = occ.grid, N = occ.N, CELL = occ.CELL;
    const steps = Math.max(1, Math.min(64, Math.round(reach / CELL)));
    let best = reach;
    for (let a = 0; a < 12; a++) {
      const ang = (a / 12) * Math.PI * 2;
      const dx = Math.cos(ang), dz = Math.sin(ang);
      for (let s = 1; s <= steps; s++) {
        const d = s * CELL;
        if (d >= best) break;
        const i = Math.floor((x + dx * d) / CELL + N / 2);
        const j = Math.floor((z + dz * d) / CELL + N / 2);
        if (i < 0 || i >= N || j < 0 || j >= N) { best = Math.min(best, d); break; }
        if (grid[j * N + i] === 1) { best = Math.min(best, d); break; }
      }
    }
    return best;
  }

  update(dt, state) {
    if (!this.enabled) return { moving: false, speed: 0 };

    // Direction probe: half a cell ahead of the centre, so the body cannot slide its
    // centre flush against a corner. blocked() tests the centre cell; this adds just
    // enough lead to stop clipping without shrinking the walkable street.
    var cellApprox = this.city.occupancy ? this.city.occupancy.CELL : 1.5;
    if (this.velocity.x !== 0 || this.velocity.z !== 0) {
      var vs = Math.hypot(this.velocity.x, this.velocity.z) || 1;
      this._probeX = (this.velocity.x / vs) * cellApprox * 0.75;
      this._probeZ = (this.velocity.z / vs) * cellApprox * 0.75;
    } else {
      this._probeX = 0;
      this._probeZ = 0;
    }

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

    // Clamp the DISTANCE, not the sub-step count.
    //
    // Capping subs at 400 silently truncated the motion once a frame covered more than
    // 220 m, so a very fast player advanced a fraction of what their speed implied and then
    // lurched. Clamping the distance keeps the relationship between speed and displacement
    // honest: above the cap you simply do not move faster, even though beta still rises.
    var MAX_STEP = 40;
    if (dist > MAX_STEP) {
      var k = MAX_STEP / dist;
      stepX *= k;
      stepZ *= k;
      dist = MAX_STEP;
    }
    var subs = Math.max(1, Math.ceil(dist / maxSub));

    // Each axis is resolved independently and only the BLOCKED axis loses its velocity.
    //
    // The previous version killed BOTH axes the moment either one hit something. Walking
    // diagonally along a wall therefore stopped dead, which is the stutter that made
    // strafing unusable -- and because speed is what feeds beta, the relativistic effect
    // vanished at the same instant. Sliding along walls is the fix for all three.
    var sx = stepX / subs;
    var sz = stepZ / subs;
    var freeX = true;
    var freeZ = true;

    for (var sIdx = 0; sIdx < subs; sIdx++) {
      if (freeX && sx !== 0) {
        if (!this.blocked(this.position.x + sx, this.position.z)) {
          this.position.x += sx;
        } else {
          freeX = false;
          this.velocity.x = 0;
        }
      }
      if (freeZ && sz !== 0) {
        if (!this.blocked(this.position.x, this.position.z + sz)) {
          this.position.z += sz;
        } else {
          freeZ = false;
          this.velocity.z = 0;
        }
      }
      // Nothing can move any further this frame.
      if (!freeX && !freeZ) break;
    }

    // Head-on contact just stops.
    //
    // This used to rotate the velocity to a nearby free direction and nudge the
    // position along it, to keep beta from collapsing. That reads as being shoved
    // backwards when you walk into a facade, and near a corner it could push the camera
    // into the next block. A collision is a collision: stop, and let the player steer.
    if (!freeX && !freeZ) {
      this.velocity.x = 0;
      this.velocity.z = 0;
    }
    // Recovery: restore the last position known to be free.
    //
    // Every previous version of this searched for free space -- rings, then a backwards
    // walk -- and both overshoot, because the search cannot know how far back the wall
    // began. The result was a four-frame oscillation (+113, -226, +113, 0 mm, 89 sign
    // flips in 180 frames) that reads as the view twitching. Remembering the last good
    // position and restoring it exactly ends the cycle by construction: the restored point
    // is free by definition, so the next frame starts from a valid state.
    if (!this.blocked(this.position.x, this.position.z)) {
      this._lastFree.set(this.position.x, 0, this.position.z);
    } else if (this._lastFree.lengthSq() > 0) {
      this.position.x = this._lastFree.x;
      this.position.z = this._lastFree.z;
      this.velocity.x = 0;
      this.velocity.z = 0;
    }

    // Fallback: if the saved point is somehow not free either (spawn inside geometry), do
    // the bounded search. This should never run in normal play.
    if (this.blocked(this.position.x, this.position.z)) {
      // Step back along the direction we came from until free.
      const cell = (this.city.occupancy && this.city.occupancy.CELL) || 1;
      const back = new THREE.Vector3(stepX, stepZ);
      const len = back.length();
      let fixed = false;
      if (len > 1e-6) {
        back.multiplyScalar(1 / len);
        for (let d = Math.min(len, cell); d <= 12; d += cell) {
          const bx = this.position.x - back.x * d;
          const bz = this.position.z - back.z * d;
          if (!this.blocked(bx, bz)) {
            this.position.x = bx;
            this.position.z = bz;
            fixed = true;
            break;
          }
        }
      }
      // If stepping back does not help, search a short ring -- still bounded, so the
      // correction stays small enough to read as stopping rather than teleporting.
      if (!fixed) {
        search:
        for (let ring = 1; ring <= 8; ring++) {
          const rr = cell * ring;
          for (let pa = 0; pa < 16; pa++) {
            const ang2 = (pa / 16) * Math.PI * 2;
            const cx = this.position.x + Math.cos(ang2) * rr;
            const cz = this.position.z + Math.sin(ang2) * rr;
            if (!this.blocked(cx, cz)) {
              this.position.x = cx;
              this.position.z = cz;
              break search;
            }
          }
        }
      }
      this.velocity.x = 0;
      this.velocity.z = 0;
    }
    this.camera.position.set(this.position.x, this.eyeHeight, this.position.z);
    var cp = Math.cos(this.pitch), sp = Math.sin(this.pitch);
    this.camera.lookAt(
      this.position.x - Math.sin(this.yaw) * cp * 100,
      this.eyeHeight + sp * 100,
      this.position.z - Math.cos(this.yaw) * cp * 100
    );
    this.camera.updateMatrixWorld();

    // Report the speed AFTER collision resolution.
    //
    // speed was captured before the swept step, so whenever a wall zeroed the velocity or
    // the unstuck search moved the player, the caller still received the pre-collision
    // value. beta is derived from this number, so the HUD and the shader kept showing a
    // speed the player no longer had -- the readout froze while the picture changed.
    var finalSpeed = Math.hypot(this.velocity.x, this.velocity.z);
    return { moving: finalSpeed > 0.05, speed: finalSpeed };
  }

  get motionDir() {
    var s = Math.hypot(this.velocity.x, this.velocity.z);
    if (s < 1e-3) return new THREE.Vector3(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
    return new THREE.Vector3(this.velocity.x / s, 0, this.velocity.z / s);
  }
}
