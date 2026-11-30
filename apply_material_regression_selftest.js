const fs = require('fs');
const path = require('path');
const assert = require('assert');

const source = fs.readFileSync(path.join(__dirname, 'app/src/main/java/com/xvj/app/MainActivity.kt'), 'utf8');
const methodStart = source.indexOf('private fun applyRemoteMaterial(');
assert.ok(methodStart >= 0, 'applyRemoteMaterial 必须存在');
const bodyStart = source.indexOf('{', methodStart);
let depth = 0;
let bodyEnd = -1;
for (let i = bodyStart; i < source.length; i++) {
  if (source[i] === '{') depth++;
  if (source[i] === '}' && --depth === 0) {
    bodyEnd = i;
    break;
  }
}
assert.ok(bodyEnd > bodyStart, 'applyRemoteMaterial 方法体必须完整');
const method = source.slice(bodyStart + 1, bodyEnd);

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`ok ${passed} - ${name}`);
}

test('目标屏优先，另一块屏只作后备', () => {
  assert.match(method, /val preferred: ViewGroup\? = if \(target == "second"\) auxRoot else flSurface/);
  assert.match(method, /val alternate: ViewGroup\? = if \(target == "second"\) flSurface else auxRoot/);
  assert.match(method, /val roots = listOfNotNull\(preferred, alternate\)\.distinct\(\)/);
  assert.match(method, /val winId = roots\.firstNotNullOfOrNull \{ root ->/);
});

test('先在所选屏找目标格，共享组优先基准窗', () => {
  const selection = method.slice(method.indexOf('val winId = roots.firstNotNullOfOrNull'), method.indexOf('val player = winId'));
  assert.match(selection, /it\.value\.folderKey == folderKey/);
  assert.match(selection, /rootOfWinView\(it\.key\) === root/);
  assert.match(selection, /windowPlayers\.containsKey\(it\.key\)/);
  assert.match(selection, /onFolder\.firstOrNull \{ winShareGroup\[it\]\?\.leaderId == it \}/);
});

test('所选屏没有目标格时先用该屏其他素材窗', () => {
  const selection = method.slice(method.indexOf('val winId = roots.firstNotNullOfOrNull'), method.indexOf('val player = winId'));
  assert.ok(selection.indexOf('onFolder.firstOrNull { winShareGroup') < selection.indexOf('?: videoSurfaces.entries'));
  assert.match(selection, /rootOfWinView\(it\.key\) === root && windowPlayers\.containsKey\(it\.key\)/);
});

test('单素材屏房间可跨屏兜底，重复根会去重', () => {
  assert.match(method, /listOfNotNull\(preferred, alternate\)\.distinct\(\)/);
  assert.match(method, /roots\.firstNotNullOfOrNull/);
  assert.doesNotMatch(method, /if \(preferred == null\)/);
});

test('主副屏都没有可播素材窗时保持 CONFLICT', () => {
  assert.match(method, /if \(winId == null \|\| player == null\)/);
  assert.match(method, /publishAck\(cmdId, false, "CONFLICT"\)/);
  assert.match(method, /主副屏都没有可播的素材窗/);
});

test('跨屏兜底记录实际落点，日志与播放目标一致', () => {
  assert.match(method, /val actualRoot = rootOfWinView\(winId\)/);
  assert.match(method, /val screen = if \(actualRoot === flSurface\) "主屏" else "副屏"/);
  assert.match(method, /if \(actualRoot !== preferred\)/);
  assert.match(method, /所选屏没有素材窗，改落\$\{screen\}/);
  assert.match(method, /窗口 \$winId（\$screen）/);
});

test('只有真正取得播放器后才换片并回成功', () => {
  assert.ok(method.indexOf('if (winId == null || player == null)') < method.indexOf('player.setMediaItems'));
  assert.match(method, /player\.setMediaItems\(listOf\(MediaItem\.fromUri\(Uri\.fromFile\(file\)\)\)\)/);
  assert.match(method, /publishAck\(cmdId, true\)/);
});

console.log(`\n${passed} 项素材点播回归全部通过`);
