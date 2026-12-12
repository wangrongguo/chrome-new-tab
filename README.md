# 智能截图 · Chrome 新标签页 + 全网页截屏

一个 Chrome MV3 扩展，同时干两件事：接管新标签页（时钟、便签、日历、天气、节假日、热榜），以及把整个网页截成一张长图保存为 PNG 或 PDF。

原生 JS + ES Module，**没有构建步骤**，改完代码在 `chrome://extensions` 点一下重新加载即可。

---

## 功能

### 一、新标签页（`chrome_url_overrides.newtab`）

| 模块 | 说明 |
|---|---|
| 时钟与日期 | 24 小时制，每秒刷新 |
| 便签 | 添加 / 勾选完成 / 删除，支持标题、正文、提醒时间；超过 3 条折叠，可展开 |
| 日历 | 公历 + 农历 + 节气 + 法定节假日；月切换、年份/月份下拉、"今天"定位；点日期看详情，可在日期上挂便签 |
| 节假日倒计时 | 卡片按剩余天数排序，自动更新 |
| 天气 | 今明两天温度、湿度、风向风力；按天气切换卡片图标，并在背景播放下雨 / 下雪 / 星空 / 晴天效果 |
| 热榜 | 微博、百度、B 站、抖音、少数派、历史上的今天，六个标签页 |
| 主题 | 亮色 / 暗色，随机背景色 |
| 自定义 | 昵称、导航网站、节假日、调休表都能在页内编辑并直接写回插件根目录的 JSON |

### 二、全网页截屏

三种触发方式：

- 快捷键 **⌘⇧S**（Windows / Linux 为 `Ctrl+Shift+S`）
- 点工具栏图标
- 页面右键菜单：**截取整个网页** / **截取可见区域**

整页截图走 `chrome.debugger` 的 DevTools 协议，等价于 DevTools 命令菜单（⌘⇧P）里的
**Capture full size screenshot**：把视口一次性撑到整页高度再抓一张图，不滚动、不拼接，
固定页头只出现一次，也没有 `captureVisibleTab` 的频率限制。截完以后视口会还原。

不是所有页面都能这么抓，遇到以下情况会自动退回「滚动分屏 + Canvas 拼接」：

- 页面布局跟着视口高度变（`100vh` 区块）——撑高视口会把版式拉长，检测到就放弃这条路
- DevTools 已经占用了调试端口，`chrome.debugger` 无法 attach
- 其它 attach 失败的情况

截完弹出预览，可保存为 **PNG**（原图直出，不经 Canvas 二次编码）或 **PDF**（内置生成器按 A4 版心分页，不依赖第三方库）。`chrome://`、扩展页、应用商店等页面会直接跳过。

### 三、任意网页右下角的桌面时钟

- 整秒对齐刷新，显示 `HH:MM:SS`
- 拖动表盘移动，左下角手柄缩放（14–96px）
- 位置和字号全局记忆；**显示/隐藏按站点独立记忆**，互不影响
- 默认不显示，从自动刷新面板里的"显示时间"按钮或右键菜单开启
- Shadow DOM 隔离，不会和宿主页面样式打架

---

## 安装

1. 打开 `chrome://extensions`
2. 右上角开启「开发者模式」
3. 「加载已解压的扩展程序」→ 选中本仓库根目录
4. 新开标签页即可

需要 **Chrome 102+**。更新后若行为没变化，回扩展页点一次刷新图标。

---

## 权限说明

| 权限 | 用途 |
|---|---|
| `storage` | 便签、主题、时钟位置等本地数据 |
| `activeTab` + `scripting` | 点图标 / 快捷键 / 右键菜单时才注入截屏与时钟脚本 |
| `contextMenus` | 右键菜单三项 |
| `debugger` | 整页截图走 DevTools 协议（`Page.captureScreenshot`）。只在截图那一下 attach，抓完立即 detach；期间 Chrome 顶部会短暂出现"正在调试此浏览器"提示条 |
| `host_permissions`（4 个域名） | 天气与热榜接口，见下 |

`content_scripts` 常驻 `content-screenshot.js`、`content-autorefresh.js`、`content-clock.js`（匹配 `<all_urls>`，因此安装时仍会提示"读取和更改所有网站数据"）。截屏脚本自身有 `__screenshotExtInjected` 防重复注入守卫，与 background 的按需注入不冲突。

---

## 目录结构

```
demo008/
├── manifest.json             # MV3 配置
├── index.html                # 新标签页（含内联 SVG 图标 sprite）
├── index.json                # 昵称 + 导航网站
├── holidays.json             # 自定义节日
├── holiday-work.json         # 调休（班/休）
├── css/
│   ├── style.css             # 全局样式 + 主题/语义 token
│   ├── calendar.css          # 日历
│   └── news.css              # 资讯面板
├── js/
│   ├── background.js         # Service Worker：截屏路由、快捷键、右键菜单
│   ├── main.js               # 新标签页入口
│   ├── calendar.js           # 日历渲染
│   ├── holidays.js           # 节气（天文计算）+ 农历节日 + 法定节假日
│   ├── data-sources.js       # 天气 / 热榜取数与缓存
│   ├── notes-store.js        # 便签存储（chrome.storage.local）
│   ├── confirm-dialog.js     # 确认弹窗
│   ├── content-clock.js      # 网页右下角时钟（按需注入）
│   ├── content-screenshot.js # 整页截屏 + PNG/PDF 导出（按需注入）
│   └── content-autorefresh.js# 自动刷新面板
├── lib/chinese-lunar.min.js  # 农历转换（第三方）
├── images/                   # 图标、头像、互动表情
├── tests/                    # node --test 自检脚本（不参与扩展运行）
└── package.json              # 仅供测试（type: module + npm test）
```

---

## 数据源

| 数据 | 主 | 降级 |
|---|---|---|
| 天气 | `api.qweather.com` | `devapi.qweather.com` |
| 热榜 | `uapis.cn/api/v1/misc/hotboard` | `api.codelife.cc`（仅微博、抖音） |

拿不到数据时不会把卡片藏起来：先读缓存，再显示占位并可点击重试，网络恢复（`online` 事件）或 60 秒后自动重试。

节气不用偏移表，直接按太阳视黄经算（NOAA 低精度公式 + 二分求根，按 UTC+8 取日），2026 年 24 个节气与香港天文台数据逐项一致。

---

## 开发

- 无构建：源码即产物，改完刷新扩展即可
- 无依赖：没有 `node_modules`，不需要 `npm install`（`package.json` 只为跑测试而存在）
- 调试：新标签页用 DevTools 直接调；Service Worker 在 `chrome://extensions` 点「Service Worker」打开控制台

改完记得回 `chrome://extensions` 重新加载，否则改动不生效。

### 测试

```bash
node --test        # 或 npm test，无依赖
```

`tests/holidays.test.mjs` 用农历库的另一条路径 `solarToLunar()` 逐日反查当真值，
与被测的 `lunarToSolar()` 路线互为校验，覆盖：农历节日 2024–2032 全量、
自定义农历生日（含"一年两次"与"本年无"）、撞日优先级、24 节气、倒计时排序。

---

## 更新日志

### v2.0.1（2026-12-12）

- **修复整页截图偶发退回滚动拼接**：页面侧只拿到 `The message port closed before a response was received.`
  （service worker 被回收/重启时，消息通道在响应送达前就关了）。这类失败与页面无关，
  现在自动重试一次原生截图，重试成功就不再提示、不再退回拼接
- 原生截图请求加了 30s 超时，通道丢失不会再让流程挂住；`chrome.debugger` 截图期间给
  worker 保活，并在 attach 失败时先清掉上一次残留的调试会话再重试
- 消息监听改为只回一次响应，且响应异常不会冒到监听层

### v2.0（2026-12-12）

- **整页截图改走 DevTools 协议**：`chrome.debugger` + `Page.captureScreenshot`，等价 DevTools
  命令菜单的 Capture full size screenshot，一次成图，不再滚动拼接
- 踩坑记录：从 service worker 发同样的 CDP 请求时，Chrome 会退化成"逐视口截图平铺"
  （图里页头重复、每一屏都是第一屏）；给截图加 `clip` 也会触发同样的平铺。最终采用
  「Emulation 撑满视口 + 普通截图」，并复查页面高度，发现版式随视口变化就放弃、
  退回滚动拼接
- 修按钮勾选相关的两处老问题：便签复选框统一成日历那套 `label + .checkmark` 样式；
  日历里勾选要连点两次（事件冒泡又开了一层详情弹窗）
- PNG 保存改成原图直出（不做 Canvas 二次编码）；PDF 改按 A4 版心切页，不再等分
- 权限新增 `debugger`，版本 1.9 → 2.0

### v1.9（2026-12-07）

- **修复农历节日错位**：`holidays.js` 把公历年直接当农历年用，而农历十一月/十二月的节日会落到下一个公历年，导致每年腊八都错（2027 年显示在 1/4，实际是 1/15；2026 年显示 1/15，实际 1/26）。改为同时试 `lunarYear-1` 与 `lunarYear` 并按公历年过滤，一个公历年里出现两次同一个月日（如 2026 年十一月十四 = 1/2 与 12/22）也能都标出来
- **撞日优先级与注释对齐**：同一天有多个名字时按「自定义 > 法定 > 农历 > 节气」取首个，2031-10-01 显示国庆而不是中秋，2033-06-01 显示儿童节而不是端午
- 新增 `tests/holidays.test.mjs`，用 `node --test` 跑，覆盖农历节日（2024–2032 全量对照穷举真值）、自定义生日、撞日优先级、节气数量与日期、倒计时

### v1.8（2026-12-07）

- **去掉 Font Awesome**：18 个图标改为内联 SVG sprite（路径取自 FA6 Solid），删掉 `css/all.min.css`（88 KB）与 `webfonts/`（424 KB），图标不再随字体加载闪烁
- **CSS 变量化**：补齐语义 token（表面 / 文字 / 遮罩 / 阴影 / 语义色 / 天气效果配色），`style.css` 里字面色值从 68 处降到只剩装饰性渐变
- **拍平 CSS 嵌套**：`minChrome 102` 不支持 CSS 嵌套（需 120+），`.schedule-item` 与 `.delete-note-btn` 两处嵌套已改为普通选择器
- 清理：`code-analysis.html`、`lib/chinese-lunar.js`（自写版，实际用的是 `.min.js`）、`images/001-003.png`、空的 `generated-images/`
- 追踪体积 **1846 KB → 803 KB**（−1043 KB，−56%）
- README 重写，按实际功能与结构描述

### v1.7（2026-12-07）

- 便签迁到 `chrome.storage.local`，稳定 id，首次读取自动迁移旧 `localStorage.notes`
- 节气统一走天文计算，`calendar.js` 整文件重写，优先级：自定义 > 法定 > 农历 > 节气
- `content_scripts` 只保留自动刷新与时钟，截屏走 `activeTab` 按需注入
- `host_permissions` 收窄到 4 个 API 域名

### v1.6（2026-12-07）

- 热榜换源（原接口 502）：`uapis.cn` 为主，`codelife.cc` 兜底
- 天气修复 Key 字段读取 bug，失败不再永久隐藏卡片
- 热榜 HTML 加转义与链接校验

### v1.5

- 基线版本：新标签页 + 全网页截屏 + 网页右下角时钟

---

## 版权

- 代码：MIT，见 [LICENSE](LICENSE)
- 图标：路径来自 [Font Awesome Free 6.0.0](https://fontawesome.com)（Icons: CC BY 4.0），已内联为 SVG，署名见 `index.html` 内 sprite 注释
- 农历库：`lib/chinese-lunar.min.js` 来自 `chinese-lunar@0.1.4`，遵循其原许可
