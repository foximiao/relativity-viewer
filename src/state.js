// state.js — single source of truth for every tunable.
// The UI writes here; the renderer reads here each frame. No DOM access.

export const DEFAULTS = {
  // --- the speed of light itself -----------------------------------------
  // Real physics: c0 = 299,792,458 m/s. Lowering it is the whole point.
  c: 299792458,          // m/s, slider 1 .. 299792458 (log scale)
  cSliderT: 1.0,         // 0..1 log position, 1 = real c
  // --- observer velocity --------------------------------------------------
  walkSpeed: 1.4,        // metres per second you actually walk; beta = walkSpeed / c
  beta: 0.0,             // v/c, derived each frame from walkSpeed
  autopilot: false,      // slowly ramps beta up and back down

  // --- rendering toggles --------------------------------------------------
  showAberration: true,   // headlight / aberration warp
  showDoppler: true,      // relativistic Doppler colour shift
  showBeaming: true,      // searchlight brightening
  showContraction: true,  // Lorentz length contraction
  showLightDelay: true,   // retarded positions (light travel time)
  showTimeDilation: true, // city clocks run slow by gamma
  showTerrell: true,      // Terrell rotation approximation
  showWorldUI: true,      // clocks / readouts drawn in the scene

  // --- view ---------------------------------------------------------------
  viewMode: 'street',     // 'street' | 'aerial'
  followRoad: true,
  // --- misc ---------------------------------------------------------------
  lang: 'zh',             // 'zh' | 'en'
  quality: 'high',        // 'high' | 'low'
  paused: false,
};

export function createState() {
  const state = { ...DEFAULTS, listeners: new Set() };

  state.subscribe = (fn) => { state.listeners.add(fn); return () => state.listeners.delete(fn); };
  state.emit = () => { for (const fn of state.listeners) fn(state); };

  state.set = (patch, silent = false) => {
    let changed = false;
    for (const k of Object.keys(patch)) {
      if (state[k] !== patch[k]) { state[k] = patch[k]; changed = true; }
    }
    if (changed && !silent) state.emit();
  };

  state.reset = () => {
    for (const k of Object.keys(DEFAULTS)) state[k] = DEFAULTS[k];
    state.emit();
  };

  return state;
}

/** Slider position (0..1) <-> speed of light. Log scale over 10 decades. */
export function cFromSliderT(t) {
  const min = 1;            // 1 m/s
  const max = 299792458;    // real c
  return min * Math.pow(max / min, Math.max(0, Math.min(1, t)));
}
export function sliderTFromC(c) {
  const min = 1, max = 299792458;
  return Math.log(Math.max(min, Math.min(max, c)) / min) / Math.log(max / min);
}
