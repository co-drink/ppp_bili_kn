#!/usr/bin/env node
/**
 * 真实 E2E（硬验收）：用 PPP Runtime 加载本插件，依次跑
 *   preview → import → home → detail → playback
 *
 * fetchImpl 只拦 manifest / plugin 两个 URL（本地文件内容），其余全部透传真实 fetch，
 * 所以 home / detail / playback 打的都是 api.bilibili.com 的真实接口。
 *
 *   node scripts/e2e-runtime.mjs
 *   PPP_RUNTIME=/path/to/ppp/dist/esm/index.js node scripts/e2e-runtime.mjs
 *   BILI_BVID=BV1xx411c7mD BILI_CID=... node scripts/e2e-runtime.mjs
 */
import { readFile, access } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

/**
 * 解析 PPP Runtime 模块，按顺序取第一个能 import 成功的：
 *   1. process.env.PPP_RUNTIME（设置后失败直接报错，不静默回退）
 *   2. @ppp0/runtime（仓内 node_modules）
 *   3. 仓族路径探测（dist/esm/index.js 与 dist/index.js）
 * 全部失败则给出可操作的人话错误。
 */
async function resolveRuntimeModule() {
  const explicit = process.env.PPP_RUNTIME;
  if (explicit) {
    try {
      return await import(pathToFileURL(explicit).href);
    } catch (err) {
      throw new Error(`PPP_RUNTIME=${explicit} 无法 import：${err.message}`);
    }
  }

  const errors = [];
  try {
    return await import('@ppp0/runtime');
  } catch (err) {
    errors.push(`@ppp0/runtime: ${err.message}`);
  }

  const siblingCandidates = [
    '/Users/kevin/bistro/ppp/packages/runtime/dist/esm/index.js',
    '/Users/kevin/bistro/ppp/packages/runtime/dist/index.js',
  ];
  for (const candidate of siblingCandidates) {
    try {
      await access(candidate);
    } catch {
      continue; // 不存在的候选直接跳过
    }
    try {
      return await import(pathToFileURL(candidate).href);
    } catch (err) {
      errors.push(`${candidate}: ${err.message}`);
    }
  }

  throw new Error(
    '找不到 PPP Runtime（依次尝试：PPP_RUNTIME 环境变量、@ppp0/runtime、仓族路径探测均失败）。\n' +
      '请设置 PPP_RUNTIME=<path to runtime dist esm index.js>，例如：\n' +
      '  PPP_RUNTIME=/path/to/ppp/dist/esm/index.js node scripts/e2e-runtime.mjs\n' +
      errors.map(line => `  - ${line}`).join('\n')
  );
}

const { PppRuntime, itemAddress } = await resolveRuntimeModule();

const ORIGIN = 'https://ppp-source.test';
const MANIFEST_URL = `${ORIGIN}/bilibili/manifest.json`;
const PLUGIN_URL = `${ORIGIN}/bilibili/bilibili-source.js`;
// 默认取知识区排行榜首条（实测可播：免登录 720P 单段 MP4）。
const BVID = process.env.BILI_BVID || 'BV1soZJYUEKd';
const CID = process.env.BILI_CID || '29165290941';

const manifestText = await readFile(new URL('../manifest.json', import.meta.url), 'utf8');
const pluginText = await readFile(new URL('../bilibili-source.js', import.meta.url), 'utf8');

/** 只拦 manifest / plugin，其余透传真实网络。 */
const seen = { manifest: 0, plugin: 0, other: 0 };
const fetchImpl = async (url, init) => {
  const target = String(url);
  if (target === MANIFEST_URL) {
    seen.manifest += 1;
    return new Response(manifestText, { status: 200, headers: { 'content-type': 'application/json' } });
  }
  if (target === PLUGIN_URL) {
    seen.plugin += 1;
    return new Response(pluginText, { status: 200, headers: { 'content-type': 'text/javascript' } });
  }
  seen.other += 1;
  return fetch(url, init);
};

const log = (step, detail) => console.log(`${step.padEnd(9)} ${detail}`);

const rt = new PppRuntime({
  fetchImpl,
  isolation: 'none',
  logger: (message, detail) =>
    console.log('  [runtime]', message, detail && detail.message ? detail.message : detail ?? ''),
});

// ── 1. preview ────────────────────────────────────────────────────────────────
const preview = await rt.preview(MANIFEST_URL);
assert.equal(preview.kind, 'manifest');
assert.equal(preview.entries.length, 1);
const entry = preview.entries[0];
log('PREVIEW', `name=${preview.name} entries=${preview.entries.length} ` +
  `id=${entry.id} version=${entry.version} metaVersion=${entry.metaVersion} ` +
  `protocol=${entry.protocol} activationRequired=${entry.activationRequired} ` +
  `inspectError=${entry.inspectError ?? 'none'}`);
assert.equal(entry.id, 'kn.bilibili.vod');
assert.equal(entry.versionMismatch, undefined);

// ── 2. import ────────────────────────────────────────────────────────────────
const peers = await rt.import(preview, [entry.id], { confirmActivation: true });
assert.equal(peers.length, 1);
const peer = peers[0];
log('IMPORT', `peerId=${peer.id} name=${peer.name} protocol=${peer.protocol} ` +
  `isolation=${rt.isolationMode} enabled=${rt.isPeerEnabled(peer.id)} ` +
  `capabilities=${peer.capabilities ? Object.keys(peer.capabilities).join('/') : '-'}`);
assert.equal(rt.isPeerEnabled(peer.id), true);

// ── 3. home（真实 ranking/v2，串行 + 缓存） ───────────────────────────────────
const homeStarted = Date.now();
const home = await rt.home({ peerId: peer.id });
const homeElapsed = Date.now() - homeStarted;
assert.ok(home.sections.length >= 1, `home 必须至少返回 1 个分区，实际 ${home.sections.length}`);
for (const section of home.sections) {
  assert.ok(section.items.length > 0, `分区 ${section.id} 为空`);
  for (const item of section.items) assert.match(item.urn, /^ppp:\/\//);
}
log('HOME', `sections=${home.sections.length} elapsed=${homeElapsed}ms ` +
  `→ ${home.sections.map(s => `${s.title}(${s.items.length})`).join(' ')}`);
for (const section of home.sections) {
  const first = section.items[0];
  console.log(`          · ${section.id} ${section.title}: 首条 ${first.urn} ${first.title}`);
}
assert.ok(homeElapsed < 8000, `home 必须落在 8s 预算内，实际 ${homeElapsed}ms`);

// ── 4. detail（真实 view 接口） ───────────────────────────────────────────────
// v1.0 条目地址必须带字母（裸 ppp://<peer>/<item> 已废除）；字母由 itemAddress 确定性给出。
const urn =
  typeof itemAddress === 'function' ? itemAddress(peer.id, BVID) : `ppp://${peer.id}/${BVID}`;
const detailStarted = Date.now();
const detail = await rt.detail(urn);
const detailElapsed = Date.now() - detailStarted;
assert.equal(detail.id, BVID);
const episodes = detail.playlists.flatMap(list => list.episodes);
assert.ok(episodes.length >= 1, 'detail 必须返回至少 1 个分 P');
log('DETAIL', `urn=${urn} elapsed=${detailElapsed}ms title=${JSON.stringify(detail.title)} ` +
  `episodes=${episodes.length} durationSec=${detail.durationSec ?? '-'} ` +
  `episodeDurationSec=${episodes[0].durationSec ?? '-'} ` +
  `author=${detail.author ? detail.author.name : '-'} ` +
  `firstEpisode=${episodes[0].id}`);

// ── 5. playback（真实 playurl 接口，不缓存地址） ──────────────────────────────
const playbackStarted = Date.now();
const playback = await rt.playback({ peerId: peer.id, itemId: BVID, episodeId: CID });
const playbackElapsed = Date.now() - playbackStarted;
assert.ok(playback.streams.length >= 1, 'playback 必须返回可用流');
const stream = playback.streams[0];
assert.match(stream.url, /^https:\/\//, '播放地址必须是 https');
log('PLAYBACK', `elapsed=${playbackElapsed}ms streams=${playback.streams.length} ` +
  `format=${stream.format} codec=${stream.codec} label=${stream.label} ` +
  `durationSec=${playback.durationSec ?? '-'} host=${new URL(stream.url).host}`);

// 附：Range 探活，证明拿到的是真实可播地址（不是 mock）。
const range = await fetch(stream.url, {
  headers: {
    Referer: 'https://www.bilibili.com/',
    'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    Range: 'bytes=0-65535',
  },
  signal: AbortSignal.timeout(30000),
});
const rangeBytes = (await range.arrayBuffer()).byteLength;
log('RANGE', `status=${range.status} content-type=${range.headers.get('content-type')} bytes=${rangeBytes}`);
assert.equal(range.status, 206);

// ── 第二次 home：应命中插件缓存（请求只增 0~少量） ────────────────────────────
const before = seen.other;
const home2 = await rt.home({ peerId: peer.id });
assert.ok(home2.sections.length >= 1);
log('HOME#2', `sections=${home2.sections.length} 新增上游请求=${seen.other - before}（缓存生效则为 0）`);

log('E2E OK', `fetch 拦截 manifest=${seen.manifest} plugin=${seen.plugin} 透传真实请求=${seen.other}`);
