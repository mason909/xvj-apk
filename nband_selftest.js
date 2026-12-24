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

console.log(`\n${checks} N-band adaptive selftest checks passed`);
