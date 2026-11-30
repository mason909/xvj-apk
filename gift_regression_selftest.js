'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const main = fs.readFileSync(
  path.join(__dirname, 'app/src/main/java/com/xvj/app/MainActivity.kt'),
  'utf8'
);
const share = fs.readFileSync(
  path.join(__dirname, 'app/src/main/java/com/xvj/app/ShareCanvasView.kt'),
  'utf8'
);

function method(name) {
  const signature = new RegExp(`private fun ${name}\\(`).exec(main);
  assert.ok(signature, `找不到 ${name}`);
  const start = main.indexOf('{', signature.index);
  let depth = 1;
  for (let i = start + 1; i < main.length; i++) {
    if (main[i] === '{') depth++;
    if (main[i] === '}' && --depth === 0) return main.slice(start + 1, i);
  }
  throw new Error(`${name} 括号未闭合`);
}

let checks = 0;
function test(name, fn) {
  fn();
  checks++;
  console.log(`ok ${checks} - ${name}`);
}

const members = method('giftWindowMembers');
const applyMembers = method('applyGiftMembers');
const refresh = method('refreshGiftLayout');
const start = method('startGiftOn');
const stack = method('restackFxLayers');
const mono = method('applyMonoEffect');
const transform = method('applyWindowTransform');

test('礼物成员包含 A 幕、B 幕与点歌窗，排除纯色和视频输入', () => {
  assert.match(members, /setOf\("SCENE_A", "SCENE_B", "HDMI", "VIDEO"\)/);
  assert.match(members, /type\.isNotEmpty\(\) && type !in setOf/);
  assert.doesNotMatch(members, /"COLOR"/);
  assert.doesNotMatch(members, /"VIDEO_INPUT"/);
});

test('礼物只取当前根上仍可见的窗口，禁用窗和隐藏点歌窗不会残留', () => {
  assert.match(members, /view\.parent !== root/);
  assert.match(members, /view\.visibility != View\.VISIBLE/);
  assert.match(members, /enabledWindowsSorted\(it\)/);
  assert.match(method('applyHdmiVisibility'), /refreshGiftLayout\(scenes\)/);
});

test('默认全屏窗也能从视频窗口现场取得配置', () => {
  assert.match(members, /byId\[winId\] \?: videoSurfaces\[winId\]\?\.winJson/);
});

test('礼物逐窗复用普通素材的几何、crop、透明度、亮度和变换', () => {
  for (const pattern of [
    /windowGeom\(w\)/,
    /cropRect\(w\)/,
    /optDouble\("opacity"/,
    /optDouble\("brightness"/,
    /optDouble\("_masterB"/,
    /optInt\("rotation"/,
    /optString\("flip"/
  ]) assert.match(members, pattern);
});

test('礼物画布使用成员并集，成员坐标换到画布内部', () => {
  assert.match(applyMembers, /minX = minOf\(minX, m\.left\)/);
  assert.match(applyMembers, /maxY = maxOf\(maxY, m\.top \+ m\.height\)/);
  assert.match(applyMembers, /params\.leftMargin = minX/);
  assert.match(applyMembers, /params\.topMargin = minY/);
  assert.match(applyMembers, /it\.copy\(left = it\.left - minX, top = it\.top - minY\)/);
});

test('礼物不再按整屏宽高拉伸，容器只占窗口并集', () => {
  assert.match(start, /root\.addView\(container, FrameLayout\.LayoutParams\(1, 1\)/);
  assert.match(start, /val members = giftWindowMembers\(root, scenes\)/);
  assert.match(start, /if \(members\.isEmpty\(\)\) return false/);
  assert.doesNotMatch(start, /width = root\.width|height = root\.height/);
  assert.doesNotMatch(start, /winId = "gift"/);
});

test('窗口轻量更新、重建和点歌显隐都会重排礼物', () => {
  assert.match(method('applyLiveWindowUpdate'), /refreshGiftLayout\(scenes\)/);
  assert.match(method('createWindowsForScenes'), /refreshGiftLayout\(scenes\)/);
  assert.match(method('applyHdmiVisibility'), /refreshGiftLayout\(scenes\)/);
});

test('副屏断开时释放副屏礼物，重新接入可按活动文件补起', () => {
  assert.match(method('dismissAuxPresentation'), /stopGiftOn\(auxRoot, giftAux\)/);
  assert.match(method('resumeGiftRoots'), /giftMain\.file \?: giftAux\.file/);
  assert.match(method('resumeGiftRoots'), /if \(giftAux\.player == null\) startGiftOn\(auxRoot, giftAux, file, scenes\)/);
  assert.match(main, /var file: File\? = null/);
});

test('颜色层在礼物下方，白频闪与黑幕仍在礼物上方', () => {
  const color = stack.indexOf('fxColorMain?.bringToFront()');
  const gift = stack.indexOf('giftMain.container?.bringToFront()');
  const strobe = stack.indexOf('fxStrobeMain?.bringToFront()');
  const curtain = stack.indexOf('fxCurtainMain?.bringToFront()');
  assert.ok(color >= 0 && gift > color && strobe > gift && curtain > strobe);
});

test('MONO 去色跳过礼物容器，颜色变化不改变礼物', () => {
  assert.match(mono, /if \(view\?\.tag == GIFT_TAG\) return/);
  assert.match(start, /tag = GIFT_TAG/);
});

test('普通单窗与礼物共享解码画布都按源比例居中裁切', () => {
  assert.match(share, /internal object MediaAspect/);
  assert.match(share, /MediaAspect\.sampleRect\(/);
  assert.match(share, /decoderWidth = width/);
  assert.match(share, /decoderHeight = height/);
  assert.match(transform, /MediaAspect\.sampleRect\(cropRect\(w\), sourceWidth, sourceHeight, vw, vh, rot\)/);
  assert.match(method('createVideoWindowView'), /surface\.videoWidth = videoSize\.width/);
  assert.match(method('createVideoWindowView'), /surface\.videoHeight = videoSize\.height/);
});

test('视频尺寸早于画布就绪时，解码 SurfaceTexture 也按真实分辨率分配缓冲', () => {
  assert.match(share, /val dec = SurfaceTexture\(oesTexture\)\s+dec\.setDefaultBufferSize\(decoderWidth, decoderHeight\)/);
  assert.match(share, /decoderTexture\?\.setDefaultBufferSize\(width, height\)/);
});

test('16:9 素材进入 16:9 窗口不裁切，方形窗口只裁左右', () => {
  const source = share.slice(share.indexOf('internal object MediaAspect'));
  assert.match(source, /val outputAspect = if \(turn == 90 \|\| turn == 270\) oh \/ ow else ow \/ oh/);
  assert.match(source, /val cropAspect = crop\[2\] \* sw \/ \(crop\[3\] \* sh\)/);
  assert.match(source, /val width = crop\[3\] \* sh \* outputAspect \/ sw/);
  assert.match(source, /val height = crop\[2\] \* sw \/ outputAspect \/ sh/);
  const sample = (crop, sw, sh, ow, oh, rotation = 0) => {
    const turn = ((rotation % 360) + 360) % 360;
    const outputAspect = turn === 90 || turn === 270 ? oh / ow : ow / oh;
    const cropAspect = crop[2] * sw / (crop[3] * sh);
    return cropAspect > outputAspect
      ? [crop[0] + (crop[2] - crop[3] * sh * outputAspect / sw) / 2, crop[1], crop[3] * sh * outputAspect / sw, crop[3]]
      : [crop[0], crop[1] + (crop[3] - crop[2] * sw / outputAspect / sh) / 2, crop[2], crop[2] * sw / outputAspect / sh];
  };
  assert.deepEqual(sample([0, 0, 1, 1], 1920, 1080, 1920, 1080), [0, 0, 1, 1]);
  const square = sample([0, 0, 1, 1], 1920, 1080, 1080, 1080);
  assert.ok(Math.abs(square[0] - 0.21875) < 1e-9);
  assert.ok(Math.abs(square[2] - 0.5625) < 1e-9);
  const rotated = sample([0, 0, 1, 1], 1920, 1080, 1920, 1080, 90);
  assert.ok(Math.abs(rotated[0] - (175 / 512)) < 1e-9);
  assert.ok(Math.abs(rotated[2] - (81 / 256)) < 1e-9);
  assert.deepEqual(rotated, [175 / 512, 0, 81 / 256, 1]);
});

console.log(`gift regression selftest: ${checks} checks passed`);
