'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(
  path.join(__dirname, 'app', 'src', 'main', 'java', 'com', 'xvj', 'app', 'MainActivity.kt'),
  'utf8'
);
const fxSource = fs.readFileSync(
  path.join(__dirname, 'app', 'src', 'main', 'java', 'com', 'xvj', 'app', 'FxController.kt'),
  'utf8'
);

function method(name) {
  const signature = new RegExp(`private fun ${name}\\([^)]*\\)\\s*\\{`).exec(source);
  assert.ok(signature, `找不到 ${name}`);
  const start = signature.index + signature[0].length;
  let depth = 1;
  for (let i = start; i < source.length; i++) {
    if (source[i] === '{') depth++;
    if (source[i] === '}' && --depth === 0) return source.slice(start, i);
  }
  throw new Error(`${name} 括号未闭合`);
}

const body = method('updateFxCurtains')
  .replace(/\/\/[^\n]*/g, '')
  .replace(/\bval\b/g, 'const ')
  .replace(/\bmaxOf\(/g, 'Math.max(')
  .replace(/\b(\d+)f\b/g, '$1')
  .replace(/\bif \(([^)]*)\) ([^\n]+?) else ([^\n]+)/g, '(($1) ? ($2) : ($3))')
  .replace(/\b(flSurface|auxRoot|applyFxStrobe|applyFxCurtain|panelBlackoutOn|fxBlackout|fxStrobeHz|fxStrobeOn)\b/g, 'this.$1');
assert.doesNotMatch(body, /\bif\b|\bval\b|\bmaxOf\b|\d+f\b/);
const update = new Function(`return function() {${body}};`)();

let checks = 0;
function test(name, fn) {
  fn();
  checks++;
  console.log(`ok ${checks} - ${name}`);
}

function render(overrides = {}) {
  const calls = [];
  const state = {
    flSurface: 'main',
    auxRoot: 'aux',
    panelBlackoutOn: false,
    fxBlackout: 0,
    fxStrobeHz: 8,
    fxStrobeOn: true,
    applyFxStrobe: (root, isMain, alpha) => calls.push(['strobe', root, isMain, alpha]),
    applyFxCurtain: (root, isMain, alpha) => calls.push(['black', root, isMain, alpha]),
    ...overrides,
  };
  update.call(state);
  return calls;
}

test('频闪亮帧为不透明白色，主副屏同步', () => {
  assert.deepEqual(render(), [
    ['strobe', 'main', true, 1],
    ['strobe', 'aux', false, 1],
    ['black', 'main', true, 0],
    ['black', 'aux', false, 0],
  ]);
});

test('频闪暗帧撤掉白色，不误按黑场基线压成透明', () => {
  const calls = render({ fxStrobeOn: false });
  assert.deepEqual(calls.map(c => c[3]), [0, 0, 0, 0]);
});

test('黑色黑场独立保持并压住白色频闪', () => {
  const calls = render({ fxBlackout: 0.5 });
  assert.deepEqual(calls.map(c => c[3]), [1, 1, 0.5, 0.5]);
});

test('墙板全关始终全黑且不闪白', () => {
  const calls = render({ panelBlackoutOn: true });
  assert.deepEqual(calls.map(c => c[3]), [0, 0, 1, 1]);
});

test('释放频闪回到独立黑场基线', () => {
  const calls = render({ fxStrobeHz: 0, fxStrobeOn: true });
  assert.deepEqual(calls.map(c => c[3]), [0, 0, 0, 0]);
});

test('主副屏各有一份白色层与黑色层，重建重放清空副屏旧引用', () => {
  assert.match(source, /private var fxStrobeMain: View\? = null/);
  assert.match(source, /private var fxStrobeAux: View\? = null/);
  assert.match(source, /private var fxCurtainMain: View\? = null/);
  assert.match(source, /private var fxCurtainAux: View\? = null/);
  assert.match(method('applyFxStrobe'), /setBackgroundColor\(Color\.WHITE\)/);
  assert.match(method('applyFxStrobe'), /ViewGroup\.LayoutParams\.MATCH_PARENT/);
  assert.match(method('applyFxCurtain'), /setBackgroundColor\(Color\.BLACK\)/);
  const dismiss = method('dismissAuxPresentation');
  assert.match(dismiss, /fxStrobeAux = null/);
  assert.match(dismiss, /fxCurtainAux = null/);
  assert.match(source, /fx\.onWindowsRebuilt\(\)\s+restackFxLayers\(\)/);
});

test('层级保持白色频闪在黑色幕布之下', () => {
  const stack = method('restackFxLayers');
  const white = stack.indexOf('fxStrobeMain?.bringToFront()');
  const black = stack.indexOf('fxCurtainMain?.bringToFront()');
  assert.ok(white >= 0 && black > white);
  assert.match(method('applyFxStrobe'), /v\.bringToFront\(\)/);
  assert.match(method('applyFxCurtain'), /v\.bringToFront\(\)/);
});

test('五色先灰度化再线性加深，Android 12 起直接染素材与 LOGO', () => {
  const color = method('applyFxColor');
  const layers = [...color.matchAll(/FxColor\.(RED|ICE_BLUE|GREEN|MAGENTA|GOLD)\.code -> Color\.argb\((\d+), (\d+), (\d+), (\d+)\)/g)];
  assert.deepEqual(layers.map(layer => layer[1]), ['RED', 'ICE_BLUE', 'GREEN', 'MAGENTA', 'GOLD']);
  assert.ok(layers.every(layer => Number(layer[2]) === 255));
  const burn = method('applyLinearBurnEffect');
  const matrix = burn.match(/val matrix = ColorMatrix\(floatArrayOf\(([\s\S]*?)\)\)/);
  assert.ok(matrix);
  const coefficients = [...matrix[1].matchAll(/(\d+\.\d+)f/g)].map(match => Number(match[1]));
  assert.deepEqual(coefficients, [0.2126, 0.7152, 0.0722, 0.2126, 0.7152, 0.0722, 0.2126, 0.7152, 0.0722]);
  assert.match(burn, /0f, \(r - 1f\) \* 255f,/);
  assert.match(burn, /0f, \(g - 1f\) \* 255f,/);
  assert.match(burn, /0f, \(b - 1f\) \* 255f,/);
  const targets = method('applyFxColorLayer');
  assert.match(targets, /windowViews\.values\.filter \{ it\.parent === root \} \+ listOfNotNull\(logo\.canvas\)/);
  assert.match(targets, /Build\.VERSION\.SDK_INT >= 31\) \{\s*for \(view in targets\) applyLinearBurnEffect\(view, argb\)/);
});

test('RenderEffect 走设备存在的 createColorFilterEffect，黑白与五色都包 ColorMatrixColorFilter', () => {
  assert.doesNotMatch(source, /createColorMatrixEffect/);
  assert.match(source, /import android\.graphics\.ColorFilter\n/);
  assert.match(source, /import android\.graphics\.ColorMatrixColorFilter\n/);
  for (const name of ['applyMonoEffect', 'applyLinearBurnEffect']) {
    const body = method(name);
    assert.doesNotMatch(body, /createColorMatrixEffect/);
    assert.match(body, /getMethod\("createColorFilterEffect", ColorFilter::class\.java\)/);
    assert.match(body, /ColorMatrixColorFilter\(/);
  }
  assert.match(method('applyMonoEffect'), /ColorMatrixColorFilter\(ColorMatrix\(\)\.apply \{ setSaturation\(0f\) \}\)/);
  assert.match(method('applyLinearBurnEffect'), /ColorMatrixColorFilter\(matrix\)/);
});

test('线性加深白色高光呈目标色、黑位保持黑、红色素材不残留原色', () => {
  const color = method('applyFxColor');
  const red = Number(/FxColor\.RED\.code -> Color\.argb\(255, (\d+), (\d+), (\d+)\)/.exec(color)[1]);
  const green = Number(/FxColor\.RED\.code -> Color\.argb\(255, \d+, (\d+),/.exec(color)[1]);
  const blue = Number(/FxColor\.RED\.code -> Color\.argb\(255, \d+, \d+, (\d+)\)/.exec(color)[1]);
  const tint = [red / 255, green / 255, blue / 255];
  // ColorMatrix 的平移列以 0..255 计，换算回 0..1 再比较。
  const burn = (source, target) => source.map((channel, index) =>
    Math.max(0, 0.2126 * source[0] * 255 + 0.7152 * source[1] * 255 + 0.0722 * source[2] * 255
      + target[index] * 255 - 255) / 255);
  assert.deepEqual(burn([0, 0, 0], tint), [0, 0, 0]);
  assert.ok(burn([1, 1, 1], tint).every((channel, index) => Math.abs(channel - tint[index]) < 1e-12));
  const tinted = burn([0.2, 0.8, 0.4], tint);
  assert.ok(tinted[0] > 0 && tinted[1] === 0 && tinted[2] === 0);
});

test('Android 12 以下才保留整屏纯色回退，原色清除效果', () => {
  const layers = method('applyFxColorLayer');
  assert.match(layers, /if \(Build\.VERSION\.SDK_INT >= 31\)[\s\S]*?return\s*\}\s*if \(argb == 0\) return/);
  assert.match(layers, /v\.setBackgroundColor\(argb\)/);
  assert.match(method('applyLinearBurnEffect'), /if \(argb == 0\) null else/);
  assert.match(method('restackFxLayers'), /fxColorMain\?\.bringToFront\(\)\s*fxColorAux\?\.bringToFront\(\)\s*giftMain\.container\?\.bringToFront\(\)/);
});

test('原色与黑白不生成彩色覆盖，黑白仍只对素材去色', () => {
  const color = method('applyFxColor');
  assert.match(color, /val mono = fxColorCode == FxColor\.MONO\.code/);
  assert.match(color, /applyMonoEffect\(flSurface, mono\)/);
  assert.match(color, /applyMonoEffect\(auxRoot, mono\)/);
  assert.doesNotMatch(color, /FxColor\.(?:ORIGINAL|MONO)\.code ->/);
  assert.match(color, /else -> 0/);
});

test('跳动 120 BPM 一拍 500ms，峰值 110% 且首尾归 100%', () => {
  const cycle = Number(/BOUNCE_CYCLE_MS = (\d+)L/.exec(fxSource)[1]);
  const peak = Number(/BOUNCE_PEAK_SCALE = ([\d.]+)f/.exec(fxSource)[1]);
  assert.equal(cycle, 500);
  assert.equal(peak, 0.1);
  assert.match(fxSource, /1f - cos\(2f \* PI\.toFloat\(\) \* phase\)/);
  const scaleAt = ms => 1 + peak * (1 - Math.cos(2 * Math.PI * (ms % cycle) / cycle)) / 2;
  assert.ok(Math.abs(scaleAt(0) - 1) < 1e-6);
  assert.ok(Math.abs(scaleAt(250) - 1.1) < 1e-6);
  assert.ok(Math.abs(scaleAt(500) - 1) < 1e-6);
  assert.ok(scaleAt(125) > 1.04 && scaleAt(125) < 1.06);
});

test('BOUNCE 只走远端：FxKind/rawOf/sink 已接，DMX 通道表不含', () => {
  assert.match(fxSource, /enum class FxKind \{[^}]*BOUNCE/);
  assert.match(fxSource, /FxKind\.BOUNCE -> if \(value >= 0\.5f\) 255 else 0/);
  assert.match(fxSource, /fun onBounce\(on: Boolean\)/);
  assert.match(fxSource, /FxKind\.BOUNCE -> sink\.onBounce\(raw >= 128\)/);
  const channels = /val DMX_FX_CHANNELS = mapOf\(([\s\S]*?)\n\)/.exec(fxSource)[1];
  assert.doesNotMatch(channels, /BOUNCE/);
});

test('跳动缩放与 DMX ZOOM 相乘，关掉取消 tick 并归 1.0', () => {
  assert.match(method('applyFxTransforms'), /val scale = fxZoom \* fxBounceScale/);
  const restart = method('restartFxBounce');
  assert.match(restart, /fxBounceTick\?\.let \{ mqttHandler\.removeCallbacks\(it\) \}/);
  assert.match(restart, /if \(!fxBounceOn\) \{[\s\S]*?fxBounceScale = 1f/);
  assert.match(restart, /FxController\.bounceScaleAt\(SystemClock\.elapsedRealtime\(\) - fxBounceStartedAtMs\)/);
  assert.match(restart, /postDelayed\(this, 16L\)/);
  assert.match(source, /override fun onBounce\(on: Boolean\) \{\s+fxBounceOn = on\s+restartFxBounce\(\)/);
});

console.log(`fx regression selftest: ${checks} checks passed`);
