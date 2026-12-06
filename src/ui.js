// ui.js — control panel. Owns all DOM for the HUD.
//
// Contract: mountUI(container, state, opts) -> { update(dt, metrics), resize() }
// The renderer calls update() at ~10 Hz with live numbers.

import { t } from './i18n.js';
import { cFromSliderT, sliderTFromC } from './state.js';
import { gamma as gammaOf } from './physics.js';

const FX = [
  ['showLightDelay', 'fx.lightDelay'],
  ['showDoppler', 'fx.doppler'],
  ['showAberration', 'fx.aberration'],
  ['showContraction', 'fx.contraction'],
  ['showTimeDilation', 'fx.timeDilation'],
  ['showTerrell', 'fx.terrell'],
  ['showBeaming', 'fx.beaming'],
  ['showWorldUI', 'fx.worldUI'],
];

const C_PRESETS = [
  ['c.real', 299792458],
  ['c.300', 300],
  ['c.30', 30],
  ['c.3', 3],
];

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
}

// Log mapping between the slider position (0..1) and a walking speed in m/s.
const SPEED_MIN = 0.5;
const SPEED_MAX = 1000;
function speedToT(v) {
  const c = Math.max(SPEED_MIN, Math.min(SPEED_MAX, v));
  return Math.log(c / SPEED_MIN) / Math.log(SPEED_MAX / SPEED_MIN);
}
function tToSpeed(t) {
  return SPEED_MIN * Math.pow(SPEED_MAX / SPEED_MIN, Math.max(0, Math.min(1, t)));
}

function fmt(n, digits = 0) {
  if (!isFinite(n)) return '—';
  return n.toLocaleString('en-US', { maximumFractionDigits: digits, minimumFractionDigits: digits });
}

function fmtTime(sec) {
  if (!isFinite(sec)) return '—';
  if (sec < 60) return sec.toFixed(2) + ' s';
  const m = Math.floor(sec / 60);
  return m + ' min ' + (sec - m * 60).toFixed(1) + ' s';
}

export function mountUI(container, state, opts = {}) {
  const root = el('div', 'panel');
  const lang = () => state.lang;

  // ---------------- header ----------------
  const header = el('div', 'panel-head');
  const titles = el('div', 'titles');
  const h1 = el('h1', null, t(lang(), 'title'));
  const sub = el('p', 'subtitle', t(lang(), 'subtitle'));
  titles.append(h1, sub);

  const langBtn = el('button', 'icon-btn', lang() === 'zh' ? 'EN' : '中');
  langBtn.title = 'Switch language / 切换语言';
  langBtn.addEventListener('click', () => {
    state.set({ lang: lang() === 'zh' ? 'en' : 'zh' });
  });

  // Collapse lives in the header because the header is the only part still visible
  // when collapsed. Putting it in the footer made the panel impossible to reopen.
  const collapseBtn = el('button', 'icon-btn fold', '−');
  collapseBtn.title = '收起 / 展开';
  collapseBtn.addEventListener('click', () => {
    const nowCollapsed = root.classList.toggle('collapsed');
    collapseBtn.textContent = nowCollapsed ? '+' : '−';
    collapseBtn.title = nowCollapsed ? '展开' : '收起';
  });

  header.append(titles, langBtn, collapseBtn);
  root.appendChild(header);

  const body = el('div', 'panel-body');
  root.appendChild(body);

  // ---------------- speed of light ----------------
  const cSec = section(body, () => t(lang(), 'panel.light'));
  const cHint = el('p', 'hint', t(lang(), 'panel.light.hint'));
  const cValue = el('div', 'big-value');
  const cSlider = el('input', 'slider');
  cSlider.type = 'range';
  cSlider.min = '0';
  cSlider.max = '1';
  cSlider.step = '0.0005';
  cSlider.value = String(sliderTFromC(state.c));
  cSlider.addEventListener('input', () => {
    const c = cFromSliderT(parseFloat(cSlider.value));
    state.set({ c, cSliderT: parseFloat(cSlider.value) });
  });

  const presetRow = el('div', 'chip-row');
  for (const [key, value] of C_PRESETS) {
    const b = el('button', 'chip', t(lang(), key));
    b.addEventListener('click', () => {
      state.set({ c: value, cSliderT: sliderTFromC(value) });
      cSlider.value = String(sliderTFromC(value));
    });
    presetRow.appendChild(b);
  }
  cSec.append(cHint, cValue, cSlider, presetRow);

  // ---------------- velocity ----------------
  const vSec = section(body, () => t(lang(), 'panel.speed'));
  const vValue = el('div', 'big-value');
  // Walking speed, in real metres per second. beta is NOT set directly any more: it is
  // speed / c, computed each frame from how fast you are actually walking. That is what
  // makes the slider meaningful — you walk, and the world bends by how fast you really go.
  // Logarithmic 0.5 .. 1000 m/s. A linear slider capped at 60 made it impossible to
  // reach a useful fraction of c, which is why the speed control felt broken: you pushed
  // it to the end and beta was still tiny.
  const vSlider = el('input', 'slider');
  vSlider.type = 'range';
  vSlider.min = '0';
  vSlider.max = '1';
  vSlider.step = '0.001';
  vSlider.value = String(speedToT(state.walkSpeed));
  vSlider.addEventListener('input', () => {
    state.set({ walkSpeed: tToSpeed(parseFloat(vSlider.value)) });
  });

  const vChips = el('div', 'chip-row');
  const SPEEDS = [['步行', 1.4], ['骑行', 6], ['开车', 25], ['高铁', 90], ['飞机', 250], ['极速', 900]];
  for (let i = 0; i < SPEEDS.length; i++) {
    const label = SPEEDS[i][0], val = SPEEDS[i][1];
    const b = el('button', 'chip', label);
    b.addEventListener('click', () => {
      state.set({ walkSpeed: val });
      vSlider.value = String(speedToT(val));
    });
    vChips.appendChild(b);
  }

  // ---- one-click demo ----
  //
  // The single biggest usability complaint was "the effect is gone". It was not gone: at
  // the default c, reaching a visible beta needs ~250 m/s, and the clear street is only
  // ~307 m long, so you hit the far end about a second after the effect starts. Lowering c
  // gives the same beta at a speed you can actually sustain: c = 30 m/s with 25 m/s of
  // travel is beta 0.83 and lasts ten seconds instead of one.
  //
  // This button sets that combination and starts walking, so the effect is unmissable.
  const demo = el('button', 'btn demo-btn', '\u4e00\u952e\u770b\u6548\u679c \u00b7 Show me');
  demo.addEventListener('click', () => {
    state.set({ c: 30, cSliderT: sliderTFromC(30), walkSpeed: 25 });
    cSlider.value = String(sliderTFromC(30));
    vSlider.value = String(speedToT(25));
    if (opts && typeof opts.onDemo === 'function') opts.onDemo();
  });

  // ---- why the speed slider alone does nothing ----
  //
  // beta = speed / c. With c at its real value, even 900 m/s is 3e-6 of c, so raising the
  // speed changes nothing at all -- only lowering c does. That is correct physics but it is
  // not obvious, and it reads as "the effect is broken". This line states it, and turns
  // into a button that fixes it in one click.
  const betaHint = el('p', 'hint beta-hint');
  const betaFix = el('button', 'btn beta-fix', '\u628a\u5149\u901f\u964d\u5230\u53ef\u89c1\u8303\u56f4 \u00b7 lower c to see it');
  betaFix.style.display = 'none';
  betaFix.addEventListener('click', () => {
    const target = Math.max(3, Math.min(300, (state.walkSpeed || 25) / 0.85));
    state.set({ c: target, cSliderT: sliderTFromC(target) });
    cSlider.value = String(sliderTFromC(target));
  });
  const refreshBetaHint = () => {
    const beta = (state.walkSpeed || 0) / Math.max(1e-6, state.c || 1);
    if (beta >= 0.05) {
      betaHint.textContent = '';
      betaFix.style.display = 'none';
    } else {
      betaHint.textContent =
        '\u03b2 = \u6b65\u901f \u00f7 \u5149\u901f = ' + beta.toExponential(1) +
        '\u3002\u63d0\u9ad8\u6b65\u901f\u51e0\u4e4e\u6539\u4e0d\u4e86 \u03b2\uff0c\u964d\u4f4e\u5149\u901f\u624d\u884c\u3002';
      betaFix.style.display = 'block';
    }
  };
  refreshBetaHint();
  if (state.subscribe) state.subscribe(refreshBetaHint);

  const keysHint = el('p', 'hint', t(lang(), 'hint.walk'));

  vSec.append(vValue, vSlider, vChips, demo, betaHint, betaFix, keysHint);

  // The street/aerial switcher is gone: there is one free-roam view now.

  // ---------------- frame of reference ----------------
  const frameSec = section(body, () => t(lang(), 'panel.frame'));
  const frameHint = el('p', 'hint', t(lang(), 'frame.hint'));
  const frameRow = el('div', 'seg');
  const mkFrame = (value, labelKey) => {
    const b = el('button', 'seg-btn', t(lang(), labelKey));
    b.dataset.value = value;
    b.addEventListener('click', () => state.set({ frame: value }));
    return b;
  };
  const fEarth = mkFrame('earth', 'frame.earth');
  const fShip = mkFrame('ship', 'frame.ship');
  frameRow.append(fEarth, fShip);
  frameSec.append(frameHint, frameRow);

  // ---------------- effects ----------------
  const fxSec = section(body, () => t(lang(), 'panel.effects'));
  const fxBoxes = [];
  for (const [key, labelKey] of FX) {
    const row = el('label', 'fx-row');
    const box = el('input');
    box.type = 'checkbox';
    box.checked = !!state[key];
    box.addEventListener('change', () => state.set({ [key]: box.checked }));
    const txt = el('span', 'fx-text');
    txt.append(el('span', 'fx-name', t(lang(), labelKey)));
    txt.append(el('span', 'fx-desc', t(lang(), labelKey + '.desc')));
    row.append(box, txt);
    fxSec.appendChild(row);
    fxBoxes.push({ box, key });
  }

  // ---------------- real-world consequences ----------------
  const consSec = section(body, () => t(lang(), 'panel.consequence'));
  const consDetail = el('details', 'consequence');
  const consSummary = el('summary', null, t(lang(), 'consequence.intro'));
  const consList = el('ul');
  for (let i = 1; i <= 6; i++) consList.appendChild(el('li', null, t(lang(), 'consequence.' + i)));
  consDetail.append(consSummary, consList);
  consSec.appendChild(consDetail);

  // ---------------- metrics ----------------
  const mSec = section(body, () => t(lang(), 'panel.metrics'));
  const metricGrid = el('div', 'metrics');
  const metricNodes = {};
  for (const [key, labelKey] of [
    ['v', 'metric.v'], ['beta', 'metric.beta'], ['gamma', 'metric.gamma'],
    ['forward', 'metric.forward'], ['backward', 'metric.backward'],
    ['proper', 'metric.proper'], ['coord', 'metric.coord'], ['fps', 'metric.fps'],
  ]) {
    const cell = el('div', 'metric');
    const lab = el('span', 'metric-label', t(lang(), labelKey));
    const val = el('span', 'metric-value', '—');
    cell.append(lab, val);
    metricGrid.appendChild(cell);
    metricNodes[key] = { lab, val, key: labelKey };
  }
  mSec.appendChild(metricGrid);

  // ---------------- footer ----------------
  const foot = el('div', 'panel-foot');
  const resetBtn = el('button', 'btn', t(lang(), 'reset'));
  resetBtn.addEventListener('click', () => {
    state.reset();
    syncFromState();
  });
  const pauseBtn = el('button', 'btn', t(lang(), 'pause'));
  pauseBtn.addEventListener('click', () => {
    state.set({ paused: !state.paused });
    pauseBtn.textContent = t(lang(), state.paused ? 'resume' : 'pause');
  });
  foot.append(resetBtn, pauseBtn);
  root.appendChild(foot);

  container.appendChild(root);

  // ---------------- state -> DOM ----------------
  function syncFromState() {
    cSlider.value = String(sliderTFromC(state.c));
    vSlider.value = String(speedToT(state.walkSpeed));
    for (const { box, key } of fxBoxes) box.checked = !!state[key];
    fEarth.classList.toggle('on', state.frame === 'earth');
    fShip.classList.toggle('on', state.frame === 'ship');
    pauseBtn.textContent = t(lang(), state.paused ? 'resume' : 'pause');
    renderStatic();
  }

  function renderStatic() {
    h1.textContent = t(lang(), 'title');
    sub.textContent = t(lang(), 'subtitle');
    langBtn.textContent = lang() === 'zh' ? 'EN' : '中';
    cHint.textContent = t(lang(), 'panel.light.hint');
    const chips = presetRow.querySelectorAll('.chip');
    C_PRESETS.forEach(([k], i) => { if (chips[i]) chips[i].textContent = t(lang(), k); });
    fEarth.textContent = t(lang(), 'frame.earth');
    fShip.textContent = t(lang(), 'frame.ship');
    frameHint.textContent = t(lang(), 'frame.hint');
    for (const sec of body.querySelectorAll('.sec-title')) {
      if (sec.dataset.key) sec.textContent = t(lang(), sec.dataset.key);
    }
    consSummary.textContent = t(lang(), 'consequence.intro');
    consList.textContent = '';
    for (let i = 1; i <= 6; i++) consList.appendChild(el('li', null, t(lang(), 'consequence.' + i)));
    for (const { lab, key } of Object.values(metricNodes)) lab.textContent = t(lang(), key);
    resetBtn.textContent = t(lang(), 'reset');
  }

  function section(parent, titleFn) {
    const s = el('section', 'sec');
    const h = el('h2', 'sec-title');
    h.dataset.key = null;
    // resolve key lazily so language switches work
    const key = titleFn();
    s.appendChild(h);
    s.__titleFn = titleFn;
    s.__titleEl = h;
    parent.appendChild(s);
    return s;
  }

  // resolve section titles (needs the i18n key, not the translated text)
  const SEC_KEYS = ['panel.light', 'panel.speed', 'panel.view', 'panel.frame',
                    'panel.effects', 'panel.consequence', 'panel.metrics'];
  const secEls = body.querySelectorAll('.sec');
  secEls.forEach((s, i) => {
    if (SEC_KEYS[i]) {
      s.dataset.key = SEC_KEYS[i];
      const h = s.querySelector('.sec-title');
      h.dataset.key = SEC_KEYS[i];
      h.textContent = t(lang(), SEC_KEYS[i]);
    }
  });

  state.subscribe(syncFromState);
  syncFromState();

  // ---------------- live metrics ----------------
  let accum = 0;
  function update(dt, m) {
    accum += dt;
    if (accum < 0.1) return; // ~10 Hz DOM writes
    accum = 0;
    const g = m.gamma ?? gammaOf(0);
    cValue.textContent = fmt(m.c, 0) + ' m/s';
    cValue.dataset.tone = Math.log10(m.c) < 3 ? 'hot' : Math.log10(m.c) < 6 ? 'warm' : 'cool';
    // Show the ACTUAL walking speed.
    //
    // This used to be reconstructed as c * beta, but beta is the smoothed render value and
    // is capped at 0.80, so the readout disagreed with the physics beside it: the video
    // showed "21.0 m/s · beta 0.899 · gamma 1.399" where gamma 1.399 is beta 0.70. The
    // speed comes straight from the mover now, and beta shown is the honest speed/c.
    var actualSpeed = (typeof m.speed === 'number') ? m.speed : (state.c * (m.betaRaw ?? m.beta ?? 0));
    var trueBeta = (m.betaRaw != null) ? m.betaRaw : (m.beta ?? 0);
    // Disclose the display cap rather than hiding it.
    //
    // Physics is beta = speed/c, always. The renderer caps the value it feeds the shader at
    // 0.80 because beyond that a 46-degree lens samples more than a hemisphere and the
    // image stops being a picture. That cap is a property of the DISPLAY, so say so instead
    // of quietly altering the number the user reads.
    var capped = false;
    if (typeof m.beta === 'number' && trueBeta > m.beta + 1e-4) capped = true;
    vValue.textContent =
      actualSpeed.toFixed(1) + ' m/s  ·  β ' + trueBeta.toFixed(3) +
      '  ·  γ ' + g.toFixed(3) +
      (capped ? '  ·  \u663e\u793a\u9650\u5e45 \u03b2 ' + m.beta.toFixed(2) : '');
    metricNodes.v.val.textContent = fmt(actualSpeed, 0) + ' m/s';
    metricNodes.beta.val.textContent = (m.beta ?? 0).toFixed(4);
    metricNodes.gamma.val.textContent = g.toFixed(4);
    metricNodes.forward.val.textContent = '×' + (m.dopplerForward ?? 1).toFixed(3);
    metricNodes.backward.val.textContent = '×' + (m.dopplerBackward ?? 1).toFixed(3);
    metricNodes.proper.val.textContent = fmtTime(m.properTime ?? 0);
    metricNodes.coord.val.textContent = fmtTime(m.coordTime ?? 0);
    metricNodes.fps.val.textContent = String(m.fps ?? 0);
    for (const { box, key } of fxBoxes) {
      if (box.checked !== !!state[key]) box.checked = !!state[key];
    }
  }

  return { update, resize() {}, el: root };
}
