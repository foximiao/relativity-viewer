# 模块契约（所有 teammate 必须遵守）

项目根：`04_网页与站点/relativity-viewer/`

## 数据流
`state.js`（唯一状态源）→ UI 写 / renderer 每帧读。

- `createState()` 返回的对象直接持有所有可调项（见 DEFAULTS）。
- 写状态一律 `state.set({ key: value })`。
- `state.subscribe(fn)` 订阅变更。
- `cFromSliderT(t)` / `sliderTFromC(c)` 做滑块位置与光速的换算。

## 已有模块
| 文件 | 职责 | 状态 |
|---|---|---|
| `src/physics.js` | 狭义相对论纯函数 | ✅ 完成 |
| `src/geo.js` | 墨卡托↔本地米制投影 | ✅ 完成 |
| `src/scene.js` | 用真实数据构建城市 | ✅ 完成 |
| `src/state.js` | 状态 | ✅ 完成 |
| `src/renderer.js` | 渲染主循环 + 相对论着色器 | Lead 正在写 |
| `src/ui.js` | **teammate A** |
| `src/i18n.js` | **teammate A** |
| `styles.css` | **teammate A** |
| `index.html` | **teammate A** |
| `tests/` | **teammate B** |
| `tools/serve.mjs` | **teammate B** |
| `README.md` / `LICENSE` | **teammate B** |
| `.github/workflows/pages.yml` | **teammate B** |

## UI 必须暴露的接口（renderer 会调用）
```js
// src/ui.js
export function mountUI(container, state, { stats }) -> { update(dt, metrics) }
```
`metrics` = `{ beta, gamma, c, fps, properTime, coordTime, dopplerForward, dopplerBackward }`

## 禁止
- 不许改别人负责的文件
- 不许在根目录写文件
- 不许引入 CDN 依赖（three.js 已 vendor 在 `vendor/three.module.js`）
