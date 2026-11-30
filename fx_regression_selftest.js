'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(
  path.join(__dirname, 'app', 'src', 'main', 'java', 'com', 'xvj', 'app', 'MainActivity.kt'),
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

test('五色覆盖均为 50% 透明，素材纹理与明暗仍可见', () => {
  const color = method('applyFxColor');
  const layers = [...color.matchAll(/FxColor\.(RED|ICE_BLUE|GREEN|MAGENTA|GOLD)\.code -> Color\.argb\((\d+), (\d+), (\d+), (\d+)\)/g)];
  assert.deepEqual(layers.map(layer => layer[1]), ['RED', 'ICE_BLUE', 'GREEN', 'MAGENTA', 'GOLD']);
  assert.ok(layers.every(layer => Number(layer[2]) === 128));
  assert.doesNotMatch(color, /Color\.rgb\(/);
});

test('原色与黑白不生成彩色覆盖，黑白仍只对素材去色', () => {
  const color = method('applyFxColor');
  assert.match(color, /val mono = fxColorCode == FxColor\.MONO\.code/);
  assert.match(color, /applyMonoEffect\(flSurface, mono\)/);
  assert.match(color, /applyMonoEffect\(auxRoot, mono\)/);
  assert.doesNotMatch(color, /FxColor\.(?:ORIGINAL|MONO)\.code ->/);
  assert.match(color, /else -> 0/);
});

console.log(`fx regression selftest: ${checks} checks passed`);
