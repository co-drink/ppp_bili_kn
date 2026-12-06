# ppp_bilibili

哔哩哔哩（bilibili）的 **PPP 插件源（HPP 架构衍生，`protocol: ppp`）**单文件插件：排行榜与分区浏览、视频详情、免登录 720P MP4 播放。

- 插件：`bilibili-source.js`（单文件 ES 模块，零 `import`）
- 清单：`manifest.json`
- 协议：PPP 规范 v0.2（"../ppp" 主仓的 `docs/PPP.spec.md`）/ `protocol: ppp`（PPP 原生模式，HPP 架构衍生，**仍需 HPP host API**）
- 不需要登录、不需要 Cookie、不读取 SESSDATA；**不提供搜索**（上游 `search/type` 对免登录请求返回 412 反爬）。

## 订阅

分发策略：**主地址是 jsDelivr，GitHub raw 只作镜像**。`manifest.json` 顶层的 `mirrors` 字段登记 raw 镜像（仅 1 条，绝对 https URL，同一份文档的等价内容）。

**主地址（jsDelivr）—— `ppp://` 深链只使用主地址：**

清单：

```
https://cdn.jsdelivr.net/gh/co-drink/ppp_bilibili@main/manifest.json
```

插件模块（清单里的 `url` 是相对路径，会按清单最终 URL 解析；也可直接引用）：

```
https://cdn.jsdelivr.net/gh/co-drink/ppp_bilibili@main/bilibili-source.js
```

**镜像（raw，仅作回退）—— CDN 缓存未刷新或 jsDelivr 不可达时才用，`ppp://` 深链不使用：**

```
https://raw.githubusercontent.com/co-drink/ppp_bilibili/main/manifest.json
```

> 用户源导入后默认不参与调度，需要在客户端中显式启用（PPP §2.4 / §7.2）。Android 本地导入请直接选择 `bilibili-source.js`。

## 能力

| 能力 | 方法 | 行为 |
| --- | --- | --- |
| `home` | `getSections` | **串行**请求 4 个分区（全站/动画/音乐/游戏）的 `ranking/v2`，分区间隔 160ms，每区 20 条；单区 `-352` 风控退避 400ms 重试 1 次，仍失败只跳过该区 |
| `home` | `listSection` | 返回指定分区完整榜单（100 条，`next: null`） |
| `catalog` | `getCategories` | **同步**返回 15 个分区的裸数组，每项 `sorts: [{id:'all', label:'排行'}]` |
| `catalog` | `list` | 返回该分区榜单 `{items, next:null, total}` |
| `media` | `getDetail` | `id` 为 BV 号；返回标题、封面、简介（`desc` 为 `-` 时省略）、UP 主、统计、分 P 列表 |
| `media` | `resolvePlayback` | `mediaId`=BV、`episodeId`=cid；`fnval=0` 取单条 MP4，`qn` 缺省 64，支持 32/64/80 |

未实现（也不打算实现）：`feed`、`search`、`comments`、`endpoints`。

### 播放地址

`resolvePlayback` 返回：

```json
{
  "streams": [{
    "url": "https://...mp4?...&deadline=...",
    "kind": "media",
    "format": "mp4",
    "codec": "h264",
    "label": "720P",
    "headers": {
      "Referer": "https://www.bilibili.com/",
      "User-Agent": "Mozilla/5.0 ..."
    }
  }],
  "durationSec": 213
}
```

地址直接来自 `x/player/playurl` 的真实响应，插件不做任何拼接、不伪造、不缓存。

## 限制（如实说明）

- **仅排行榜与分区**：没有首页推荐流、没有搜索、没有评论。排行榜固定 100 条且上游无分页，`next` 恒为 `null`。
- **免登录最高 720P**：`qn=80`（1080P）在未登录时通常仍回落到 720P 或更低；插件按上游实际返回的 `quality` 标注清晰度，不谎报。4K/HDR/杜比等需要登录，本插件不支持。
- **播放地址有时效**：CDN 地址带 `deadline`/`e` 签名，约 1–2 小时过期。插件每次都重新请求 `playurl`，从不把过期地址写入存储或长期缓存；过期后重新调用 `resolvePlayback` 即可。
- **必须带 Referer**：CDN 校验 `Referer: https://www.bilibili.com/` 与浏览器 UA。插件在 `meta.defaultHeaders` 和每条 stream 的 `headers` 中都显式带上；宿主/播放器忽略 stream headers 时可能 403。
- **av 号不支持**：`media.getDetail` / `resolvePlayback` 只接受 BV 号，`av<数字>` 返回 `INVALID_ARGUMENT`。
- **多段 MP4 不支持**：极少数视频的 `durl` 被拆成多段，需要拼接才能完整播放；插件明确返回 `UPSTREAM_CHANGED`，不会只播第一段。
- **反爬**：上游可能对高频请求返回 412/429，插件映射为 `RATE_LIMITED`；`ranking/v2` 的 `-352`（风控校验失败，实测为**缺 `User-Agent`**）同样映射为 `RATE_LIMITED`，消息提示风控。请勿高频轮询。
- **`-352` 真正根因（实测逐变体，推翻上一版「根路径 Referer 必触发」的结论）**：同一时间窗口内对 `ranking/v2` 逐变体实测——
  | 变体 | 结果 |
  | --- | --- |
  | 无 UA | `{"code":-352}` |
  | 只有 UA | `code 0` OK |
  | UA + `Referer: https://www.bilibili.com/` | `code 0` OK |
  | UA + `Referer: .../ranking/all/0/0/1` | `code 0` OK |
  | UA + `Origin: http://localhost:5173` + `Referer: http://localhost:5173/` | **HTML 反爬页（不是 JSON）** |

  ⇒ 真实规律：**缺 `User-Agent` → `-352`；带非 bilibili 的 `Origin` → 返回 HTML 反爬页**。根路径 Referer **无害、不是风控触发点**；榜单页 Referer 继续保留但**不是修复点**，只是覆盖掉客户端自动带来的外站 Referer。仍保留的对策是限流兜底：分区间隔 160ms 串行、`-352` 退避 400ms 只重试一次。
- **浏览器内核客户端的两个硬限制（所以浏览器必须经同源代理）**：① `fetch` 的 forbidden header 名单，页面脚本**无法**设置 `Referer` / `User-Agent`；② 跨源 `fetch` 会**自动**带 `Origin`，带外站 Origin 请求 `api.bilibili.com` 只会拿到 HTML 反爬页 ⇒ **必须经代理**由服务端转发（demo 的 `/ppp-proxy` 中间件转发前删掉 `origin`，并补上浏览器 UA / bilibili Referer）。原生壳（Tauri/Rust 等）没有这两条限制，可直连。
- **榜单缓存**：`ranking/v2` 结果按 rid 写入 `hg.storage`，TTL 600 秒；命中即不再发请求。缓存里只有条目列表快照，**绝不缓存播放地址**。
- 封面字段上游常为 `http://`，插件统一升级为 `https://`，以通过 PPP 的 HTTPS 出口策略。

## 本地验证

```bash
npm install
node --test                     # mock 宿主 + fixtures，全离线
node scripts/smoke.mjs          # 真实请求 bilibili：view → playurl → Range 206
node scripts/e2e-runtime.mjs    # 真实 PppRuntime：preview → import → home → detail → playback
node scripts/validate-manifest.mjs   # ajv 校验 manifest（默认读 ../ppp/docs/schemas/...）
```

`scripts/e2e-runtime.mjs` 用 `new PppRuntime({ fetchImpl, isolation: 'none' })` 加载本插件：`fetchImpl` 只拦清单与插件两个 URL，其余全部透传真实 `fetch`，因此 home/detail/playback 打的都是 `api.bilibili.com` 的真实接口（home 必须返回 ≥1 个分区才算通过）。

`fixtures/` 保存了写测试时的真实接口快照（`view.json`、`playurl-mp4.json`、`ranking.json`），只用于离线断言；smoke 不读取 fixture，必须真实联网。

CI：`.github/workflows/ci.yml` 在 push/PR 时跑 `node --test`；`smoke` 是独立可选 job，允许失败、不阻塞。

## 版权与使用声明

- 本项目是**非官方**的接口适配层，与哔哩哔哩（上海幻电信息科技有限公司）无任何关联。
- 插件不下载、不转存、不转码、不分发任何视频内容；所有标题、封面、播放地址均实时来自哔哩哔哩公开 Web 接口，版权归原作者及哔哩哔哩所有。
- 请遵守[哔哩哔哩用户协议](https://www.bilibili.com/protocol/)及相关法律法规，仅用于个人学习、研究与自用播放；不得用于商业用途、批量抓取或绕过付费/登录/地区限制。
- 使用本插件产生的任何后果由使用者自行承担；接口随时可能变更，本项目不保证持续可用。

## License

代码以 MIT 许可发布（如仓库根目录未附 LICENSE，以本条声明为准）。视频内容不适用此许可。
