/**
 * bilibili-source.js 的本地模拟验证（node --test）。
 *
 * mock 宿主完全按 PPP §5.3 的 hg.http.fetch 形状构造，响应体取自 fixtures/ 下的
 * 真实接口快照（view.json / playurl-mp4.json / ranking.json），不访问网络。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const root = new URL('./', import.meta.url);
const source = await readFile(new URL('bilibili-source.js', root), 'utf8');
const module_ = await import(`data:text/javascript;base64,${Buffer.from(source, 'utf8').toString('base64')}`);

const viewFixture = JSON.parse(await readFile(new URL('fixtures/view.json', root), 'utf8'));
const playFixture = JSON.parse(await readFile(new URL('fixtures/playurl-mp4.json', root), 'utf8'));
const rankingFixture = JSON.parse(await readFile(new URL('fixtures/ranking.json', root), 'utf8'));

const ctx = { requestId: 'sim', deadline: null, signal: new AbortController().signal };

const BVID = viewFixture.data.bvid;
const CID = String(viewFixture.data.cid);

function defaultRoute(req) {
  const path = new URL(req.url).pathname;
  if (path === '/x/web-interface/view') return { data: viewFixture };
  if (path === '/x/player/playurl') return { data: playFixture };
  if (path === '/x/web-interface/ranking/v2') return { data: rankingFixture };
  return null;
}

/** 极简宿主：记录每次 fetch 的 req，handler 可覆盖任意路由。 */
function makeHost({ handler } = {}) {
  const calls = [];
  const hg = {
    PluginError: class PluginError extends Error {
      constructor(code, message) {
        super(message);
        this.code = code;
      }
    },
    http: {
      async fetch(req) {
        calls.push(req);
        const entry = handler ? await handler(req) : undefined;
        const resolved = entry === undefined ? defaultRoute(req) : entry;
        if (!resolved) {
          throw new hg.PluginError('UPSTREAM_ERROR', `mock 未覆盖路由：${req.url}`);
        }
        const status = resolved.status ?? 200;
        return {
          ok: status >= 200 && status < 300,
          status,
          url: req.url,
          data: resolved.data,
        };
      },
    },
  };
  return { hg, calls };
}

const plugin = () => module_.default(makeHost().hg);
const isPluginError = (code) => (error) => {
  assert.equal(error.code, code, `期望 ${code}，实际 ${error.code}：${error.message}`);
  assert.ok(error instanceof Error);
  return true;
};

test('meta 与工厂：只返回 home / catalog / media 三个能力对象', () => {
  assert.equal(module_.meta.id, 'bilibili.vod');
  assert.equal(module_.meta.name, '哔哩哔哩');
  assert.equal(module_.meta.version, '1.0.0');
  assert.equal(module_.meta.protocol, 1);
  assert.equal(module_.meta.kind, 'source');
  assert.equal(module_.meta.mature, false);
  assert.equal(module_.meta.defaultHeaders.Referer, 'https://www.bilibili.com/');
  assert.match(module_.meta.defaultHeaders['User-Agent'], /Mozilla\/5\.0/);
  assert.match(module_.meta.description, /720P/);
  assert.match(module_.meta.description, /不提供搜索/);

  const exported = plugin();
  for (const name of ['home', 'catalog', 'media']) {
    assert.ok(exported[name] && typeof exported[name] === 'object', `缺少能力 ${name}`);
  }
  assert.equal(typeof exported.home.getSections, 'function');
  assert.equal(typeof exported.home.listSection, 'function');
  assert.equal(typeof exported.catalog.getCategories, 'function');
  assert.equal(typeof exported.catalog.list, 'function');
  assert.equal(typeof exported.media.getDetail, 'function');
  assert.equal(typeof exported.media.resolvePlayback, 'function');
  assert.equal(exported.search, undefined, '不得提供搜索');
  assert.equal(exported.comments, undefined, '不得提供评论');
  console.log('PASS  meta 与工厂能力面');
});

test('catalog.getCategories 同步返回裸数组（不是 Promise、不用 items 包装）', () => {
  const catalog = plugin().catalog;
  const categories = catalog.getCategories({}, ctx);
  assert.ok(Array.isArray(categories), '必须是裸数组');
  assert.equal(typeof categories.then, 'undefined', '必须同步返回');
  assert.ok(categories.length >= 10);
  const ids = categories.map(c => c.id);
  assert.ok(ids.includes('all'));
  assert.ok(ids.includes('music'));
  for (const category of categories) {
    assert.equal(typeof category.label, 'string');
    assert.deepEqual(category.sorts, [{ id: 'all', label: '排行' }]);
  }
  console.log('PASS  getCategories 同步裸数组 ·', categories.length, '个分区');
});

test('home.getSections 并发取多个分区，单个分区失败不拖垮整体', async () => {
  const { hg, calls } = makeHost({
    handler: req => {
      if (req.url.includes('/ranking/v2') && Number(req.query.rid) === 3) {
        return { status: 500 };
      }
      return undefined;
    },
  });
  const result = await module_.default(hg).home.getSections({}, ctx);
  assert.equal(result.next, null);
  assert.ok(Array.isArray(result.items));
  assert.ok(result.items.length >= 5, `应保留其余分区，实际 ${result.items.length}`);
  for (const section of result.items) {
    assert.equal(section.layout, 'row');
    assert.equal(section.more, true);
    assert.ok(section.items.length > 0);
    assert.ok(section.items.length <= 20);
    for (const item of section.items) {
      assert.match(item.id, /^BV[0-9A-Za-z]+$/);
      assert.equal(item.type, 'video');
      assert.ok(item.cover.startsWith('https://'), '封面必须 https');
      assert.ok(item.title.length > 0);
    }
  }
  const rankingCalls = calls.filter(c => c.url.includes('/ranking/v2'));
  assert.equal(rankingCalls.length, 6, '首页并发请求 6 个分区');
  assert.equal(new Set(rankingCalls.map(c => Number(c.query.rid))).size, 6);
  assert.ok(rankingCalls.every(c => c.query.type === 'all'));
  assert.ok(rankingCalls.every(c => c.headers.Referer === 'https://www.bilibili.com/'));
  assert.ok(rankingCalls.every(c => c.signal === ctx.signal));
  assert.ok(calls.every(c => c.responseType === 'json'));
  console.log('PASS  home 多分区并发、失败隔离、条目映射');
});

test('home 不吞 CANCELLED / TIMEOUT', async () => {
  for (const code of ['CANCELLED', 'TIMEOUT']) {
    const { hg } = makeHost({
      handler: req => {
        if (req.url.includes('/ranking/v2') && Number(req.query.rid) === 3) {
          throw new hg.PluginError(code, code);
        }
        return undefined;
      },
    });
    await assert.rejects(() => module_.default(hg).home.getSections({}, ctx), isPluginError(code));
  }
  console.log('PASS  home 控制信号原样上抛');
});

test('home.listSection 返回分区榜单；未知分区 NOT_FOUND', async () => {
  const { hg, calls } = makeHost();
  const home = module_.default(hg).home;
  const page = await home.listSection({ sectionId: 'music' }, ctx);
  assert.equal(page.next, null);
  assert.equal(page.items.length, rankingFixture.data.list.length);
  assert.equal(page.items[0].id, rankingFixture.data.list[0].bvid);
  assert.equal(calls[0].query.rid, 3);

  await assert.rejects(() => home.listSection({ sectionId: 'nope' }, ctx), isPluginError('NOT_FOUND'));
  console.log('PASS  listSection 与未知分区');
});

test('catalog.list 返回分区榜单与 total；未知分类 NOT_FOUND', async () => {
  const { hg, calls } = makeHost();
  const catalog = module_.default(hg).catalog;
  const page = await catalog.list({ categoryId: 'tech' }, ctx);
  assert.equal(page.next, null);
  assert.equal(page.total, page.items.length);
  assert.equal(page.items.length, 100);
  assert.equal(calls[0].query.rid, 188);

  await assert.rejects(() => catalog.list({ categoryId: 'nope' }, ctx), isPluginError('NOT_FOUND'));
  console.log('PASS  catalog.list 与未知分类');
});

test('media.getDetail：episodes 与 pages 一一对应，封面 http→https', async () => {
  const { hg, calls } = makeHost();
  const detail = await module_.default(hg).media.getDetail({ id: BVID }, ctx);
  const data = viewFixture.data;

  assert.equal(calls.length, 1);
  assert.equal(calls[0].query.bvid, BVID);
  assert.equal(detail.id, BVID);
  assert.equal(detail.title, data.title);
  assert.equal(detail.type, 'video');
  assert.ok(detail.cover.startsWith('https://'), 'pic 是 http://，必须升级为 https://');
  assert.ok(!detail.cover.startsWith('http://'));
  assert.equal(detail.description, undefined, 'desc 为 "-" 时省略');
  assert.equal(detail.durationSec, data.duration);
  assert.equal(detail.episodeCount, data.pages.length);
  assert.equal(detail.totalEpisodes, data.pages.length);
  assert.deepEqual(detail.stats, {
    plays: data.stat.view,
    likes: data.stat.like,
    favorites: data.stat.favorite,
    comments: data.stat.reply,
  });
  assert.equal(detail.author.id, String(data.owner.mid));
  assert.equal(detail.author.name, data.owner.name);
  assert.ok(detail.author.avatar.startsWith('https://'));

  assert.equal(detail.playlists.length, 1);
  const playlist = detail.playlists[0];
  assert.equal(playlist.id, 'default');
  assert.equal(playlist.kind, 'main');
  assert.equal(playlist.label, '正片');
  assert.equal(playlist.episodes.length, data.pages.length);
  playlist.episodes.forEach((episode, index) => {
    const page = data.pages[index];
    assert.equal(episode.id, String(page.cid));
    assert.equal(episode.index, index + 1);
    assert.equal(episode.label, page.part);
    assert.equal(episode.durationSec, page.duration);
  });
  console.log('PASS  getDetail 映射与封面升级');
});

test('media.getDetail 拒绝 av 号与非 BV 输入（不发起网络请求）', async () => {
  for (const id of ['av170001', 'BV', '', '12345']) {
    const { hg, calls } = makeHost();
    await assert.rejects(
      () => module_.default(hg).media.getDetail({ id }, ctx),
      isPluginError('INVALID_ARGUMENT'),
    );
    assert.equal(calls.length, 0);
  }
  console.log('PASS  非法 id → INVALID_ARGUMENT 且零请求');
});

test('media.resolvePlayback：单条 mp4、720P、带 Referer/UA、durationSec', async () => {
  const { hg, calls } = makeHost();
  const result = await module_.default(hg).media.resolvePlayback(
    { mediaId: BVID, episodeId: CID },
    ctx,
  );

  assert.equal(calls.length, 1);
  assert.equal(calls[0].query.bvid, BVID);
  assert.equal(calls[0].query.cid, CID);
  assert.equal(calls[0].query.qn, 64, 'qn 缺省 64');
  assert.equal(calls[0].query.fnval, 0, 'fnval=0 取单条 mp4');
  assert.equal(calls[0].headers.Referer, 'https://www.bilibili.com/');

  assert.equal(result.durationSec, Math.round(playFixture.data.timelength / 1000));
  assert.equal(result.streams.length, 1);
  const stream = result.streams[0];
  assert.equal(stream.url, playFixture.data.durl[0].url);
  assert.equal(stream.kind, 'media');
  assert.equal(stream.format, 'mp4');
  assert.equal(stream.codec, 'h264');
  assert.equal(stream.label, '720P');
  assert.equal(stream.headers.Referer, 'https://www.bilibili.com/');
  assert.match(stream.headers['User-Agent'], /Mozilla\/5\.0/);
  console.log('PASS  resolvePlayback 返回 mp4 流与请求头');
});

test('resolvePlayback qn 只接受 32/64/80，且显式 qn 透传', async () => {
  const { hg, calls } = makeHost();
  await module_.default(hg).media.resolvePlayback(
    { mediaId: BVID, episodeId: CID, qn: 32 },
    ctx,
  );
  assert.equal(calls[0].query.qn, 32);

  const invalid = makeHost();
  await assert.rejects(
    () => module_.default(invalid.hg).media.resolvePlayback(
      { mediaId: BVID, episodeId: CID, qn: 1080 },
      ctx,
    ),
    isPluginError('INVALID_ARGUMENT'),
  );
  assert.equal(invalid.calls.length, 0);
  console.log('PASS  qn 校验与透传');
});

test('上游 code≠0 的错误码映射', async () => {
  const cases = [
    [-404, 'NOT_FOUND'],
    [-403, 'AUTH_REQUIRED'],
    [-10403, 'AUTH_REQUIRED'],
    [-400, 'UPSTREAM_CHANGED'],
    [-62002, 'UPSTREAM_CHANGED'],
  ];
  for (const [code, expected] of cases) {
    const { hg } = makeHost({
      handler: req => (req.url.includes('/view')
        ? { data: { code, message: `bili ${code}`, data: null } }
        : undefined),
    });
    await assert.rejects(
      () => module_.default(hg).media.getDetail({ id: BVID }, ctx),
      isPluginError(expected),
    );
  }

  const playFail = makeHost({
    handler: req => (req.url.includes('/playurl')
      ? { data: { code: -404, message: '啥都木有', data: null } }
      : undefined),
  });
  await assert.rejects(
    () => module_.default(playFail.hg).media.resolvePlayback({ mediaId: BVID, episodeId: CID }, ctx),
    isPluginError('NOT_FOUND'),
  );
  console.log('PASS  code 映射 -404/-403/-10403/其他');
});

test('HTTP 状态映射：401/403→AUTH_REQUIRED、404→NOT_FOUND、412→RATE_LIMITED', async () => {
  for (const [status, code] of [[401, 'AUTH_REQUIRED'], [403, 'AUTH_REQUIRED'], [404, 'NOT_FOUND'], [412, 'RATE_LIMITED'], [500, 'UPSTREAM_ERROR']]) {
    const { hg } = makeHost({ handler: () => ({ status }) });
    await assert.rejects(
      () => module_.default(hg).media.getDetail({ id: BVID }, ctx),
      isPluginError(code),
    );
  }
  console.log('PASS  HTTP 状态码映射');
});

test('detail 在无 pages 时用顶层 cid 兜底单集', async () => {
  const { hg } = makeHost({
    handler: req => (req.url.includes('/view')
      ? { data: { code: 0, data: { ...viewFixture.data, pages: [] } } }
      : undefined),
  });
  const detail = await module_.default(hg).media.getDetail({ id: BVID }, ctx);
  assert.equal(detail.playlists[0].episodes.length, 1);
  assert.equal(detail.playlists[0].episodes[0].id, String(viewFixture.data.cid));
  assert.equal(detail.playlists[0].episodes[0].label, '正片');
  console.log('PASS  无 pages 时顶层 cid 兜底');
});

test('CANCELLED 在播放解析中原样上抛且不重试', async () => {
  const { hg, calls } = makeHost({
    handler: () => {
      throw new hg.PluginError('CANCELLED', '用户取消');
    },
  });
  await assert.rejects(
    () => module_.default(hg).media.resolvePlayback({ mediaId: BVID, episodeId: CID }, ctx),
    isPluginError('CANCELLED'),
  );
  assert.equal(calls.length, 1);
  console.log('PASS  CANCELLED 传播');
});

test('多段 durl 明确拒绝，避免只播首段', async () => {
  const multi = {
    data: {
      ...playFixture,
      data: {
        ...playFixture.data,
        durl: [playFixture.data.durl[0], { ...playFixture.data.durl[0], order: 2 }],
      },
    },
  };
  const { hg } = makeHost({ handler: req => (req.url.includes('/playurl') ? multi : undefined) });
  await assert.rejects(
    () => module_.default(hg).media.resolvePlayback({ mediaId: BVID, episodeId: CID }, ctx),
    isPluginError('UPSTREAM_CHANGED'),
  );
  console.log('PASS  多段 durl 拒绝');
});

test('排行榜条目过滤缺失 bvid 的脏数据', async () => {
  const dirty = {
    data: {
      code: 0,
      data: {
        list: [
          { bvid: BVID, title: 'ok', pic: 'http://i0.hdslb.com/a.jpg', duration: 1 },
          { title: 'no bvid', pic: 'http://i0.hdslb.com/b.jpg' },
          null,
        ],
      },
    },
  };
  const { hg } = makeHost({ handler: () => dirty });
  const page = await module_.default(hg).catalog.list({ categoryId: 'all' }, ctx);
  assert.equal(page.items.length, 1);
  assert.equal(page.items[0].cover, 'https://i0.hdslb.com/a.jpg');
  console.log('PASS  脏榜单条目过滤与封面升级');
});
