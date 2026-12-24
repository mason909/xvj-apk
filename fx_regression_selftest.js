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
  .replace(/for \(b in 0 until outputBandCount\)/g, 'for (let b = 0; b < 3; b++)')
  .replace(/\bbandRoot\(b\)/g, 'this.bandRoot(b)')
  .replace(/\b(flSurface|auxRoot|aux2Root|applyFxStrobe|applyFxCurtain|panelBlackoutOn|fxBlackout|fxStrobeHz|fxStrobeOn|strobeFlashArgb|effectiveStrobeCode)\b/g, 'this.$1');
assert.doesNotMatch(body, /\bif\b|\bval\b|\bmaxOf\b|\d+f\b|\buntil\b/);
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
    aux2Root: 'aux2',
    bandRoot(b) { return [this.flSurface, this.auxRoot, this.aux2Root][b]; },
    panelBlackoutOn: false,
    fxBlackout: 0,
    fxStrobeHz: 8,
    fxStrobeOn: true,
    // 取色函数按 Kotlin 同口径桩一份：DMX 持有频闪时回到白帧码 0
    dmxHoldsStrobe: false,
    fxStrobeColorCode: 0,
    effectiveStrobeCode: function () { return this.dmxHoldsStrobe ? 0 : this.fxStrobeColorCode; },
    strobeFlashArgb: function (code) { return code === 0 ? 'white' : 'code' + code; },
    applyFxStrobe: (root, band, alpha, argb) => calls.push(['strobe', root, band, alpha, argb]),
    applyFxCurtain: (root, band, alpha) => calls.push(['black', root, band, alpha]),
    ...overrides,
  };
  update.call(state);
  return calls;
}

test('频闪亮帧为不透明白色，主副屏及三路右段同步', () => {
  assert.deepEqual(render(), [
    ['strobe', 'main', 0, 1, 'white'],
    ['strobe', 'aux', 1, 1, 'white'],
    ['strobe', 'aux2', 2, 1, 'white'],
    ['black', 'main', 0, 0],
    ['black', 'aux', 1, 0],
    ['black', 'aux2', 2, 0],
  ]);
});

test('闪色带选中红/黑后亮帧换成该色，暗帧仍是画面本身', () => {
  assert.equal(render({ fxStrobeColorCode: 2 })[0][4], 'code2');
  assert.equal(render({ fxStrobeColorCode: 1, fxStrobeOn: false })[0][3], 0);
});

test('DMX 驱动频闪时闪帧回到白，不跟随 PAD 闪色带', () => {
  assert.equal(render({ dmxHoldsStrobe: true, fxStrobeColorCode: 4 })[0][4], 'white');
});

test('频闪暗帧撤掉白色，不误按黑场基线压成透明', () => {
  const calls = render({ fxStrobeOn: false });
  assert.deepEqual(calls.map(c => c[3]), [0, 0, 0, 0, 0, 0]);
});

test('黑色黑场独立保持并压住白色频闪', () => {
  const calls = render({ fxBlackout: 0.5 });
  assert.deepEqual(calls.map(c => c[3]), [1, 1, 1, 0.5, 0.5, 0.5]);
});

test('墙板全关始终全黑且不闪白', () => {
  const calls = render({ panelBlackoutOn: true });
  assert.deepEqual(calls.map(c => c[3]), [0, 0, 0, 1, 1, 1]);
});

test('频闪按下第一帧就是亮帧：先同步点亮，第一个半周期后才翻暗', () => {
  const strobe = method('restartFxStrobe');
  assert.match(strobe, /fxStrobeOn = true\s+updateFxCurtains\(\)/,
    '启动必须先落亮帧，不能等帧回调');
  assert.ok(strobe.indexOf('fxStrobeOn = true') < strobe.indexOf('postFrameCallback'),
    '点亮必须早于挂帧回调');
  assert.match(strobe, /if \(fxStrobeHz <= 0f\) \{\s+fxStrobeOn = false\s+updateFxCurtains\(\)/,
    '只有释放才置暗');
  assert.match(strobe, /if \(fxStrobeNextNs == 0L\) \{\s*\/\/[^\n]*\n\s*fxStrobeNextNs = frameTimeNanos \+ halfNs/,
    '首帧只定相位，不得当帧翻转');
  assert.doesNotMatch(strobe, /fxStrobeNextNs = frameTimeNanos\s*$/m,
    '旧写法首帧立刻翻转会把亮帧吞掉');
});

test('释放频闪回到独立黑场基线', () => {
  const calls = render({ fxStrobeHz: 0, fxStrobeOn: true });
  assert.deepEqual(calls.map(c => c[3]), [0, 0, 0, 0, 0, 0]);
});

test('每段各有一份白色层与黑色层，收屏清空该段旧引用，重建重放后重排', () => {
  assert.match(source, /private val bands = Array\(MAX_BANDS\) \{ BandState\(\) \}/);
  for (const field of ['panelBlackout', 'fxColor', 'fxStrobe', 'fxCurtain']) {
    assert.match(source, new RegExp(`var ${field}: View\\? = null`));
  }
  const dismiss = method('dismissBand');
  assert.match(dismiss, /st\.panelBlackout = null/);
  assert.match(dismiss, /st\.fxStrobe = null/);
  assert.match(dismiss, /st\.fxCurtain = null/);
  assert.match(dismiss, /st\.fxColor = null/);
  assert.match(method('dismissAuxPresentation'), /dismissBand\(1\)/);
  assert.match(method('applyFxStrobe'), /setBackgroundColor\(argb\)/);
  assert.match(method('applyFxStrobe'), /if \(v\.tag != argb\)/);
  assert.match(method('applyFxStrobe'), /ViewGroup\.LayoutParams\.MATCH_PARENT/);
  assert.match(method('applyFxCurtain'), /setBackgroundColor\(Color\.BLACK\)/);
  assert.match(source, /fx\.onWindowsRebuilt\(\)\s+restackFxLayers\(\)/);
});

test('层级保持白色频闪在黑色幕布之下', () => {
  const stack = method('restackFxLayers');
  const white = stack.indexOf('bands[b].fxStrobe?.bringToFront()');
  const black = stack.indexOf('bands[b].fxCurtain?.bringToFront()');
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
  assert.match(targets, /val overlayTint = hdmiMaterialLayers\.values\.mapNotNull \{/,
    '点歌窗素材叠层要和素材窗同一口径染色');
  assert.match(targets, /windowViews\.values\.filter \{ it\.parent === root \} \+ overlayTint \+ listOfNotNull\(logo\.canvas\)/);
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
  assert.match(method('restackFxLayers'), /for \(b in 0 until n\) bands\[b\]\.fxColor\?\.bringToFront\(\)\s*for \(b in 0 until n\) bands\[b\]\.gift\.container\?\.bringToFront\(\)/);
});

test('原色与黑白不生成彩色覆盖，黑白仍只对素材去色', () => {
  const color = method('applyFxColor');
  assert.match(color, /val mono = fxColorCode == FxColor\.MONO\.code/);
  assert.match(color, /for \(b in 0 until outputBandCount\) \{[\s\S]*?val root = bandRoot\(b\) \?: continue[\s\S]*?applyMonoEffect\(root, mono\)/);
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

test('闪色线序：枚举 0 白 1 黑 2 红 3 冰蓝 4 绿 5 玫红 6 金，越界夹回白', () => {
  const enums = /enum class FxStrobeColor\(val code: Int\) \{\s*([\s\S]*?)\n\}/.exec(fxSource)[1];
  const codes = [...enums.matchAll(/(\w+)\((\d)\)/g)].map(m => [m[1], Number(m[2])]);
  assert.deepEqual(codes, [
    ['WHITE', 0], ['BLACK', 1], ['RED', 2], ['ICE_BLUE', 3], ['GREEN', 4], ['MAGENTA', 5], ['GOLD', 6],
  ]);
  assert.match(fxSource, /enum class FxKind \{[^}]*STROBE_COLOR/);
  assert.match(fxSource, /FxKind\.STROBE_COLOR -> Math\.round\(value\)\.takeIf \{ it in 0\.\.FxStrobeColor\.values\(\)\.size \} \?: 0/);
  assert.match(fxSource, /fun onStrobeColor\(code: Int\)/);
});

test('闪色走 sink 且只认表内码，DMX 通道表不含闪色', () => {
  const lands = [...fxSource.matchAll(/FxKind\.STROBE_COLOR -> sink\.onStrobeColor\(\s*([\s\S]*?)\n\s*\)/g)];
  assert.equal(lands.length, 2, 'land 与 emit 各一处');
  assert.ok(lands.every(l => /FxStrobeColor\.values\(\)\.firstOrNull \{ it\.code == raw \}\?\.code \?: FxStrobeColor\.WHITE\.code/.test(l[1])));
  const channels = /val DMX_FX_CHANNELS = mapOf\(([\s\S]*?)\n\)/.exec(fxSource)[1];
  assert.doesNotMatch(channels, /STROBE_COLOR/);
});

test('闪色是偏好：全关/断信释放特效仍保留，不跟着回白', () => {
  assert.match(/fun releaseAll\(\) \{([\s\S]*?)\n    \}/.exec(fxSource)[1], /if \(kind == FxKind\.STROBE_COLOR\) continue/);
  assert.match(/fun clearRemote\(\) \{([\s\S]*?)\n    \}/.exec(fxSource)[1], /if \(kind == FxKind\.STROBE_COLOR\) continue/);
  assert.match(fxSource, /fun ownerOf\(kind: FxKind\): FxOwner\? = appliedOwner\[kind\]/);
});

test('闪帧取色与 PAD 闪色带同色系，白兜底；命令侧 0~6 才落地', () => {
  const table = /private fun strobeFlashArgb\(code: Int\): Int = when \(code\) \{([\s\S]*?)\n    \}/.exec(source)[1];
  const rgb = [...table.matchAll(/FxStrobeColor\.(\w+)\.code -> Color\.argb\((\d+), (\d+), (\d+), (\d+)\)/g)];
  assert.deepEqual(rgb.map(m => m[1]), ['BLACK', 'RED', 'ICE_BLUE', 'GREEN', 'MAGENTA', 'GOLD']);
  assert.ok(rgb.every(m => Number(m[2]) === 255));
  assert.equal(Number(rgb.find(m => m[1] === 'BLACK')[3]), 0);
  assert.match(table, /else -> Color\.WHITE/);
  const cmd = source.slice(source.indexOf('val kindName = cmd.optString("kind"'), source.indexOf('val raw = FxController.rawOf(kind, value)'));
  assert.match(cmd, /\(kind == FxKind\.COLOR \|\| kind == FxKind\.STROBE_COLOR\) &&/);
  assert.match(cmd, /value !in 0f\.\.6f/);
});

test('闪色落到 sink 后立刻重排幕布，日志能读出人话', () => {
  assert.match(source, /override fun onStrobeColor\(code: Int\) \{\s+fxStrobeColorCode = code\s+updateFxCurtains\(\)/);
  assert.match(source, /FxKind\.STROBE_COLOR -> FxStrobeColor\.values\(\)\.firstOrNull \{ it\.code == raw \}\?\.name \?: "白"/);
});

test('频闪跟帧时钟走，特效命令跳过命令队列直达执行', () => {
  const strobe = method('restartFxStrobe');
  assert.match(strobe, /Choreographer\.FrameCallback/);
  assert.match(strobe, /postFrameCallback/);
  assert.doesNotMatch(strobe, /postDelayed/);
  assert.match(strobe, /500_000_000\.0 \/ fxStrobeHz/);
  assert.match(source, /import android\.view\.Choreographer\n/);
  assert.match(source, /mqttHandler\.postAtFrontOfQueue \{\s+if \(exited\)/);
  assert.match(source, /mqttHandler\.postAtFrontOfQueue \{\s+if \(clearTs > 0\) fxClearTs = maxOf\(fxClearTs, clearTs\)/);
});

test('乱序保护：PAD 松手停止不等回执，箱子按时间戳丢弃旧命令', () => {
  assert.match(source, /private val fxLastCmdTs = HashMap<FxKind, Long>\(\)/);
  assert.match(source, /private var fxClearTs = 0L/);
  assert.match(source, /val cmdTs = cmd\.optLong\("ts", 0L\)/);
  assert.match(source, /if \(cmdTs > 0 && \(cmdTs < lastTs \|\| cmdTs < fxClearTs\)\)/,
    '每通道只认更新的时间戳，全释放是地板');
  assert.match(source, /乱序旧命令丢弃/, '丢弃要留日志');
  assert.match(source, /if \(cmdTs > 0\) fxLastCmdTs\[kind\] = cmdTs/, '校验通过即记时间戳');
  assert.match(source, /if \(clearTs > 0\) fxClearTs = maxOf\(fxClearTs, clearTs\)/,
    'fx_clear 抬高地板，清理前发出的特效命令晚到也不生效');
});

console.log(`fx regression selftest: ${checks} checks passed`);
