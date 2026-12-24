'use strict';

// N 路输出自适应（2026-12-24 老板定调：2 路/3 路往后还有更多路，分辨率也要自适应）。
// 盯五件事：① 段数公式与云端 _bandCountOf 同口径（1..MAX_BANDS=8）；② 条带按 N 等分、余数给最后一段；
// ③ 几何换算按该段所在屏真实像素等比缩放并居中（720p/4:3 都不变形不裁窗）；④ 心跳回传每路 outputs；
// ⑤ 多路 Presentation 按 displayId 升序一段一屏，缺屏不硬塞。

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const main = fs.readFileSync(
  path.join(__dirname, 'app/src/main/java/com/xvj/app/MainActivity.kt'),
  'utf8'
);

function fnBody(signature) {
  const at = main.indexOf(signature);
  assert.ok(at >= 0, `找不到 ${signature}`);
  const start = main.indexOf('{', at);
  let depth = 1;
  for (let i = start + 1; i < main.length; i++) {
    if (main[i] === '{') depth++;
    if (main[i] === '}' && --depth === 0) return main.slice(start + 1, i);
  }
  throw new Error(`${signature} 括号未闭合`);
}

function method(name) {
  return fnBody(`private fun ${name}(`);
}

let checks = 0;
function test(name, fn) {
  fn();
  checks++;
  console.log(`ok ${checks} - ${name}`);
}

const countSrc = method('bandCountOf')
  .replace(/\bval\b/g, 'const ')
  .replace(/\.toInt\(\)/g, '')
  .replace(/return if \(([^\n]+)\) (\w+) else (\d+)/, 'return (($1) ? $2 : $3)');
assert.doesNotMatch(countSrc, /\bval\b|\.toInt\(\)|\breturn if\b/);
const bandCountOf = new Function('w', 'h', 'MAX_BANDS', countSrc);

const stripSrc = method('bandStrip')
  .replace(/\bval\b/g, 'const ')
  .replace(/\bbandCount\.coerceAtLeast\(1\)/g, 'Math.max(this.bandCount, 1)')
  .replace(/\bband\.coerceIn\(0, n - 1\)/g, 'Math.min(Math.max(band, 0), n - 1)')
  .replace(/\bdesignW\b/g, 'this.designW')
  .replace(/\bdesignH\b/g, 'this.designH')
  .replace(/this\.designW \/ n/g, 'Math.floor(this.designW / n)')
  .replace(/if \(b == n - 1\) this\.designW - x else bandW/, '(b == n - 1 ? this.designW - x : bandW)');
assert.doesNotMatch(stripSrc, /\bval\b|\bcoerceAtLeast\b|\bcoerceIn\b|\bif\b|\belse\b/);
const bandStrip = new Function('intArrayOf', 'band', stripSrc);
function strip(state, band) {
  return bandStrip.call(state, (...a) => a, band);
}

const geomSrc = method('geomIn')
  .replace(/\bval\b/g, 'const ')
  .replace(/\.toFloat\(\)/g, '')
  .replace(/\bminOf\(/g, 'Math.min(')
  .replace(/\b(\d+)f\b/g, '$1')
  .replace(/\bdesignW\b/g, 'this.designW')
  .replace(/\bdesignH\b/g, 'this.designH')
  .replace(/w\.optInt\(("[xy]"|"width"|"height"), ([^)]*)\)\.coerceIn\(([^,]+), ([^)]+)\)/g,
    '__ci(w.optInt($1, $2), $3, $4)')
  .replace(/\bif \(([^)]*)\) ([^\n]+?) else ([^\n]+)/g, '(($1) ? ($2) : ($3))');
assert.doesNotMatch(geomSrc, /\bval\b|\bcoerceIn\b|\btoFloat\b|\bminOf\b|\bif\b|\belse\b/);
const geomIn = new Function('intArrayOf', '__ci', 'w', 'view', 'screen', 'fit', geomSrc);
const G = { designW: 11520, designH: 2160 };
function geom(w, view, screen, fit) {
  return geomIn.call(G, (...a) => a, (v, lo, hi) => Math.min(Math.max(v, lo), hi), w, view, screen, fit);
}
function win(x, y, width, height) {
  const o = { x, y, width, height };
  return { optInt: (k, d) => (k in o ? o[k] : d) };
}

test('段数公式与云端同口径：单段/老组合画布回 1，N 路等宽 16:9 识别 2..8 路，超上限回 1', () => {
  assert.match(main, /const val MAX_BANDS = 8/);
  const cases = [
    [[1920, 1080], 1],
    [[3840, 2160], 1],
    [[5760, 2160], 1],       // 老异显组合画布 → 走老主区+副屏带
    [[3840, 1080], 2],       // 两块 1080p 横拼
    [[7680, 2160], 2],
    [[11520, 2160], 3],
    [[23040, 2160], 6],
    [[30720, 2160], 8],
    [[34560, 2160], 1],      // 9 段超上限
    [[7680, 4320], 1],       // 4K 单路
    [[0, 0], 1],
  ];
  for (const [[w, h], want] of cases) {
    assert.equal(bandCountOf(w, h, 8), want, `${w}×${h}`);
  }
});

test('条带 N 等分、余数归最后一段，段号越界夹回首尾', () => {
  const three = { bandCount: 3, designW: 11520, designH: 2160 };
  assert.deepEqual([0, 1, 2].map(b => strip(three, b)), [
    [0, 0, 3840, 2160], [3840, 0, 3840, 2160], [7680, 0, 3840, 2160],
  ]);
  const eight = { bandCount: 8, designW: 30720, designH: 2160 };
  const strips = Array.from({ length: 8 }, (_, b) => strip(eight, b));
  assert.ok(strips.every((s, b) => s[0] === b * 3840 && s[2] === 3840 && s[3] === 2160));
  const odd = { bandCount: 3, designW: 10001, designH: 2160 };
  const oddStrips = [0, 1, 2].map(b => strip(odd, b));
  assert.deepEqual(oddStrips.map(s => [s[0], s[2]]), [[0, 3333], [3333, 3333], [6666, 3335]]);
  assert.equal(oddStrips.at(-1)[0] + oddStrips.at(-1)[2], 10001, '余数归最后一段，总宽不丢');
  assert.deepEqual(strip(three, -1), strip(three, 0));
  assert.deepEqual(strip(three, 99), strip(three, 2));
});

test('几何换算吃真实分辨率：720p 三等分、1080p、非 16:9 居中留边都不变形不裁窗', () => {
  G.designW = 11520; G.designH = 2160;
  // 第 3 路 1280×720，整段满窗 → 满屏
  assert.deepEqual(geom(win(7680, 0, 3840, 2160), strip({ bandCount: 3, designW: 11520, designH: 2160 }, 2), [1280, 720], true),
    [0, 0, 1280, 720]);
  // 720p + 段内半高窗
  assert.deepEqual(geom(win(7680, 540, 3840, 1080), strip({ bandCount: 3, designW: 11520, designH: 2160 }, 2), [1280, 720], true),
    [0, 180, 1280, 360]);
  // 4:3 屏 1024×768：16:9 画布等比缩到 1024×576，上下各留 96 黑边
  assert.deepEqual(geom(win(0, 0, 3840, 2160), [0, 0, 3840, 2160], [1024, 768], true),
    [0, 96, 1024, 576]);
  // 1080p 第 2 路
  assert.deepEqual(geom(win(3840, 0, 3840, 2160), [3840, 0, 3840, 2160], [1920, 1080], true),
    [0, 0, 1920, 1080]);
  // fit=false 保持老口径拉伸（单屏整幅设计稿）
  assert.deepEqual(geom(win(0, 0, 1920, 1080), [0, 0, 1920, 1080], [1024, 768], false),
    [0, 0, 1024, 768]);
});

test('多路窗口几何走「段条带 + 该段真实像素 + 等比居中」，不再写死三路字面量', () => {
  const wg = method('windowGeom');
  assert.match(wg, /val b = bandOfWindow\(w\)\s+return geomIn\(w, bandStrip\(b\), bandScreenPx\(b\), fit = true\)/);
  const bOf = method('bandOfWindow');
  assert.match(bOf, /if \(multiBand\) \{[\s\S]*?val center = w\.optInt\("x", 0\) \+ w\.optInt\("width", designW\) \/ 2[\s\S]*?\(\(center\.toLong\(\) \* n\) \/ designW\)\.toInt\(\)\.coerceIn\(0, n - 1\)/,
    '按窗口中心 x 定段');
  assert.match(main, /private fun rootForWindow\(w: JSONObject\): FrameLayout\? = bandRoot\(bandOfWindow\(w\)\)/);
  const br = method('bandRoot');
  assert.match(br, /band == 0 -> if \(multiBand\) bands\[0\]\.root else flSurface/);
  assert.match(br, /band in 1 until MAX_BANDS -> bands\[band\]\.root/);
});

test('Presentation 一段一屏：按 displayId 升序、缺段等热插拔、多出的段收掉；旧 2 段异显口径保留', () => {
  const sync = method('syncAuxPresentation');
  assert.match(sync, /val n = bandCount\.coerceIn\(1, MAX_BANDS\)/);
  assert.match(sync, /multiBandOn = n >= 3 \|\| \(n == 2 && ext\.size >= 2\)/);
  assert.match(sync, /for \(b in 0 until n\) \{[\s\S]*?val t = ext\.getOrNull\(b\)[\s\S]*?if \(t == null\) \{ dismissBand\(b\); continue \}/);
  assert.match(sync, /openBandPresentation\(t, if \(b == 1\) "副屏演示窗口" else "输出\$\{b \+ 1\}演示窗口", "BAND\$b"\)/);
  assert.match(sync, /for \(b in n until MAX_BANDS\) dismissBand\(b\)/);
  assert.match(method('externalDisplays'), /\.sortedBy \{ it\.displayId \}/);
});

test('心跳回传每路真实像素 outputs，最多 MAX_BANDS 路', () => {
  const status = method('sendStatus');
  assert.match(status, /val outs = externalDisplays\(\)[\s\S]*?for \(d in outs\.take\(MAX_BANDS\)\)[\s\S]*?put\("w", px\[0\]\)[\s\S]*?put\("h", px\[1\]\)[\s\S]*?put\("outputs", arr\)/);
  assert.match(status, /if \(outs\.isNotEmpty\(\)\)/);
});

// ---------- 跨段窗口（Option 1：横跨相邻两段的窗，每段各渲染一份整窗尺寸副本、由屏根裁出本段切片） ----------

function spanState(designW, designH, multiCfg = true) {
  const st = {
    designW, designH, multiBand: multiCfg, MAX_BANDS: 8,
    bandCount: bandCountOf(designW, designH, 8),
    bandStrip: (b) => strip(st, b),
    bandOfWindow: (w) => {
      if (st.multiBand) {
        if (w._band !== undefined) return Math.min(Math.max(w._band, 0), st.MAX_BANDS - 1);
        const center = (w.x || 0) + Math.floor((w.width ?? st.designW) / 2);
        return Math.min(Math.max(Math.floor((center * st.bandCount) / st.designW), 0), st.bandCount - 1);
      }
      return 0;
    },
  };
  return st;
}

const spanSrc = method('spanBands')
  .replace(/\bval\b/g, 'const ')
  .replace(/ArrayList<Int>\(\)/g, '[]')
  .replace(/\bout\.add\(([^)]*)\)/g, 'out.push($1)')
  .replace(/\bbandCount\.coerceIn\(1, MAX_BANDS\)/g, '__ci(this.bandCount, 1, this.MAX_BANDS)')
  .replace(/w\.optInt\("width", designW\)\.coerceAtLeast\(1\)/g, 'Math.max(w.optInt("width", this.designW), 1)')
  .replace(/\bprimary = bandOfWindow\(w\)/g, 'primary = this.bandOfWindow(w)')
  .replace(/if \(!multiBand\) return listOf\(primary\)/g, 'if (!this.multiBand) return [primary]')
  .replace(/\bbandStrip\(b\)/g, 'this.bandStrip(b)')
  .replace(/for \(b in 0 until n\)/g, 'for (let b = 0; b < n; b++)')
  .replace(/minOf\(([^,]+), ([^)]+)\) > maxOf\(([^,]+), ([^)]+)\)/g, 'Math.min($1, $2) > Math.max($3, $4)')
  .replace(/\breturn out\b/g, 'return out');
assert.doesNotMatch(spanSrc, /\bval\b|\bcoerce|until|minOf|maxOf|ArrayList|\badd\(/);
const spanBands = new Function('__ci', 'w', spanSrc);
function spans(st, w) {
  return spanBands.call(st, (v, lo, hi) => Math.min(Math.max(v, lo), hi), w);
}
function rw(x, y, width, height, extra = {}) {
  const o = { x, y, width, height, ...extra };
  return { optInt: (k, d) => (k in o ? o[k] : d), has: (k) => k in o, ...o };
}

test('跨段判定：按窗口与各段条带横向相交算，主段（中心所在段）排第一；贴边/单段/非多路档不误判', () => {
  const three = spanState(11520, 2160, true);
  assert.deepEqual(spans(three, rw(5479, 0, 3840, 2160)), [1, 2], '窗口2 跨输出2/3');
  assert.deepEqual(spans(three, rw(0, 0, 3840, 2160)), [0], '段内常窗只有自己');
  assert.deepEqual(spans(three, rw(0, 0, 11520, 2160)), [1, 0, 2], '整幅铺满：主段居中排第一，其余按段序');
  assert.deepEqual(spans(three, rw(3000, 0, 1500, 2160)), [0, 1], '只跨 0/1 段');
  assert.deepEqual(spans(three, rw(7680, 0, 3840, 2160)), [2], '正好贴 7680 边界不算跨段');
  assert.deepEqual(spans(spanState(11520, 2160, false), rw(5479, 0, 3840, 2160)), [0], '非多路档恒单段');
  assert.deepEqual(spans(spanState(7680, 2160, true), rw(3840, 0, 3840, 2160)), [1], '两路 7680 档不跨段');
});

test('副本键与基窗还原：#b<段号> 后缀只认一遍，主 winId 原样返回', () => {
  const isRepSrc = method('isSpanReplicaKey')
    .replace(/\bval\b/g, 'const ')
    .replace(/\bSPAN_REPLICA_SEP\b/g, 'this.SEP')
    .replace(/id\.substring\(([^)]+)\)\.toIntOrNull\(\) != null/, '__isInt(id.slice($1))');
  assert.doesNotMatch(isRepSrc, /\bval\b|SPAN_REPLICA_SEP|toIntOrNull|substring/);
  const isRep = new Function('__isInt', 'id', isRepSrc);
  const baseSrc = method('spanBaseWinId')
    .replace(/\bSPAN_REPLICA_SEP\b/g, 'this.SEP')
    .replace(/\bisSpanReplicaKey\(id\)/g, 'this.isSpanReplicaKey(id)');
  const baseOf = new Function('id', baseSrc);
  const helper = {
    SEP: '#b',
    isSpanReplicaKey(id) { return isRep.call(this, (s) => /^\d+$/.test(s), id); },
  };
  assert.equal(helper.isSpanReplicaKey('win_1795577433267#b1'), true);
  assert.equal(helper.isSpanReplicaKey('win_1795577433267#b2'), true);
  assert.equal(helper.isSpanReplicaKey('win_1795577433267'), false);
  assert.equal(helper.isSpanReplicaKey('#b1'), false, '没有主窗 ID 不算副本');
  assert.equal(helper.isSpanReplicaKey('win_1#bx'), false);
  assert.equal(baseOf.call(helper, 'win_1795577433267#b1'), 'win_1795577433267');
  assert.equal(baseOf.call(helper, 'win_1795577433267'), 'win_1795577433267');
  assert.match(main, /private fun spanReplicaKey\(winId: String, band: Int\): String = "\$winId\$SPAN_REPLICA_SEP\$band"/);
  assert.match(main, /private fun replicaWinJson\(w: JSONObject, band: Int\): JSONObject =\s+JSONObject\(w\.toString\(\)\)\.apply \{ put\("_band", band\) \}/,
    '副本 JSON 深拷并打 _band 标记');
  assert.match(method('bandOfWindow'), /if \(w\.has\("_band"\)\) return w\.optInt\("_band", 0\)\.coerceIn\(0, MAX_BANDS - 1\)/,
    '副本 _band 优先于中心 x 定段');
});

test('跨段切片几何：整窗尺寸按各段条带偏移，段边界连续拼接（输出2 3840×2160 / 输出3 1280×720）', () => {
  G.designW = 11520; G.designH = 2160;
  const three = { bandCount: 3, designW: 11520, designH: 2160 };
  // 窗口2 x=5479 w=3840 主段 band1：整窗在 band1 里从 1639 起，右侧 2201 像素被 band1 屏根裁掉
  assert.deepEqual(geom(rw(5479, 0, 3840, 2160), strip(three, 1), [3840, 2160], true),
    [1639, 0, 3840, 2160]);
  // 同一窗在 band2（1280×720）：整窗左移 734 出界，露出的 1280 宽正好接上 band1 切走的 2201/3≈734
  assert.deepEqual(geom(rw(5479, 0, 3840, 2160), strip(three, 2), [1280, 720], true),
    [-734, 0, 1280, 720]);
  // 设计坐标切片宽度守恒：band1 露出 3840-1639=2201 设计像素，band2 露出 (1280-734)×3≈1638，加起来≈一整窗 3840
  const b1Visible = 3840 - 1639;
  const b2Visible = Math.round((1280 - 734) * 3);
  assert.ok(Math.abs(b1Visible + b2Visible - 3840) <= 3, '两段露出的设计像素加起来正好是一整窗宽');
});

test('建窗挂副本：主段 mountWindowView 之后每个相交段各挂一份，缺屏段跳过不建', () => {
  const cwv = method('createWindowView');
  assert.match(cwv, /mountWindowView\(winId, w, root\)/);
  assert.match(cwv, /if \(!multiBand\) return/);
  assert.match(cwv, /for \(b in spanBands\(w\)\) \{[\s\S]*?if \(b == primary\) continue[\s\S]*?val rRoot = bandRoot\(b\)[\s\S]*?if \(rRoot == null\) \{[\s\S]*?continue[\s\S]*?val rk = spanReplicaKey\(winId, b\)[\s\S]*?val rw = replicaWinJson\(w, b\)[\s\S]*?mountWindowView\(rk, rw, rRoot\)/);
  const mwv = method('mountWindowView');
  assert.match(mwv, /val \(x, y, width, height\) = windowGeom\(w\)/);
  assert.match(mwv, /"HDMI"  -> createHdmiView\(winId, w, content\)/);
  assert.match(mwv, /createVideoWindowView\(winId, w, content\)/);
  assert.match(mwv, /root\.addView\(container, params\)/);
  assert.match(mwv, /windowViews\[winId\] = container/);
  assert.match(mwv, /windowContentSigs\[winId\] = contentSignature\(content\)/);
  assert.match(mwv, /windowConfigForOverlay\[winId\] = w/);
});

test('跨段窗不进共享解码组；原配置残留旧副本/副本缺位都算结构变化回整屏重建', () => {
  assert.match(main, /videoPlan\.filter \{ bandOfWindow\(it\.win\) == b && spanBands\(it\.win\)\.size <= 1 \}[\s\S]*?\.groupBy \{ it\.folderId!! \}/,
    '建组排除跨段窗');
  assert.match(main, /return videoPlan\.filter \{ bandOfWindow\(it\.win\) == b && spanBands\(it\.win\)\.size <= 1 \}[\s\S]*?\.groupBy \{ it\.folderId!! \}\.filterValues \{ it\.size >= 2 \}/,
    '原地校验同一口径');
  const wpm = method('windowParentMismatch');
  assert.match(wpm, /val wantBands = spanBands\(w\)\.filter \{ it != primary \}/);
  assert.match(wpm, /for \(b in wantBands\) \{[\s\S]*?if \(rRoot == null\) \{[\s\S]*?if \(rv != null\) return true[\s\S]*?else if \(rv == null \|\| rv\.parent !== rRoot\) \{[\s\S]*?return true/);
  assert.match(wpm, /val prefix = "\$winId\$SPAN_REPLICA_SEP"[\s\S]*?if \(b !in wantBands\) return true/, '旧副本不再跨那段也要重建清掉');
});

test('跨段副本跟随播放：整格换清单/点播/推下一支/试播/归还全部镜像，副本静音靠 1s 对账对齐', () => {
  const pf = method('playFolderInWindow');
  assert.match(pf, /if \(isSpanReplicaKey\(winId\)\) \{\s+val base = spanBaseWinId\(winId\)\s+if \(windowPlayers\.containsKey\(base\)\) playFolderInWindow\(base, folderId, scenes\)\s+return\s+\}/,
    '副本被单独调用时转给主窗');
  assert.match(pf, /mirrorFolderToReplicas\(winId, folderId, playlist, ps, clock\)/);
  const mir = method('mirrorFolderToReplicas');
  assert.match(mir, /val keys = spanReplicaKeysOf\(winId\)/);
  assert.match(mir, /rp\.volume = 0f/, '副本静音，只有主窗出声');
  assert.match(mir, /rp\.setMediaItems\(playlist, clock\.index\.coerceIn\(0, playlist\.size - 1\), clock\.positionMs\)/);
  assert.match(mir, /rp\.repeatMode = repeat/);
  assert.match(mir, /ensureSpanSyncTick\(\)/);

  const tick = method('ensureSpanSyncTick');
  assert.match(tick, /if \(isSpanReplicaKey\(winId\)\) continue/);
  assert.match(tick, /val keys = spanReplicaKeysOf\(winId\)/);
  assert.match(tick, /wrong \|\| kotlin\.math\.abs\(drift\) > SPAN_REPLICA_DRIFT_MS/);
  assert.match(tick, /rp\.seekTo\(idx, pos\)/);
  assert.match(tick, /if \(!any\) \{\s+spanSyncTick = null\s+return\s+\}/);

  const pm = method('playMaterialIn');
  assert.match(pm, /if \(isSpanReplicaKey\(winId\)\) \{[\s\S]*?playMaterialIn\(base, file, folderKey, filename\)/);
  assert.match(pm, /for \(rk in spanReplicaKeysOf\(winId\)\) \{[\s\S]*?rp\.volume = 0f[\s\S]*?onDemandFolders\[rk\] = folderKey[\s\S]*?onDemandFiles\[rk\] = file\.absolutePath/);
  assert.match(method('restoreOnDemandMaterials'), /if \(isSpanReplicaKey\(winId\)\) \{\s+\/\/ 跨段副本的点播账由主窗恢复时一并清/);

  assert.match(method('advancePanelFolder'), /for \(rk in spanReplicaKeysOf\(leaderWinId\)\) \{\s+windowPlayers\[rk\]\?\.seekToNextMediaItem\(\)\s+\}/);

  const arm = method('armPreview');
  assert.match(arm, /for \(rk in spanReplicaKeysOf\(winId\)\) \{[\s\S]*?rp\.setMediaItems\(listOf\(MediaItem\.fromUri\(Uri\.fromFile\(file\)\)\)\)[\s\S]*?rp\.volume = 0f[\s\S]*?rp\.repeatMode = Player\.REPEAT_MODE_OFF[\s\S]*?rp\.prepare\(\)/);
  assert.match(method('endPreview'), /for \(rk in spanReplicaKeysOf\(st\.winId\)\) \{[\s\S]*?rp\.setMediaItems\(st\.items, st\.itemIndex, st\.positionMs\)[\s\S]*?rp\.volume = 0f/);
  assert.match(method('startGroupPreview'), /for \(rk in spanReplicaKeysOf\(st\.winId\)\) windowPlayers\[rk\]\?\.seekTo\(0\)/);
});

test('副本不冒充「挑哪扇窗」：各选窗入口/点播/派对/试播排除副本键，原地更新带副本几何', () => {
  assert.match(method('previewTarget'), /!isSpanReplicaKey\(it\) && windowPlayers\.containsKey\(it\)/);
  assert.match(method('materialWindowOn'), /!isSpanReplicaKey\(it\.key\)/);
  assert.match(method('sceneWindowOn'), /!isSpanReplicaKey\(it\)/);
  assert.match(method('anyPlayerWindowOn'), /!isSpanReplicaKey\(it\.key\)/);
  const party = method('applyPartySceneMaterials');
  assert.match(party, /rootOfWinView\(it\) === root && windowPlayers\.containsKey\(it\) && !isSpanReplicaKey\(it\)/);
  const remote = method('applyRemoteMaterial');
  assert.match(remote, /val picks = videoSurfaces\.keys\s+\.filter \{ windowPlayers\.containsKey\(it\) && !isSpanReplicaKey\(it\) \}/);
  assert.match(method('applyHdmiVisibility'), /val mine = winModes\[spanBaseWinId\(winId\)\] \?: 1/);
  assert.match(method('refreshWindowStatusOverlays'), /if \(isSpanReplicaKey\(winId\)\) continue/);

  const live = method('applyLiveWindowUpdate');
  assert.match(live, /for \(b in spanBands\(w\)\) \{[\s\S]*?val rk = spanReplicaKey\(winId, b\)[\s\S]*?videoSurfaces\[rk\]\?\.winJson = rw[\s\S]*?applyWindowLook\(it, rw\)/);
  assert.match(method('applyWindowLook'), /val \(x, y, wd, ht\) = windowGeom\(w\)[\s\S]*?c\.alpha = w\.optDouble\("opacity", 1\.0\)/);
});

console.log(`\n${checks} N-band adaptive selftest checks passed`);
