/**
 * 哔哩哔哩内容源（HPP 1.0 插件）
 *
 * 仅使用哔哩哔哩公开 Web 接口，免登录、无 Cookie：
 * - 首页/分区：x/web-interface/ranking/v2（按 rid 取排行榜，100 条、无分页）；
 * - 详情：x/web-interface/view（BV 号 → 标题/封面/UP 主/分 P）；
 * - 播放：x/player/playurl，fnval=0 取单条 mp4（免登录最高 720P）。
 *
 * 明确不实现：搜索（search/type 返回 412 反爬）、评论、登录态。
 * 播放地址由 CDN 签名、约 1–2 小时过期，本插件从不缓存地址，每次现取。
 */

export const meta = {
  id: 'bilibili.vod',
  name: '哔哩哔哩',
  version: '1.0.0',
  protocol: 1,
  kind: 'source',
  mature: false,
  defaultHeaders: {
    Referer: 'https://www.bilibili.com/',
    'User-Agent':
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  },
  description:
    '哔哩哔哩排行榜/分区内容源：免登录浏览排行与视频分 P，播放单条 MP4（最高 720P）。播放地址带时效（约 1–2 小时），由插件每次现取；不提供搜索。',
};

const API = 'https://api.bilibili.com';
const PLAY_HEADERS = {
  Referer: 'https://www.bilibili.com/',
  'User-Agent':
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
};

/** 排行榜分区（rid 来自哔哩哔哩分区编号）。 */
const SECTIONS = [
  { id: 'all', rid: 0, label: '全站' },
  { id: 'douga', rid: 1, label: '动画' },
  { id: 'music', rid: 3, label: '音乐' },
  { id: 'game', rid: 4, label: '游戏' },
  { id: 'ent', rid: 5, label: '娱乐' },
  { id: 'knowledge', rid: 36, label: '知识' },
  { id: 'tech', rid: 188, label: '科技' },
  { id: 'guichu', rid: 119, label: '鬼畜' },
  { id: 'dance', rid: 129, label: '舞蹈' },
  { id: 'fashion', rid: 155, label: '时尚' },
  { id: 'life', rid: 160, label: '生活' },
  { id: 'food', rid: 211, label: '美食' },
  { id: 'animal', rid: 217, label: '动物' },
  { id: 'cinephile', rid: 181, label: '影视' },
  { id: 'sports', rid: 234, label: '运动' },
];

const HOME_SECTION_IDS = ['all', 'douga', 'music', 'game', 'ent', 'knowledge'];
const SECTION_ITEM_LIMIT = 20;
const RANKING_LIMIT = 100;
const SORTS = [{ id: 'all', label: '排行' }];

const QUALITY_LABEL = {
  16: '360P',
  32: '480P',
  64: '720P',
  74: '720P60',
  80: '1080P',
  112: '1080P+',
  116: '1080P60',
  120: '4K',
  125: 'HDR',
  126: '杜比视界',
  127: '8K',
};

export default hg => {
  /* ───────── 小工具 ───────── */

  const str = value => (typeof value === 'string' && value.trim() ? value.trim() : null);

  const int = value => {
    const num = Number(value);
    return Number.isFinite(num) && num > 0 ? Math.floor(num) : 0;
  };

  /** 哔哩哔哩的图片字段常见 http://，统一升为 https://（PPP 出口策略只放行 HTTPS）。 */
  const httpsUrl = value => {
    const url = str(value);
    if (!url) return null;
    if (url.startsWith('//')) return 'https:' + url;
    if (/^http:\/\//i.test(url)) return 'https://' + url.slice(7);
    return /^https:\/\//i.test(url) ? url : null;
  };

  const timeoutMs = (ctx, maximum) => {
    if (ctx.deadline === null || ctx.deadline === undefined) return maximum;
    const remaining = Math.floor(ctx.deadline - Date.now());
    if (remaining <= 0) throw new hg.PluginError('TIMEOUT', '调用已超时');
    return Math.min(maximum, remaining);
  };

  const isControlError = error => !!error && (error.code === 'CANCELLED' || error.code === 'TIMEOUT');

  const httpError = status => {
    if (status === 401 || status === 403) return new hg.PluginError('AUTH_REQUIRED', '哔哩哔哩拒绝访问（可能需要登录）');
    if (status === 404) return new hg.PluginError('NOT_FOUND', '内容不存在');
    if (status === 412 || status === 429) return new hg.PluginError('RATE_LIMITED', '哔哩哔哩反爬限流，请稍后重试');
    return new hg.PluginError('UPSTREAM_ERROR', `哔哩哔哩返回 HTTP ${status}`);
  };

  const upstreamError = (code, message) => {
    const text = str(message) || '哔哩哔哩接口返回失败';
    if (code === -404) return new hg.PluginError('NOT_FOUND', text);
    if (code === -403 || code === -10403) return new hg.PluginError('AUTH_REQUIRED', text);
    return new hg.PluginError('UPSTREAM_CHANGED', text);
  };

  /** 统一请求：宿主 http.fetch + 默认头 + 预算 + 取消信号；业务码非 0 一律抛 PluginError。 */
  async function apiGet(ctx, path, query, maximum = 15000) {
    let response;
    try {
      response = await hg.http.fetch({
        url: API + path,
        query,
        headers: PLAY_HEADERS,
        responseType: 'json',
        timeoutMs: timeoutMs(ctx, maximum),
        signal: ctx.signal,
        retry: 1,
      });
    } catch (error) {
      if (error && typeof error.code === 'string') throw error;
      throw new hg.PluginError('NETWORK', `请求哔哩哔哩失败：${(error && error.message) || error}`);
    }
    if (!response.ok) throw httpError(response.status);
    const body = response.data;
    if (!body || typeof body !== 'object' || typeof body.code !== 'number') {
      throw new hg.PluginError('UPSTREAM_CHANGED', '哔哩哔哩响应结构已变化');
    }
    if (body.code !== 0) throw upstreamError(body.code, body.message);
    return body.data;
  }

  /* ───────── 数据映射 ───────── */

  const statsOf = stat => {
    if (!stat || typeof stat !== 'object') return undefined;
    const stats = {};
    const plays = int(stat.view);
    const likes = int(stat.like);
    const favorites = int(stat.favorite);
    const comments = int(stat.reply);
    if (plays) stats.plays = plays;
    if (likes) stats.likes = likes;
    if (favorites) stats.favorites = favorites;
    if (comments) stats.comments = comments;
    return Object.keys(stats).length ? stats : undefined;
  };

  const authorOf = owner => {
    if (!owner || typeof owner !== 'object') return undefined;
    const id = int(owner.mid);
    if (!id) return undefined;
    const author = { id: String(id), name: str(owner.name) || `UP 主 ${id}` };
    const avatar = httpsUrl(owner.face);
    if (avatar) author.avatar = avatar;
    return author;
  };

  /** 排行榜条目 → HPP Item。 */
  function itemOf(v) {
    if (!v || typeof v !== 'object') return null;
    const bvid = str(v.bvid);
    if (!bvid || !/^BV[0-9A-Za-z]+$/.test(bvid)) return null;
    const item = {
      id: bvid,
      title: str(v.title) || bvid,
      type: 'video',
    };
    const cover = httpsUrl(v.pic);
    if (cover) item.cover = cover;
    const description = str(v.desc);
    if (description && description !== '-') item.description = description;
    const stats = statsOf(v.stat);
    if (stats) item.stats = stats;
    const author = authorOf(v.owner);
    if (author) item.author = author;
    const count = int(v.videos);
    if (count) {
      item.episodeCount = count;
      item.totalEpisodes = count;
    }
    return item;
  }

  function rankingParams(section) {
    return { rid: section.rid, type: 'all' };
  }

  async function rankingItems(ctx, section, limit) {
    const data = await apiGet(ctx, '/x/web-interface/ranking/v2', rankingParams(section), 12000);
    if (!data || !Array.isArray(data.list)) {
      throw new hg.PluginError('UPSTREAM_CHANGED', '哔哩哔哩排行榜结构已变化');
    }
    const items = [];
    for (const entry of data.list) {
      const item = itemOf(entry);
      if (!item) continue;
      items.push(item);
      if (items.length >= limit) break;
    }
    return items;
  }

  /* ───────── 能力：home ───────── */

  async function getSections(params, ctx) {
    const sections = SECTIONS.filter(section => HOME_SECTION_IDS.includes(section.id));
    const results = await Promise.allSettled(
      sections.map(section => rankingItems(ctx, section, SECTION_ITEM_LIMIT)),
    );

    const stopped = results.find(r => r.status === 'rejected' && isControlError(r.reason));
    if (stopped) throw stopped.reason;

    const out = [];
    results.forEach((result, index) => {
      const section = sections[index];
      if (result.status === 'fulfilled' && result.value.length) {
        out.push({
          id: section.id,
          title: section.label,
          layout: 'row',
          items: result.value,
          more: true,
        });
      } else if (result.status === 'rejected') {
        console.warn(`[bilibili] 分区 ${section.label} 加载失败：`, (result.reason && result.reason.message) || result.reason);
      }
    });

    if (!out.length) {
      const failure = results.find(r => r.status === 'rejected');
      if (failure && isControlError(failure.reason)) throw failure.reason;
      throw new hg.PluginError('UPSTREAM_CHANGED', '哔哩哔哩首页数据不可用');
    }
    return { items: out, next: null };
  }

  async function listSection(params, ctx) {
    const sectionId = str(params && params.sectionId);
    const section = SECTIONS.find(s => s.id === sectionId);
    if (!section) throw new hg.PluginError('NOT_FOUND', '未知分区');
    const items = await rankingItems(ctx, section, RANKING_LIMIT);
    return { items, next: null };
  }

  const home = { getSections, listSection };

  /* ───────── 能力：catalog ───────── */

  /** 同步返回裸数组（PPP §5.9：不得用 {items} 包装）。 */
  function getCategories() {
    return SECTIONS.map(section => ({ id: section.id, label: section.label, sorts: SORTS }));
  }

  async function catalogList(params, ctx) {
    const categoryId = str(params && params.categoryId) || 'all';
    const section = SECTIONS.find(s => s.id === categoryId);
    if (!section) throw new hg.PluginError('NOT_FOUND', '未知分类');
    const items = await rankingItems(ctx, section, RANKING_LIMIT);
    return { items, next: null, total: items.length };
  }

  const catalog = { getCategories, list: catalogList };

  /* ───────── 能力：media ───────── */

  const isBvid = value => typeof value === 'string' && /^BV[0-9A-Za-z]+$/.test(value);

  async function getDetail(params, ctx) {
    const bvid = str(params && params.id);
    if (!bvid || !isBvid(bvid)) {
      throw new hg.PluginError('INVALID_ARGUMENT', '仅支持 BV 号（av 号暂不支持）');
    }
    const data = await apiGet(ctx, '/x/web-interface/view', { bvid }, 15000);
    if (!data || typeof data !== 'object') {
      throw new hg.PluginError('UPSTREAM_CHANGED', '哔哩哔哩视频详情结构已变化');
    }
    const title = str(data.title) || bvid;
    const detail = {
      id: bvid,
      title,
      type: 'video',
    };
    const cover = httpsUrl(data.pic);
    if (cover) detail.cover = cover;
    const description = str(data.desc);
    if (description && description !== '-') detail.description = description;
    const stats = statsOf(data.stat);
    if (stats) detail.stats = stats;
    const author = authorOf(data.owner);
    if (author) detail.author = author;

    const rawPages = Array.isArray(data.pages) ? data.pages : [];
    const episodes = [];
    rawPages.forEach((page, index) => {
      if (!page || typeof page !== 'object') return;
      const cid = int(page.cid);
      if (!cid) return;
      const part = str(page.part);
      const episode = {
        id: String(cid),
        index: episodes.length + 1,
        label: part || `P${episodes.length + 1}`,
      };
      const duration = int(page.duration);
      if (duration) episode.durationSec = duration;
      episodes.push(episode);
    });

    // 部分接口/稿件没有 pages：用顶层 cid + duration 兜底成单集。
    if (!episodes.length) {
      const cid = int(data.cid);
      if (!cid) throw new hg.PluginError('UPSTREAM_CHANGED', '哔哩哔哩视频缺少分 P 信息');
      const episode = { id: String(cid), index: 1, label: '正片' };
      const duration = int(data.duration);
      if (duration) episode.durationSec = duration;
      episodes.push(episode);
    }

    detail.episodeCount = episodes.length;
    detail.totalEpisodes = episodes.length;
    const durationSec = int(data.duration) || (episodes[0] && episodes[0].durationSec);
    if (durationSec) detail.durationSec = durationSec;
    detail.playlists = [{ id: 'default', kind: 'main', label: '正片', episodes }];
    return detail;
  }

  async function resolvePlayback(params, ctx) {
    const bvid = str(params && params.mediaId);
    const episodeId = str(params && params.episodeId);
    if (!bvid || !isBvid(bvid)) {
      throw new hg.PluginError('INVALID_ARGUMENT', '无效的 BV 号');
    }
    const cid = int(episodeId);
    if (!episodeId || !cid || String(cid) !== episodeId) {
      throw new hg.PluginError('INVALID_ARGUMENT', '无效的分 P cid');
    }
    let qn = 64;
    if (params.qn !== undefined && params.qn !== null && params.qn !== '') {
      qn = Number(params.qn);
      if (![32, 64, 80].includes(qn)) {
        throw new hg.PluginError('INVALID_ARGUMENT', 'qn 仅支持 32 / 64 / 80');
      }
    }

    const data = await apiGet(ctx, '/x/player/playurl', { bvid, cid: String(cid), qn, fnval: 0 }, 15000);
    if (!data || typeof data !== 'object') {
      throw new hg.PluginError('UPSTREAM_CHANGED', '哔哩哔哩播放接口结构已变化');
    }
    const durl = Array.isArray(data.durl) ? data.durl : [];
    if (durl.length > 1) {
      // 多段 durl 需要拼接后才能完整播放，PPP 单流模型无法表达，明确拒绝而不是只播第一段。
      throw new hg.PluginError('UPSTREAM_CHANGED', '该视频被上游拆成多段 MP4，暂不支持');
    }
    const first = durl.find(entry => entry && typeof entry === 'object' && str(entry.url));
    if (!first) {
      throw new hg.PluginError('UPSTREAM_CHANGED', '哔哩哔哩没有返回可用的 MP4 地址');
    }
    const url = httpsUrl(first.url);
    if (!url) {
      throw new hg.PluginError('UPSTREAM_CHANGED', '哔哩哔哩播放地址不是 HTTPS');
    }

    const quality = int(data.quality);
    const stream = {
      url,
      kind: 'media',
      format: 'mp4',
      codec: 'h264',
      label: QUALITY_LABEL[quality] || (quality ? `qn${quality}` : `${qn}P`),
      headers: { ...PLAY_HEADERS },
    };
    const out = { streams: [stream] };
    const durationSec = Math.round(int(data.timelength) / 1000);
    if (durationSec) out.durationSec = durationSec;
    return out;
  }

  const media = { getDetail, resolvePlayback };

  return { home, catalog, media };
};
