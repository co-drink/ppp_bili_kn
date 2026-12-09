# ppp_bili_kn

**哔哩哔哩·知识区的生产媒体源，同时是全站第一个「媒体源制作向导」示例仓** —— 教你把任意站点解析成一份「媒体源原始地址」，而本仓自身就是可运行、在生产使用的例子。

**媒体源原始地址（订阅它，不订阅别的）：**

```
https://cdn.jsdelivr.net/gh/co-drink/ppp_bili_kn@main/manifest.json
```

> **定义**：**媒体源原始地址 = 指向一份清单文档的 https 绝对地址**。L1 档的清单就是 `manifest.json`（一份静态 JSON，里面登记插件文件的相对路径与元数据）；L0 档则是一份自包含的静态 JSON。客户端解析原始地址 → 拉清单 → 按 `url` 拉插件 → 导入为一个源。
>
> **回退镜像**（jsDelivr 缓存未刷新或不可达时才用，`ppp://` 深链不使用）：
> ```
> https://raw.githubusercontent.com/co-drink/ppp_bili_kn/main/manifest.json
> ```
> 该地址已登记在清单 `mirrors` 字段里，与主地址指向同一份文档。

本源内容只取 bilibili **知识区**（`https://www.bilibili.com/c/knowledge`，rid=36，排行榜 API 实测 94 条），免登录、无 Cookie、无搜索；播放为免登录 720P 单段 MP4。

## 一键提示词（复制给 AI Agent）

```text
角色与目标
你是一个 PPP 媒体源工程师。目标：把下面这个站点做成一个真实可用的 PPP 媒体源，交付一个可被客户端直接导入的 git 仓库。
站点 URL：<把想解析的站点 URL 贴在这里>

必做流程（按顺序，不许跳步）
1. 探上游：先找列表 API（分页/游标、每页条数、排序参数），再找详情 API，最后找播放地址 API。
   用真实 HTTP 请求拿真实响应（带站点要求的 UA / Referer 等头），逐字段记录：请求行、必需头、响应 JSON 路径。
   禁止猜字段名；字段拿不到就换端点重探，直到拿到能用的真实字段。
2. 存 fixtures 快照：把列表 / 详情 / 播放三个接口的真实响应原样存进 fixtures/*.json，后续离线测试只读这些快照。
3. 写插件：src/<name>/core.js，结构固定为两段 ——
   export const meta = { id, name, version, protocol, kind, mature, defaultHeaders, description };
   export default hg => ({ home?, feed?, catalog?, search?, detail?, media?, ... });
   能力面只声明你真能实现的；每个能力函数接收 (params, ctx)，用 hg.http.fetch 发请求、hg.PluginError 抛错。
4. 构建：把 src/<name>/core.js 与其依赖的共享代码在构建期拼接成单文件产物 <name>-source.js（产物就是发布物）。
5. 离线测试：node --test，用 mock 宿主（形状按宿主 API 构造）+ fixtures 快照，全程不联网。
6. 真实链路 e2e：用真实 Runtime 加载本源，跑 列表 → 详情 → 播放 → 对播放地址发 Range 请求，全绿才算过。
7. 交付：commit（不要 push 之外的远程改动），README 写清媒体源原始地址、能力表、已知限制。

硬约束（逐条写死，违反任何一条即视为不合格）
① 产物必须是单文件，零 import / 零 require：共享代码在构建期拼进产物，运行时不依赖任何模块解析。
② 插件里 export const meta 的 id / version 必须与清单 plugins[] 里的 id / version 逐字一致（不一致 = 导入静默失败，最难查）。
③ 清单禁止写 pppVersion 字段（规范与 runtime 门禁冲突，省略是唯一合法写法）。
④ 重活源（列表慢、详情慢、播放接口慢）必须在清单里给 "timeout": {"detail":15000,"media":15000} —— 宿主默认媒体预算只有 5s，不给就会被提前掐断。
⑤ 声明了 catalog 就必须实现 categoryId 的缺省分支 'all'：宿主会把未传的 categoryId 写死成 'all'，你不实现就 → 反复失败 → 熔断 → 页面只显示 UPSTREAM_ERROR · 0ms。
⑥ 只有单一列表的源也要提供 catalog（哪怕只给一条 {id:'all'}），否则站点会报「没有支持 catalog 的源」。
⑦ 播放地址绝不缓存（带签名/时效），每次现取；可缓存的只有列表快照，TTL ≤ 600s。
⑧ 错误码按上游状态映射：404→NOT_FOUND、401/403→AUTH_REQUIRED、412/429→RATE_LIMITED、签名失效家族→CONTENT_LOCKED、结构变更→UPSTREAM_CHANGED；CANCELLED / TIMEOUT 原样上抛，不吞不改。
⑨ e2e 必须验到分片：master 200 → variant 200 → 首分片 206 且字节数 > 0；并且只能断言不变式（条数、档位数是上游良心，会漂），连跑 3 遍全绿才算过。
⑩ 上游有 A/B 双变体、末页 404 页带垃圾数据这类坑时，靠「形态判据 + 重取」处理，不要把易变的值写死。

成品验收清单
- 仓库文件树：manifest.json / <name>-source.js / package.json / fixtures/ / scripts/ / README.md / CI 配置
- 四道门全部通过：
  1) 构建幂等：连续构建两次产物一致（有 --check 就跑 npm run build -- --check）
  2) 离线测试全绿：node --test（mock 宿主 + fixtures，不联网）
  3) 清单 schema 校验：node scripts/validate-manifest.mjs（含 meta 与清单 id/version 一致性）
  4) 真实 e2e：node scripts/e2e-runtime.mjs，含分片 206，且连跑 3 遍全绿

变体覆盖（本示例是「单分区」写法）
- 多分区：分区表里写多项 {id, rid, label}，HOME_SECTION_IDS 挂多项，home.getSections 串行逐区拉取并留间隔，单区失败只跳过该区、不拖垮整体。
- 多源合并：一个清单 plugins[] 里放多个插件条目（各自独立的 id / url / version），id 必须互不相同，peerId 由 id 派生，撞车会串源。
```

把提示词整段复制给 Agent，连同你想解析的站点 URL 一起发它。

## 本仓就是示例

这份源**实际在生产使用**，订阅地址就是上面那条媒体源原始地址（jsDelivr 主地址，raw 镜像登记在清单 `mirrors` 里）。仓内每个文件的职责：

| 文件 | 职责 |
| --- | --- |
| `manifest.json` | 清单（L1）：`plugins[0].id = kn.bilibili.vod`、`meta.mature:false`、`mirrors` 指向 raw 镜像；**不写 `pppVersion`**。id/version 与插件 `meta` 必须逐字一致 |
| `bilibili-source.js` | 插件产物：单文件、零 `import`/`require`。`export const meta` + `export default hg => ({home, catalog, media})`；分区表只留知识区（rid=36，label「知识」），实现列表 / 详情 / 免登录 720P MP4 播放 |
| `package.json` | 四道门的入口：`npm test`（离线测试）、`npm run smoke`（真实冒烟）、`npm run e2e`（真实 Runtime 全链路）、`npm run validate`（清单 schema + meta 一致性） |
| `.github/workflows/ci.yml` | CI：push/PR 跑 `node --test`（主门）；`smoke` 为独立可选 job，允许失败、不阻塞 |
| `fixtures/` | 上游真实响应快照（`ranking.json` / `view.json` / `playurl-mp4.json`），离线测试只读这些，绝不联网 |
| `scripts/` | `smoke.mjs`（view → playurl → Range 206）、`e2e-runtime.mjs`（preview → import → home → detail → playback → Range 206）、`validate-manifest.mjs`（ajv schema + meta id/version 逐字比对） |
| `README.md` | 本文：媒体源原始地址定义 + 一键提示词 + 制作向导 + 已知限制 |

## 制作向导（人工阅读版）

**① 先探上游**
- 拿真实请求，别猜字段：列表 / 详情 / 播放三个接口各自的真实请求行、必需头（UA、Referer）、响应字段路径，逐个 curl 验证后再写代码。
- 顺序是：先找列表 API（有分页就记清游标与末页形态），再找详情 API，最后找播放地址 API（签名、时效、分段、清晰度参数）。
- 探到的真实响应原样存进 `fixtures/`，这是后面离线测试的地基。

**② 定能力面**
- `home` / `listSection` / `detail` / `media` / `catalog` / `search` —— 哪些真能做就声明哪些，不要编。
- 单一列表也要给 catalog（一条 `{id:'all'}`），并且 `categoryId` 缺省分支必须落在 `'all'` 上（宿主会写死它，缺失 → 熔断 → `UPSTREAM_ERROR · 0ms`）。
- 播放地址每次现取、绝不缓存；只缓存列表快照（TTL ≤600s）。

**③ 写成清单 + 单文件插件**
- 清单字段最小集：`name` / `description` / `meta.mature` / `mirrors` / `plugins[{id,name,version,description,url,protocol,contentType,priority,viewTtlSec}]`；**禁写 `pppVersion`**；重活源加 `"timeout": {"detail":15000,"media":15000}`。
- 插件是单文件产物、零 `import`/`require`；`meta.id` / `meta.version` 与清单 `plugins[]` **逐字一致**。
- 错误码按上游状态映射（404→`NOT_FOUND`、401/403→`AUTH_REQUIRED`、412/429→`RATE_LIMITED`、签名失效→`CONTENT_LOCKED`、结构变更→`UPSTREAM_CHANGED`）；`CANCELLED`/`TIMEOUT` 原样上抛。

**④ 验收（四道门，仓内命令）**
```bash
npm test                        # 门1/2：离线测试（mock 宿主 + fixtures，零联网）
npm run validate                # 门3：清单 schema 校验 + meta 与清单 id/version 逐字比对
npm run e2e                     # 门4：真实链路 → 分片 206；连跑 3 遍全绿才算过
npm run smoke                   # 附加：真实 view → playurl → Range 206 冒烟
```
- 断言只写不变式（≥1 条、单段 MP4、206 且字节>0），**不要写死上游条数/档位数** —— 那是上游的良心，会漂。
- e2e 必须验到分片：master 200 → variant 200 → 首分片 206 且字节 > 0。

## 已知限制

- **只有知识区**：内容仅取 `rid=36` 排行榜（实测 94 条、上游无分页，`next` 恒为 `null`），不做全站、不做其余 14 个分区。
- **免登录 720P**：`playurl` 用 `fnval=0` 取单条 MP4，免登录最高 720P；1080P/4K/HDR/杜比需登录，不支持。按上游实际返回的 `quality` 标注，不谎报。
- **无搜索**：上游 `search/type` 对免登录请求返回 412 反爬，本源不提供 `search` 能力；也不提供评论、登录态。
- **播放地址有时效**：CDN 地址带签名，约 1–2 小时过期，插件每次现取、从不缓存；请求必须带 `Referer: https://www.bilibili.com/` 与浏览器 UA，否则可能 403。
- **反爬**：缺 `User-Agent` 会回 `-352`（映射 `RATE_LIMITED`），带外站 `Origin` 会拿到 HTML 反爬页；浏览器内核客户端必须经同源代理转发。请勿高频轮询。
- **多段 MP4 不支持**：极少数视频 `durl` 被拆成多段，明确返回 `UPSTREAM_CHANGED`，不会只播首段。

## 版权与使用声明

- 本项目是**非官方**的接口适配层，与哔哩哔哩（上海幻电信息科技有限公司）无任何关联。
- 插件不下载、不转存、不转码、不分发任何视频内容；所有标题、封面、播放地址均实时来自哔哩哔哩公开 Web 接口，版权归原作者及哔哩哔哩所有。
- 请遵守[哔哩哔哩用户协议](https://www.bilibili.com/protocol/)及相关法律法规，仅用于个人学习、研究与自用播放；不得用于商业用途、批量抓取或绕过付费/登录/地区限制。

## License

代码以 MIT 许可发布（如仓库根目录未附 LICENSE，以本条声明为准）。视频内容不适用此许可。

## 源级统计（`stats`，规范 §5.15）

- **日更**：知识分区（rid 36）最近 24h 发布的视频数，`newlist` 按 `pubdate` 过滤，最多翻 3 页（预算 ≤3 次上游请求）；
  翻到上限仍全是 24h 内 ⇒ 只算**下界**，`confidence.dailyNew = estimate`；
- **总量**：`newlist` 的 `page.count` 上游恒为 0（实测）⇒ `items: null`，不编；
- 站点（`ppp_site`）通过 `ppp_src` 每日侧车 `stats/index.json` 消费，**不写进清单**（清单 `sha256` 会变，导入地址就失效）。
