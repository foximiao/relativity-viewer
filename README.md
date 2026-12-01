# Relativity Viewer

把涩谷十字路口做成一台可以驾驶的光速机器：真实正射影像 + 真实 OpenStreetMap 建筑轮廓，然后让你把光速一路拧到 1 m/s，亲眼看着整座城市在同一帧里被洛伦兹收缩、被多普勒染成蓝的、被探照灯效应烧白、被光行差挤向正前方——每一帧的像素都由 `src/physics.js` 里的狭义相对论公式算出，没有一层是"调个颜色滤镜"的意思。

## Live Demo

<https://foximiao.github.io/relativity-viewer/>

## Screenshot

**静止参考系，真实光速**——涩谷站前的真实街区，相机站在十字路口中心：

![静止参考系](docs/screenshot-street.png)

**β = 0.9，光速降到 30 m/s**——整片街区被光行差压向正前方，迎面来的光蓝移、
身后变暗。这就是前灯效应（headlight effect）：

![β=0.9 光隧道](docs/screenshot-beta09.png)

两张图都是无头 Chrome 实拍，不是合成图。

## Running it locally

GitHub Pages is fine for sharing but painful for checking your own changes: this
network needs about 20 seconds per request, so a page load takes minutes. Everything
here is static files, so a local server is identical and ready in under 5 seconds.

```
dev.cmd              :: double-click
.\dev.ps1            :: start and open the browser
.\dev.ps1 -Port 8130 -NoOpen
```

Then open <http://127.0.0.1:8123/>. Stop it with `Get-Process node | Stop-Process`.

No build step and no dependencies to install: plain ES modules plus a vendored three.js.
## What It Is

**一座可以自己走进去的城市。** WASD 走路、鼠标拖拽看四周、Shift 加速——然后你可以随时把光速从 2.99 亿 m/s 拧到 2 m/s，亲眼看着自己走的这条街被相对论改写。

这不是一段自动播放的演示。相机是你的，城市是能走的，走多少、看哪里都由你决定。

关键设计：**β = 你的步速 ÷ c**。所以：

- 站着不动 → β = 0 → 世界完全正常
- 正常走路（1.4 m/s）+ 真实光速 → β ≈ 10⁻⁸ → 什么都不会发生
- 正常走路 + 光速 2 m/s → β ≈ 0.97 → 整条街被压成隧道

这才是「把光速调慢」该有的体验：不是看一段动画，而是你自己走进去感受。

### 操作

| 操作 | 键 |
|---|---|
| 移动 | `WASD` 或方向键 |
| 看四周 | 按住鼠标拖拽，或点一下画面锁定鼠标（Esc 释放） |
| 加速 | 按住 `Shift`（当前步速的 2.6 倍） |
| 调光速 | 左上「光速 c」滑块，或 真实 c / 300 / 30 / 3 m/s 预设 |
| 调步速 | 左上「你的步行速度」对数滑块 0.5–1000 m/s，或 步行 / 骑行 / 开车 / 高铁 / 飞机 / 极速 |
| 收起面板 | 标题栏右上角的 `−`（折叠后仍可点 `+` 展开） |

**想看到相对论效果**：光速调到 300 m/s，步速点「飞机」（250 m/s），然后按住 `W`。
面板会显示 β ≈ 0.83。想看更极端就光速调到 30 m/s。
移动端可用手指拖拽转视角。

## Real geometry, and why it matters

The street is furnished with real photogrammetry scans from Poly Haven (CC0), packed into a single 10 MB glTF loaded in one request:
roller shutters, fire escapes, aircon units, street lamps, hydrants, barriers, manhole
covers, security cameras. See `assets/README.md`.

This is not decoration. At beta 0.85 a 46-degree lens consumes about 142 degrees of
world, so the frame magnifies the scene roughly 2.7x. A procedurally generated box has
almost no high-frequency detail, so under magnification it becomes a featureless
smear. Real scanned geometry (the hydrant alone is 86k triangles) is what keeps the
warped view readable.

Face resolution is the other half of the story. The panorama was composited from
512-px faces, which is 5.7 px/deg; the warp at beta 0.7 needs about 13.8 px/deg, so
everything above the face resolution was interpolation. The faces are now 1024 px
(11.4 px/deg), which is where the sharpness comes from.

Props are merged into one mesh per material at load time: 1383 draw calls became 58.
## How The Image Is Built

渲染分三层，物理正确性从下往上依赖：

1. **全景（panorama.js）** — 从观察者位置向四周渲染六个 90° 视角，合成一张 4096×2048 的等距圆柱全景。这张图存的是「城市静止参考系里，每个方向射来的光」。
2. **相对论后处理（relativistic.js）** — 对屏幕上每个像素，先反投影出它自己的视线方向 θ'，再用逆光行差公式求出它真正看到的世界方向 θ：

   ```
   cos θ = (cos θ' − β) / (1 − β cos θ')
   ```

   然后到全景里取那个方向。同一像素的颜色与亮度再按多普勒因子 `D = 1 / (γ (1 − β cos θ'))` 修正。
3. **场景（scene.js）** — 真实 GSI 正射影像铺地、1026 栋真实 OSM 建筑挤出，外加沿实测街道生成的连续街面。

为什么必须这样：光行差会把**视野之外**的世界挤进画面。β=0.9 时，屏幕边缘对应的世界方向接近 90°，也就是**你身侧的建筑**。只渲染一张 64° 的截图再做扭曲，拿不到这些像素——那正是上一版失败的原因。

## Rendering paths

Two paths, chosen per frame:

- **direct** (beta < 0.5): the scene is rendered straight to the screen. Sharper, no resampling.
- **panorama** (beta >= 0.5): the scene is baked into a 4096x2048 equirectangular light field,
  then every screen pixel is mapped back through the inverse Lorentz aberration. Only this path
  can show world directions outside the camera frustum, which is the whole point at high beta.

Rendering beta is capped at 0.97 so the top of the speed range still reads as a stretched street
rather than noise (the HUD still shows the true value, and the true gamma).
## Physics: The Nine Effects

`src/physics.js` 是纯函数模块，被 `node --test` 逐条验证（57 条断言，见下文）。下表是画面上能被看见的九个效应，以及它们在代码里的来源。

| # | 效应 (Effect) | 公式 (Formula) | 在代码里 |
|---|---|---|---|
| 1 | 洛伦兹因子 (Lorentz factor) | `γ = 1 / √(1 − β²)` | `gamma(beta)` |
| 2 | 长度收缩 (Length contraction) | `L = L0 / γ` | `contractLength(L0, beta)` |
| 3 | 时间膨胀 (Time dilation) | `Δt = γ Δτ` | `properTime(tau0, beta)` |
| 4 | 相对论多普勒 (Relativistic Doppler) | `D = 1 / (γ (1 − β cos θ))` | `dopplerFactor(beta, cosTheta)` |
| 5 | 波长/颜色偏移 (Wavelength shift) | `λ_obs = λ_rest / D` | `dopplerWavelengthRatio` / `wienPeak` |
| 6 | 光行差 (Aberration) | `cos θ' = (cos θ − β) / (1 − β cos θ)` | `aberrationCos` / `aberrationTheta` |
| 7 | 相对论集束 (Relativistic beaming) | 玻尔兹曼量级 `D⁴`、单频 `D³`；着色器显示用 `D²` | `beamingFactor(beta, cosTheta)` |
| 8 | 光行时间延迟 (Light travel time) | `p_render = p_now − v · (d / c)` | `src/main.js` 的 `buildTraffic` |
| 9 | 特雷尔转动 (Terrell rotation) | 用 `min(0.20, β · (1 − 1/γ) · 1.1)` 的受限世界偏航近似 | `main.js` 中 `buildingGroup.rotation.y` |

几个可以直接拿来对数的特例：

- `D(β=0.5, θ=0°) = √3 ≈ 1.7320508`（迎面驶来的灯，蓝移）
- `D(β=0.5, θ=180°) = 1/√3 ≈ 0.5773503`（远去的灯，红移）
- `D(β, θ=90°) = 1/γ`：横向多普勒是**纯红移**，这一项是"时间膨胀"的直接证据
- 光行差会把 90° 的光线压到 `cos θ' = −β`，β = 0.5 时就是 120° 方向

## Data Provenance

| 数据 | 来源 | 许可 |
|---|---|---|
| 正射影像 49 张瓦片 (`data/tiles/*.jpg`) | 国土地理院（GSI Japan）`seamlessphoto`，z=18 | 国土地理院コンテンツ利用規約（须标注出典） |
| 建筑轮廓 (`data/osm_buildings.json`) | OpenStreetMap，Overpass API，bbox 35.656–35.663 N / 139.696–139.705 E | ODbL 1.0 |
| 道路中心线 (`data/osm_roads.json`) | OpenStreetMap，Overpass API，同一 bbox | ODbL 1.0 |
| `three.js` r169 | <https://threejs.org> | MIT |
| 其余源码 | 本项目 | MIT，见 `LICENSE` |

抓取脚本是 `tools/fetch_data.mjs` 与 `tools/fetch_roads.mjs`，它们写的 `data/meta.json` 里记录了瓦片清单与 OSM 抓取时间戳（`osmTimestamp`）。

**OpenStreetMap 的必需署名文本**（ODbL 要求，页面上也必须可见）：

> © OpenStreetMap contributors
>
> Data © OpenStreetMap contributors, available under the Open Database License (ODbL).
> See <https://www.openstreetmap.org/copyright> for the full terms.

正射影像的必需出典：

> 出典：国土地理院（全国最新写真 / シームレスフォト）

## Run Locally

不需要 `npm install`——仓库里没有任何依赖，`three.js` 已经 vendor 在 `vendor/three.module.js`。

```bash
npm run serve          # 等价于 node tools/serve.mjs
npm run serve 9000     # 或者 node tools/serve.mjs 9000 换个端口
```

然后打开 <http://127.0.0.1:8123/>。

这个服务器是 `tools/serve.mjs`，一个约 190 行的零依赖静态服务器：正确的 MIME（html/js/mjs/css/jpg/png/json/svg/ico/glb 等）、目录索引回落到 `index.html`、`Cache-Control: no-store`（永不缓存）、只监听 `127.0.0.1`、拒绝目录穿越（`..`、编码 `%2e%2e`、反斜杠变体、NUL 字节一律 403/400）。

**为什么不能直接双击 `index.html`？** 因为 `file://` 下 ES module 和 `fetch()` 都会被 CORS 拦死。必须走一个 http 源。

## Tests

```bash
npm test        # 等价于 node --test
```

用 Node 内置的 `node:test`，零依赖、零安装。当前 **57 条测试全绿**，覆盖：

- `tests/physics.test.mjs` — γ 的已知值与单调性、多普勒的 √3 与 1/√3、前后向蓝移/红移、横向多普勒、光行差端点与可逆性、长度收缩与时间膨胀、D³ 集束、黑体色与可见光谱的取值域。
- `tests/geo.test.mjs` — 墨卡托变换与逆变换（1e-9 内互逆）、`makeProjector` 的中心归零、111 m / 0.001° 纬度、90.5 m / 0.001° 经度、瓦片拼缝无裂纹。

Node 版本：**v20.11+ / v24**。（不要用 `node --test tests/` 这种"目录位置参数"的写法——Node 22+ 会把它当成模块入口而不是目录去扫描，直接报 `MODULE_NOT_FOUND`。所以 `npm test` 用的是不带参数的 `node --test`。）

## Deploying to Pages

`.github/workflows/pages.yml` 在每次 push 到 `main` 或手动 `workflow_dispatch` 时，把**仓库根目录**原样上传成 Pages 构件：

- `actions/configure-pages` → `actions/upload-pages-artifact`（`path: '.'`）→ `actions/deploy-pages`
- 权限只要三样：`contents: read`、`pages: write`、`id-token: write`
- 并发组 `pages`，`cancel-in-progress: false`

仓库设置里把 **Settings → Pages → Build and deployment → Source** 选成 **GitHub Actions**，否则推送上去也不会发布。

**关于 `.nojekyll`：** 这条 workflow 走的是 artifact 路线，**完全不会跑 Jekyll**，所以 `.nojekyll` 在技术上是多余的。但仓库根目录还是放了一个空的 `.nojekyll` 作为保险：万一哪天把 Pages 改回 "Deploy from a branch" 的旧模式，Jekyll 会静默吞掉所有以下划线开头的路径，而这个文件恰好能挡住那个坑。它只有 0 字节，不影响 artifact 上传。

## Browser Support

| 浏览器 | 状态 | 备注 |
|---|---|---|
| Chrome / Edge 110+ | ✅ 推荐 | |
| Firefox 110+ | ✅ | |
| Safari 16.4+ | ✅ | |
| 移动端 Chrome / Safari | ⚠️ 能跑，但很吃力 | 见性能说明 |
| 禁用了 WebGL 的环境 | ❌ | 没有 2D 回退 |

依赖 ES module、import maps、WebGL2。没有 polyfill，没有降级渲染路径。

## Performance Notes

- 场景里约 **1000+ 栋建筑**挤出成单一合并几何体，整块地面是一张 49 瓦片拼成的 `CanvasTexture`（约 1792×1792），车辆是 260 个实例的 `InstancedMesh`，所以 draw call 很少。
- 相对论后处理是**每帧一次全屏 pass**：一个 render target + 一个 fragment shader。这是主要的 GPU 开销，分辨率越高越明显。
- `quality: 'high'` 时 pixelRatio 上限是 2，`'low'` 时是 1。集成显卡或高分屏掉帧，第一件事就是切 `low`。
- 后处理里 `D³` 被 `clamp(beam, 0, 8)` 截断，这是刻意的能量妥协——不截断的话 β→0.999 时正前方会直接烧成纯白。

## Known Limitations

诚实的清单，不是免责声明：

1. **不是逐光线追踪，但也不是屏幕空间扭曲。** 场景先渲染成一张 4096×2048 的等距圆柱全景（6 个 90° 视角拼合），然后每个屏幕像素按精确的逆洛伦兹变换去采样这张全景。这一点是关键：光行差会把**屏幕视野之外**的世界搬进画面，上一版用屏幕后处理做不到，所以高 β 下必然糊。代价是遮挡关系取自全景（相机在街心，没有自遮挡问题），且全景本身是静止的一帧。
2. **特雷尔转动是近似。** 真正的 Terrell–Penrose 效应来自"同时刻采样"与有限光速的组合，这里用绕视轴的旋转去模仿，近距离大 β 时会明显不对。
3. **长度收缩是单轴缩放。** 整块地面和所有建筑一起沿运动轴被压扁——包括那些本不该随之收缩的东西。物理上更正确的做法是逐物体做洛伦兹变换。
4. **建筑高度是估算的。** OSM 里有 `height` 或 `building:levels` 就用；没有的话，`tools/fetch_data.mjs` 按 `id` 做哈希在 8–30 m 之间编一个。这些轮廓也没有屋顶形状，全是平屋顶。
5. **影像与矢量数据不同源、不同期。** 正射影像是 GSI 的历史航拍成果，OSM 是抓取那一刻的编辑状态，两者在建筑边缘不会严丝合缝。
6. **车辆是程序化生成的。** 260 辆车沿真实路网跑，但数量、车速、方向都和现实无关。
7. **光速滑块的下限是 1 m/s。** 再低的话车辆的光行时间延迟会绕回起点，画面失去意义。
8. **没有 WebGL1 回退，也没有 2D 画布方案。** 老机器直接白屏（会显示加载失败提示）。
9. **数据不会自动更新。** `data/` 是某个时点的快照，除非重跑 `tools/fetch_data.mjs`。
10. **没有移动端手势适配。** 桌面鼠标/键盘优先，触屏体验未针对小屏验证。
11. **集束（增亮）只做了定性处理。** 物理上是 D³（单频）或 D⁴（玻尔兹曼），β=0.9 时前向 D≈2.3，D³≈12；直接乘会把画面烧成一片白，几何全丢。着色器用的是 D^0.55 并夹在 0.35–2.2，保留「前方亮、后方暗」的方向性，但幅度不是精确值。这一点 Ute Kraus 与 Corvin Zahn 在他们的 Tübingen 模拟里也明确说明过：没有真实材质光谱，亮度变化只能定性示意。

## NOTICE

代码用 **MIT**，见 [`LICENSE`](LICENSE)。**但 MIT 只覆盖源码**，不覆盖 `data/` 与 `vendor/` 里的东西：

### 国土地理院（GSI Japan）正射影像

`data/tiles/*.jpg` 来自国土地理院「全国最新写真（シームレスフォト）」タイル，按 **国土地理院コンテンツ利用規約** 使用，必须标注出典：

> 出典：国土地理院

商业使用、再发布、加工前请自行阅读现行条款：<https://www.gsi.go.jp/kikakuchousei/kikakuchousei40182.html>

### OpenStreetMap

`data/osm_buildings.json` 与 `data/osm_roads.json` 派生自 OpenStreetMap，版权归 **© OpenStreetMap contributors**，以 **Open Database License (ODbL) 1.0** 授权。

> Data © OpenStreetMap contributors, available under the Open Database License (ODbL).
> <https://www.openstreetmap.org/copyright>

如果你再分发这些派生数据（包括把它做成可下载的数据集），ODbL 的 share-alike 义务会跟上来——请自己确认，不要假定 MIT 能兜住。

### three.js

`vendor/three.module.js` 是 three.js r169，**MIT** 授权，版权归 three.js authors。

---

以 MIT 授权，2026，foximiao。
