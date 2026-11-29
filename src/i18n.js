// i18n.js — every user-facing string, in Chinese and English.

export const LANGS = ['zh', 'en'];

export const DICT = {
  zh: {
    title: '相对论视觉',
    subtitle: '涩谷十字路口 · 可调光速',
    'panel.light': '光速 c',
    'panel.light.hint': '拖到最右是真实光速；往左拖，世界开始"变慢"。',
    'panel.speed': '你的速度 v',
    'panel.view': '视角',
    'panel.effects': '相对论效应',
    'panel.frame': '参考系',
    'panel.consequence': '现实后果',
    'panel.metrics': '实时读数',

    street: '步行视角',
    aerial: '城市鸟瞰',
    autopilot: '自动巡航',
    reset: '重置',
    pause: '暂停',
    resume: '继续',
    quality: '画质',
    high: '高',
    low: '低',
    close: '收起',
    open: '展开',

    'c.real': '真实 c',
    'c.300': '300 m/s',
    'c.30': '30 m/s',
    'c.3': '3 m/s',

    'metric.v': '速度 v',
    'metric.beta': 'β = v/c',
    'metric.gamma': '洛伦兹因子 γ',
    'metric.fps': '帧率',
    'metric.forward': '迎面多普勒',
    'metric.backward': '远离多普勒',
    'metric.proper': '你的固有时',
    'metric.coord': '城市时',

    'fx.lightDelay': '光行延迟',
    'fx.lightDelay.desc': '你看到的一切都是过去。车流、灯光都滞后于它们真实的位置。',
    'fx.doppler': '相对论多普勒',
    'fx.doppler.desc': '迎面而来的光蓝移，远离的光红移。速度越高越极端。',
    'fx.aberration': '前灯效应 / 光行差',
    'fx.aberration.desc': '速度越快，前方整个世界越挤成一束，视野像被压缩成隧道。',
    'fx.contraction': '洛伦兹收缩',
    'fx.contraction.desc': '沿运动方向，街区按 1/γ 被真实压扁。',
    'fx.timeDilation': '时间膨胀',
    'fx.timeDilation.desc': '城市的钟按 γ 变慢。你的一秒，城市只走了 1/γ 秒。',
    'fx.terrell': 'Terrell 旋转',
    'fx.terrell.desc': '接近光速时，远处的球体不会变扁，而是看起来转了个角度。',
    'fx.beaming': '相对论增亮',
    'fx.beaming.desc': '前方景物按 D³ 增亮，身后则变暗。',
    'fx.worldUI': '场景内读数',
    'fx.worldUI.desc': '在城市里叠加时钟与速度矢量。',

    'frame.earth': '地球参考系',
    'frame.ship': '飞船参考系',
    'frame.hint': '切换你看谁在变慢。',

    'consequence.intro': '如果把光速调到 30 m/s（约 108 km/h），世界会变成这样：',
    'consequence.1': '红灯永远来不及变。你冲向一个 300 m 外的路口时，看到的是它 10 秒前的样子——那时还是绿灯。',
    'consequence.2': '太阳落山要等你先看见它落山，再等 8 分钟。日落成了两件事。',
    'consequence.3': '你骑车上班会比走路上班老得慢一点点——30 m/s 下每 100 年差约 4 天。',
    'consequence.4': '迎面开来的车会先变蓝、变亮，然后在你身边猛地变红。',
    'consequence.5': '整个世界会向你的正前方挤压成一个亮隧道，两边的东西被"甩"到身后。',
    'consequence.6': '扔出的球、落下的雨都会走弧线——因为光到达你眼睛的路径和物体路径不再是同一条。',

    'loading': '正在加载涩谷街区数据…',
  },
  en: {
    title: 'Relativity Viewer',
    subtitle: 'Shibuya Crossing · adjustable speed of light',
    'panel.light': 'Speed of light c',
    'panel.light.hint': 'Slide right for the real c. Slide left and the world starts to lag.',
    'panel.speed': 'Your velocity v',
    'panel.view': 'View',
    'panel.effects': 'Relativistic effects',
    'panel.frame': 'Frame of reference',
    'panel.consequence': 'Real-world consequences',
    'panel.metrics': 'Live readout',

    street: 'Street view',
    aerial: 'Aerial',
    autopilot: 'Autopilot',
    reset: 'Reset',
    pause: 'Pause',
    resume: 'Resume',
    quality: 'Quality',
    high: 'High',
    low: 'Low',
    close: 'Collapse',
    open: 'Expand',

    'c.real': 'Real c',
    'c.300': '300 m/s',
    'c.30': '30 m/s',
    'c.3': '3 m/s',

    'metric.v': 'Velocity v',
    'metric.beta': 'β = v/c',
    'metric.gamma': 'Lorentz factor γ',
    'metric.fps': 'FPS',
    'metric.forward': 'Doppler (ahead)',
    'metric.backward': 'Doppler (behind)',
    'metric.proper': 'Your proper time',
    'metric.coord': 'City time',

    'fx.lightDelay': 'Light travel delay',
    'fx.lightDelay.desc': 'Everything you see is the past. Traffic and lights lag their true position.',
    'fx.doppler': 'Relativistic Doppler',
    'fx.doppler.desc': 'Light from ahead blueshifts, light from behind redshifts.',
    'fx.aberration': 'Headlight effect / aberration',
    'fx.aberration.desc': 'The faster you go, the more the world collapses into a forward tunnel.',
    'fx.contraction': 'Length contraction',
    'fx.contraction.desc': 'The block is genuinely squashed by 1/γ along your motion.',
    'fx.timeDilation': 'Time dilation',
    'fx.timeDilation.desc': 'The city clocks run slow by γ. Your second is 1/γ of theirs.',
    'fx.terrell': 'Terrell rotation',
    'fx.terrell.desc': 'Near c, distant spheres appear rotated, not flattened.',
    'fx.beaming': 'Relativistic beaming',
    'fx.beaming.desc': 'What is ahead brightens by D³; what is behind dims.',
    'fx.worldUI': 'In-world readouts',
    'fx.worldUI.desc': 'Overlay clocks and velocity vectors on the city.',

    'frame.earth': 'Earth frame',
    'frame.ship': 'Ship frame',
    'frame.hint': 'Choose who you watch slowing down.',

    'consequence.intro': 'Lower c to 30 m/s (about 108 km/h) and the world does this:',
    'consequence.1': 'Red lights never get a chance to change. Approaching a junction 300 m away you see it as it was 10 seconds ago — still green.',
    'consequence.2': 'The sun sets, and then you wait eight minutes to actually see it set. Sunset becomes two events.',
    'consequence.3': 'Cycling to work ages you a hair less than walking — about 4 days per century at 30 m/s.',
    'consequence.4': 'An oncoming car arrives blue and bright, then snaps red as it passes.',
    'consequence.5': 'The whole world squeezes into a bright tunnel ahead of you; the sides sweep past behind.',
    'consequence.6': 'Thrown balls and falling rain curve — the light path to your eye and the object path are no longer the same line.',

    'loading': 'Loading Shibuya block…',
  },
};

export function t(lang, key, vars) {
  const dict = DICT[lang] || DICT.zh;
  let s = dict[key];
  if (s === undefined) s = DICT.zh[key] !== undefined ? DICT.zh[key] : key;
  if (vars) for (const k of Object.keys(vars)) s = s.replace('{' + k + '}', String(vars[k]));
  return s;
}
