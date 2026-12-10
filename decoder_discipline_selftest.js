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
  startHdmiMaterialLayers: '同一只片复用叠层，换片先整层拆旧再建新',
  startGiftOn: '同根同层复用解码器（cachedPlayer 快路），停止走 stopGiftOn 释放',
  syncKaraokeMirror: 'auxPlayer ?: buildExoPlayer()，收播 releaseKaraokeMirror 释放',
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

test('点歌窗叠层：只建给可见窗；同片复用在前，先拆后建，任何时刻不并存两层', () => {
  const start = source.indexOf('private fun startHdmiMaterialLayers(');
  const bodyStart = source.indexOf('{', start);
  let depth = 0;
  let end = -1;
  for (let i = bodyStart; i < source.length; i++) {
    if (source[i] === '{') depth++;
    if (source[i] === '}' && --depth === 0) { end = i; break; }
  }
  const body = source.slice(bodyStart, end);
  const reuseAt = body.indexOf('all { it.file.absolutePath == file.absolutePath }');
  const teardownAt = body.indexOf('stopHdmiMaterialLayers("换素材")');
  const createAt = body.indexOf('buildExoPlayer(');
  assert.ok(reuseAt >= 0 && reuseAt < createAt, '同片必须先走复用快路，不重开解码器');
  assert.ok(teardownAt >= 0 && teardownAt < createAt, '换片必须先整层拆旧再建新，避免新旧解码器同活');
  assert.match(body, /if \(view\.visibility != View\.VISIBLE\) continue/,
    '关着的点歌窗不建叠层（那块地方素材窗已在出同一只片）');
});

test('点歌窗叠层：建第二扇前旧实例已全部释放（账清空后才进建窗循环）', () => {
  const start = source.indexOf('private fun startHdmiMaterialLayers(');
  const body = source.slice(start, source.indexOf('private fun ensureHdmiMaterialSyncTick', start));
  assert.ok(body.indexOf('hdmiMaterialLayers.remove(winId)') < 0, '逐窗换旧实例的写法已废弃');
  assert.ok(body.indexOf('stopHdmiMaterialLayers("换素材")') < body.indexOf('for ((winId, view) in windowViews)'),
    '拆旧必须在建新循环之前，循环里不再释放');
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
  assert.match(source, /val m = karaoke\.auxPlayer \?: buildExoPlayer\(\)\.also \{ karaoke\.auxPlayer = it \}/);
  const release = source.slice(source.indexOf('private fun releaseKaraokeMirror('));
  assert.match(release.slice(0, 400), /m\.release\(\)/, '镜像收播必须释放');
});

console.log(`\n${passed} 项解码器纪律检查全部通过`);
