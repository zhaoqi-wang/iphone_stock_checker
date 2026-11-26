# iPhone 18 Pro / Pro Max & iPhone Duo 关东圈 Apple Store 库存监控

实时监控日本 Apple 官网直营店（Apple Store）自提库存，一旦有货立即在浏览器、macOS 桌面或 IM（Bark / Discord / Slack / 飞书 / ntfy）发出提醒。支持全部 **40 款** SKU（iPhone Duo、iPhone 18 Pro、iPhone 18 Pro Max 全容量全配色），并在面板里自由勾选要监控的机型。

## 监控范围

**机型（40 款，Apple 日本官网在售全量）**

### iPhone Duo（7.6″，8 款）

| 容量 | 白色（スターホワイト） | 蓝色（ナイトスカイ） | 价格 |
| --- | --- | --- | --- |
| 256GB | MK244J/A | MK254J/A | ¥364,800 |
| 512GB | MK264J/A | MK274J/A | ¥399,800 |
| 1TB | MK284J/A | MK294J/A | ¥469,800 |
| 2TB | MK2A4J/A | MK2C4J/A | ¥574,800 |

### iPhone 18 Pro（6.3″，16 款）

| 容量 | 酒红色（バーガンディ） | 冰川蓝（グレイシャー） | 银色（シルバー） | 黑色（ブラック） | 价格 |
| --- | --- | --- | --- | --- | --- |
| 256GB | MJR74J/A | MJR84J/A | MJR64J/A | MJR54J/A | ¥219,800 |
| 512GB | MJRD4J/A | MJRE4J/A | MJRC4J/A | MJR94J/A | ¥254,800 |
| 1TB | MJRH4J/A | MJRJ4J/A | MJRG4J/A | MJRF4J/A | ¥324,800 |
| 2TB | MJRM4J/A | MJRN4J/A | MJRL4J/A | MJRK4J/A | ¥429,800 |

### iPhone 18 Pro Max（6.9″，16 款）

| 容量 | 酒红色（バーガンディ） | 冰川蓝（グレイシャー） | 银色（シルバー） | 黑色（ブラック） | 价格 |
| --- | --- | --- | --- | --- | --- |
| 256GB | MJX74J/A | MJX84J/A | MJX64J/A | MJX54J/A | ¥239,800 |
| 512GB | MJXC4J/A | MJXD4J/A | MJXA4J/A | MJX94J/A | ¥274,800 |
| 1TB | MJXG4J/A | MJXH4J/A | MJXF4J/A | MJXE4J/A | ¥344,800 |
| 2TB | MJXL4J/A | MJXM4J/A | MJXK4J/A | MJXJ4J/A | ¥449,800 |

**默认监控机型**：`MK264J/A` + `MK274J/A`（iPhone Duo 512GB 两色）。可在面板的「监控机型」中任意增减，服务端会自动分批请求（详见下文「20 款分批请求」）。

**门店（关东圈 6 家）**

| 门店号 | 门店 | 都道府县 | 位置 |
| --- | --- | --- | --- |
| `R718` | Apple 丸の内 | 東京都 | 千代田区丸の内 2-5-2 |
| `R079` | Apple 銀座 | 東京都 | 中央区銀座 3-5-12 |
| `R224` | Apple 表参道 | 東京都 | 渋谷区神宮前 4-2-13 |
| `R128` | Apple 新宿 | 東京都 | 新宿区新宿 3-30-13 |
| `R119` | Apple 渋谷 | 東京都 | 渋谷区神南 1-20-9 |
| `R710` | Apple 川崎 | 神奈川県 | 川崎市幸区堀川町 72-1 ラゾーナ川崎プラザ |

监控范围为**关东圈（関東圏）**：東京都、神奈川県、千葉県、埼玉県、茨城県、栃木県、群馬県。上述 6 家为当前关东圈全部直营店；若 Apple 在该区域新开门店，接口返回的数据会自动补充到列表末尾。

## 快速开始

需要 Node.js 18+（内置 `fetch`；本仓库在 Node 22/24 上验证）。无第三方运行时依赖。

```bash
npm start          # 启动服务，控制台会打印已选监控机型与门店清单
```

打开 <http://127.0.0.1:3000> 即可看到监控面板，打开 <http://127.0.0.1:3000/history> 可查看补货历史看板。

## 面板（Web UI）

- **机型选择器**：`iPhone Duo` / `iPhone 18 Pro` / `iPhone 18 Pro Max` 三个系列按系列、容量、颜色分组展示全部 40 款 × 关东圈 6 家门店的实时库存矩阵；勾选后立即生效（新增机型会自动触发一次刷新）。
- **状态卡片**：每轮请求数、下一次刷新倒计时、令牌预算、冷却状态一目了然。
- **通知设置**：轮询间隔、macOS 通知、Webhook（Bark / Discord / Slack / 飞书 / ntfy）均可热更新，写入 `.settings.local.json` 后跨重启保留。

### 20 款分批请求

Apple 的 `/jp/shop/retail/pickup-message` 接口在 `parts.N` 参数超过 **20** 个时会**静默截断**（后面的型号直接不返回）。因此：

- 服务端按 20 款一批顺序请求（`MAX_PARTS_PER_PICKUP_REQUEST = 20`），批间默认间隔 200ms，再按门店合并各批结果，门店顺序仍保持关东圈规范顺序。
- 监控 1–20 款 = 每轮 1 个请求；21–40 款 = 每轮 2 个请求，令牌桶按 `ceil(已选款数 / 20)` 扣费，并在余额不足时自动把下一轮推迟到令牌补足（2 个令牌 = 120 秒）。
- 配送 ETA 接口按 `MAX_PARTS_PER_DELIVERY_REQUEST = 40` 分批。

## 补货历史看板

`/history` 页面可视化每一次检测到的真实补货：门店、机型（含系列/容量）、入库时间、下架时间与在库时长（`durationApproximate` 标记为近似值的时长来自轮询间隔或重启造成的观测空档），并区分「真实补货」与「模拟补货」。

- 历史数据持久化在项目根目录的 `.restock-history.local.json`（原子写入、权限 `0600`、默认最多 2000 条、已在 `.gitignore` 中忽略）。
- 旧记录缺少 `series` / `capacity` 时会按部件号自动从机型目录补齐。
- 服务重启会从该文件恢复未结束的在库会话，避免重复提醒或把同一次在库过程拆成两条记录。
- 模拟补货记录仅用于验证提醒链路，可通过面板或 `POST /api/history/clear-simulated` 一键清空，不会影响真实的在库记录。
- SSE 订阅 `/api/stream` 时会额外收到 `event: history`，历史看板无需轮询即可实时更新。

```bash
npm test           # 运行 node:test 全部测试用例
```

## 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `3000` | HTTP 监听端口 |
| `HOST` | `127.0.0.1` | 监听地址；非回环地址会打印暴露警告 |
| `MAC_NOTIFY` | 关闭 | `1` / `true` / `yes` 时启用 macOS 原生通知（`osascript`） |
| `WEBHOOK_URL` | 空 | 补货 Webhook 地址，支持 Bark / Discord / Slack / 飞书 / ntfy 及通用 JSON |

示例：

```bash
PORT=3001 MAC_NOTIFY=1 WEBHOOK_URL='<YOUR_WEBHOOK_URL>' npm start
```

Webhook 出于 SSRF 防护默认拒绝本地/私有地址；面板中的设置项同样受此限制，且接口带 CSRF 与 Content-Type 校验。

> ⚠️ 请勿把真实的 Bark device key / Webhook token / `.settings.local.json` 提交到仓库或贴进 issue。`.settings.local.json`、`.env`、日志与历史文件均已在 `.gitignore` 中忽略，设置文件以 `0600` 权限写入，日志中的 Webhook 地址也会被掩码。

## 反 541 限流设计

Apple 在判定请求异常时返回非标准 HTTP `541`（偶尔 `429` / `403`），因此本项目采用三层防护：

1. **单请求批量查询** — `location=100-0005`（丸の内邮编）一次请求即可覆盖所选机型的全部 6 家门店（东京 5 店 + 川崎）；超过 20 款时按 20 款一批顺序请求并合并结果，避免按门店拆分请求。
2. **TokenBucket 令牌桶** — 容量 20，每 60 秒恢复 1 个令牌；每轮按 `ceil(已选款数 / 20)` 扣费（1–20 款 = 1 个令牌，21–40 款 = 2 个令牌），手动刷新也走同一预算。
3. **阶梯冷却（Cooldown Ladder）** — 命中 541 / 429 / 403 后依次冷却 `5m → 10m → 20m → 30m`；2 秒内的并发封禁（例如 541 紧跟一个 429）视为同一次突发、不重复升级；冷却结束后的首次成功（或 10 分钟无封禁）重置阶梯。

冷却期间面板会显示倒计时，监控循环自动跳过请求。

## 免费告警通道

| 通道 | 说明 |
| --- | --- |
| Web Audio | 页面内合成提示音，无需音频文件、无需授权 |
| 浏览器 Notification | 网页通知，首次需用户授权 |
| macOS 通知 | `MAC_NOTIFY=1` 经 `osascript` 推送，带 Glass 提示音 |
| Webhook | Bark、Discord、Slack、飞书（Lark）、ntfy 自动适配 payload；其他地址走通用 JSON |

## 目录结构

```
index.js            # 启动入口、优雅退出（Ctrl+C 立即断开 SSE 连接）
src/config.js       # 40 款机型 / 系列目录 / 门店 / 接口地址等静态配置
src/appleClient.js  # Apple 自提与配送接口客户端、分批请求、库存状态归一化
src/historyStore.js # 补货历史持久化、在库时长与模拟记录管理
src/rateLimiter.js  # TokenBucket 与 CooldownTracker
src/monitor.js      # 动态监控机型、轮询调度、补货事件、设置热更新
src/notifier.js     # macOS 通知、Webhook（含 SSRF 校验）
src/server.js       # HTTP / SSE 服务与安全中间层
public/             # 单页面监控面板 + 补货历史看板（HTML / CSS / 原生 JS）
test/               # node:test 测试套件
```
