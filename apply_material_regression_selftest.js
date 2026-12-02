const fs = require('fs');
const path = require('path');
const assert = require('assert');

const source = fs.readFileSync(path.join(__dirname, 'app/src/main/java/com/xvj/app/MainActivity.kt'), 'utf8');

function methodBody(name) {
  const start = source.indexOf(`private fun ${name}(`);
  assert.ok(start >= 0, `${name} 必须存在`);
  const bodyStart = source.indexOf('{', start);
  let depth = 0;
  let bodyEnd = -1;
  for (let i = bodyStart; i < source.length; i++) {
    if (source[i] === '{') depth++;
    if (source[i] === '}' && --depth === 0) {
      bodyEnd = i;
      break;
    }
  }
  assert.ok(bodyEnd > bodyStart, `${name} 方法体必须完整`);
  return source.slice(bodyStart + 1, bodyEnd);
}

const method = methodBody('applyRemoteMaterial');
const windowOn = methodBody('materialWindowOn');
const anyPlayerOn = methodBody('anyPlayerWindowOn');
const playIn = methodBody('playMaterialIn');

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`ok ${passed} - ${name}`);
}

test('all 口径在主副两块根上各找同目录素材窗', () => {
  assert.match(method, /if \(target == "all"\)/);
  assert.match(method, /roots\.mapNotNull \{ root -> materialWindowOn\(folderKey, root\) \}/);
  assert.match(method, /picks\.forEach \{ playMaterialIn\(it, file, folderKey, filename\) \}/);
});

test('同目录窗口优先共享组基准且只认有解码器的窗', () => {
  assert.match(windowOn, /it\.value\.folderKey == folderKey/);
  assert.match(windowOn, /rootOfWinView\(it\.key\) === root/);
  assert.match(windowOn, /windowPlayers\.containsKey\(it\.key\)/);
  assert.match(windowOn, /onFolder\.firstOrNull \{ winShareGroup\[it\]\?\.leaderId == it \}/);
});

test('同目录没有素材窗时退回该屏通用素材窗', () => {
  assert.match(method, /materialWindowOn\(folderKey, root\) \?: anyPlayerWindowOn\(root\)/);
  assert.match(method, /roots\.firstNotNullOfOrNull \{ root -> anyPlayerWindowOn\(root\) \}/);
  assert.match(anyPlayerOn, /rootOfWinView\(it\.key\) === root && windowPlayers\.containsKey\(it\.key\)/);
});

test('旧版 main/second 仍按目标屏优先、另一块兜底', () => {
  assert.match(method, /val preferred: ViewGroup\? = if \(target == "second"\) auxRoot else flSurface/);
  assert.match(method, /val alternate: ViewGroup\? = if \(target == "second"\) flSurface else auxRoot/);
  assert.match(method, /listOfNotNull\(preferred, alternate\)\.distinct\(\)/);
  assert.match(method, /所选屏没有素材窗，改落/);
});

test('两块屏都没有可播素材窗时保持 CONFLICT', () => {
  assert.match(method, /主副屏都没有可播的素材窗/);
  assert.match(method, /publishAck\(cmdId, false, "CONFLICT"\)/);
  assert.match(method, /if \(fallback == null\)/);
  assert.match(method, /if \(winId == null\)/);
});

test('换片只在拿到播放器后进行，日志带实际窗口与屏', () => {
  assert.match(playIn, /val player = windowPlayers\[winId\] \?: return/);
  assert.match(playIn, /player\.setMediaItems\(listOf\(MediaItem\.fromUri\(Uri\.fromFile\(file\)\)\)\)/);
  assert.match(playIn, /val screen = if \(rootOfWinView\(winId\) === flSurface\) "主屏" else "副屏"/);
  assert.match(playIn, /窗口 \$winId（\$screen）/);
});

test('all 与旧口径落地后都回成功回执', () => {
  assert.match(method, /picks\.forEach \{ playMaterialIn\(it, file, folderKey, filename\) \}\s+publishAck\(cmdId, true\)/);
  assert.match(method, /playMaterialIn\(fallback, file, folderKey, filename\)\s+publishAck\(cmdId, true\)/);
  assert.match(method, /playMaterialIn\(winId, file, folderKey, filename\)\s+publishAck\(cmdId, true\)/);
});

console.log(`\n${passed} 项素材点播回归全部通过`);
