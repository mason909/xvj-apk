/**
 * 解码器纪律回归（2026-12-10 老板定调）：严格禁止重复创建解码器。
 * 规则：每一处 buildExoPlayer( 调用都必须落在下面白名单函数里，且该函数自带
 * 「同一层同片复用」或「先释放旧实例再建新」之一；新增调用点必须先过人工审计
 * 并更新白名单，否则本测试失败。
 */
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const source = fs.readFileSync(path.join(__dirname, 'app/src/main/java/com/xvj/app/MainActivity.kt'), 'utf8');
const lines = source.split('\n');

function enclosingFunction(lineIdx) {
  for (let i = lineIdx; i >= 0; i--) {
    const m = lines[i].match(/^    (?:private )?fun (\w+)\(/);
    if (m) return { name: m[1], at: i };
  }
  return null;
}

const callSites = [];
lines.forEach((line, i) => {
  const code = line.split('//')[0];
  if (!/buildExoPlayer\((?:withAudio = true)?\)/.test(code)) return;
  if (/private fun buildExoPlayer/.test(code)) return;
  const fn = enclosingFunction(i);
  assert.ok(fn, `第 ${i + 1} 行 buildExoPlayer 调用必须能定位到所属函数`);
  callSites.push({ line: i + 1, fn: fn.name });
});

// 已审过的创建点 → 防重复手段（改这里等于改纪律，必须人工确认）
const reviewed = {
  startLogoPlayer: '同文件且流水线活着就复用，重建前 releaseLogoPlayer',
  playWelcomeVideo: '建新前先 releasePlayer + releaseAllWindows',
  createShareGroup: '整屏重建路径先释放全部窗/组播放器（destroyShareGroups）',
  createVideoWindowView: '整屏重建路径先释放全部窗播放器；原地刷新不重建',
  startHdmiMaterialLayers: '同层换源复用（连点不开新解码器），关窗才 releaseHdmiLayer',
  startGiftOn: '同根同层复用解码器（cachedPlayer 快路），停止走 stopGiftOn 释放',
  syncKaraokeMirror: '每路镜像 slot.player ?: buildExoPlayer()，收播/摘层与 Surface 丢失走 releaseKaraokeMirror 释放',
  startSong: 'karaoke.player ?: buildExoPlayer(withAudio=true)，收播在 xvj-audio 线程释放',
};

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`ok ${passed} - ${name}`);
}

test('每一处 buildExoPlayer 调用都在已审白名单里（新增调用点必须先审再放行）', () => {
  const fns = [...new Set(callSites.map(site => site.fn))].sort();
  assert.deepEqual(fns, Object.keys(reviewed).sort(),
    `未审计的解码器创建点：\n${JSON.stringify(callSites, null, 1)}`);
});

test('点歌窗叠层：只盖可见窗；同片回 0、换片同层换源，连点不建新解码器', () => {
  const start = source.indexOf('private fun startHdmiMaterialLayers(');
  const bodyStart = source.indexOf('{', start);
  let depth = 0;
  let end = -1;
  for (let i = bodyStart; i < source.length; i++) {
    if (source[i] === '{') depth++;
    if (source[i] === '}' && --depth === 0) { end = i; break; }
  }
  const body = source.slice(bodyStart, end);
  const reuseAt = body.indexOf('layer.file.absolutePath == file.absolutePath');
  const switchAt = body.indexOf('layer.player.setMediaItems(');
  const createAt = body.indexOf('buildExoPlayer(');
  assert.ok(reuseAt >= 0 && reuseAt < createAt, '同片先回 0 复用，不重开解码器');
  assert.ok(switchAt >= 0 && switchAt < createAt, '换片走同层换源，必须在建新之前——连点不许翻倍建解码器');
  assert.match(body, /view\.visibility == View\.VISIBLE/,
    '关着的点歌窗不建叠层（那块地方素材窗已在出同一只片）');
  assert.ok(body.indexOf('stopHdmiMaterialLayers("换素材")') < 0,
    '换素材不许整层拆旧（连点越切越卡、回执超时的根因）');
});

test('点歌窗叠层：关掉的窗走 releaseHdmiLayer，账上永远只有当前数量', () => {
  const start = source.indexOf('private fun startHdmiMaterialLayers(');
  const body = source.slice(start, source.indexOf('private fun ensureHdmiMaterialSyncTick', start));
  assert.match(body, /if \(!targets\.containsKey\(winId\)\) \{[\s\S]*?releaseHdmiLayer\(winId\)/,
    '不在 targets 里的窗必须收掉叠层');
  assert.match(source, /private fun releaseHdmiLayer\(winId: String\) \{[\s\S]*?hdmiMaterialLayers\.remove\(winId\)/,
    '释放逻辑集中在 releaseHdmiLayer');
  const stopStart = source.indexOf('private fun stopHdmiMaterialLayers(');
  const stop = source.slice(stopStart, source.indexOf('private fun ensureHdmiMaterialSyncTick', stopStart));
  assert.match(stop, /releaseHdmiLayer\(winId\)/, '整体收叠层必须走同一个释放口');
});

test('礼物层保留复用快路：同层换片只换源，不另建解码器', () => {
  const start = source.indexOf('private fun startGiftOn(');
  const body = source.slice(start, source.indexOf('private fun stopGiftOn', start));
  assert.ok(body.indexOf('val cachedPlayer = layer.player') < body.indexOf('buildExoPlayer('),
    '复用判定要先于创建');
  assert.match(body, /cachedPlayer\.setMediaItem\(MediaItem\.fromUri\(Uri\.fromFile\(file\)\)\)/);
  const stop = source.slice(source.indexOf('private fun stopGiftOn('), source.indexOf('private fun stopAllGifts', source.indexOf('private fun stopGiftOn(')));
  assert.match(stop, /layer\.player\?\.release\(\)/, '停止必须真的释放解码器');
});

test('点歌主路与副屏镜像都走单实例复用 + 显式释放', () => {
  assert.match(source, /val p = karaoke\.player \?: buildExoPlayer\(withAudio = true\)/);
  assert.match(source, /val m = slot\.player \?: buildExoPlayer\(\)\.also \{ slot\.player = it \}/);
  const release = source.slice(source.indexOf('private fun releaseKaraokeMirror('));
  assert.match(release.slice(0, 400), /m\.release\(\)/, '镜像收播必须释放');
});

console.log(`\n${passed} 项解码器纪律检查全部通过`);
