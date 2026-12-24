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

test('任一路断开时释放该路礼物，重新接入可按活动文件补起', () => {
  assert.match(method('dismissBand'), /stopGiftOn\(st\.root, st\.gift\)/);
  assert.match(method('dismissAuxPresentation'), /dismissBand\(1\)/);
  assert.match(method('resumeGiftRoots'), /bands\.firstNotNullOfOrNull \{ it\.gift\.file \}/);
  assert.match(method('resumeGiftRoots'), /if \(st\.gift\.player == null\) startGiftOn\(bandRoot\(b\), st\.gift, file, scenes\)/);
  assert.match(main, /var file: File\? = null/);
});

test('颜色层在礼物下方，白频闪与黑幕仍在礼物上方', () => {
  const color = stack.indexOf('bands[b].fxColor?.bringToFront()');
  const gift = stack.indexOf('bands[b].gift.container?.bringToFront()');
  const strobe = stack.indexOf('bands[b].fxStrobe?.bringToFront()');
  const curtain = stack.indexOf('bands[b].fxCurtain?.bringToFront()');
  assert.ok(color >= 0 && gift > color && strobe > gift && curtain > strobe);
});

test('MONO 去色跳过礼物容器，颜色变化不改变礼物', () => {
  assert.match(mono, /if \(view\?\.tag == GIFT_TAG\) return/);
  assert.match(start, /tag = GIFT_TAG/);
});

test('普通单窗与礼物共享解码画布都直接使用显式 crop，不做隐藏比例裁切', () => {
  assert.doesNotMatch(share, /MediaAspect/);
  assert.doesNotMatch(main, /MediaAspect/);
  assert.match(share, /val crop = m\.crop/);
  assert.match(transform, /val crop = cropRect\(w\)/);
  assert.doesNotMatch(transform, /sourceWidth|sourceHeight|preserveAspect/);
  assert.doesNotMatch(method('createVideoWindowView'), /videoWidth = videoSize\.width/);
});

test('视频尺寸早于画布就绪时，解码 SurfaceTexture 也按真实分辨率分配缓冲', () => {
  assert.match(share, /val dec = SurfaceTexture\(oesTexture\)\s+dec\.setDefaultBufferSize\(decoderWidth, decoderHeight\)/);
  assert.match(share, /decoderTexture\?\.setDefaultBufferSize\(width, height\)/);
});

test('默认 crop 让整帧填满窗口（允许变形），显式 crop 直接取景', () => {
  assert.match(transform, /m\.setTranslate\(-crop\[0\] \* vw, -crop\[1\] \* vh\)/);
  assert.match(transform, /m\.postScale\(1f \/ crop\[2\], 1f \/ crop\[3\]\)/);
  assert.match(main, /private fun cropRect\(/);
  assert.doesNotMatch(main, /outputAspect/);
});

test('礼物用松亮度键削黑底，LOGO 保持硬键，亮部仍不透明', () => {
  assert.match(share, /enum class LumaKeyMode \{ NONE, LOGO, GIFT \}/);
  assert.match(start, /ShareCanvasView\(this, LumaKeyMode\.GIFT\)/);
  assert.match(main, /ShareCanvasView\(this, LumaKeyMode\.LOGO\)/);
  const giftShader = /private const val GIFT_LUMA_FRAGMENT_SRC = """[\s\S]*?smoothstep\(0\.04, 0\.16, l\) \* vParam\.x/;
  const logoShader = /private const val LUMA_FRAGMENT_SRC = """[\s\S]*?smoothstep\(0\.02, 0\.10, l\) \* vParam\.x/;
  assert.match(share, giftShader);
  assert.match(share, logoShader);
  const smoothstep = (edge0, edge1, x) => {
    const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
    return t * t * (3 - 2 * t);
  };
  assert.ok(smoothstep(0.04, 0.16, 0.08) < 0.3);
  assert.equal(smoothstep(0.04, 0.16, 0.16), 1);
  assert.ok(smoothstep(0.02, 0.10, 0.08) > 0.8);
});

test('连点复用解码器：同一层只换清单，不再整套拆建', () => {
  assert.match(start, /layer\.container\?\.parent === root/);
  assert.match(start, /礼物换片（复用解码器）/);
  const fast = start.slice(start.indexOf('复用快路'), start.indexOf('val canvas = ShareCanvasView'));
  assert.match(fast, /cachedPlayer\.setMediaItem\(MediaItem\.fromUri\(Uri\.fromFile\(file\)\)\)/);
  assert.match(fast, /cachedPlayer\.prepare\(\)/);
  assert.match(fast, /applyGiftMembers\(root, layer, members\)/);
  assert.match(fast, /armWatchdog\(\)/);
  assert.doesNotMatch(fast, /ShareCanvasView\(|buildExoPlayer\(|root\.addView/);
});

test('换片后旧监听与旧看门狗按 token 作废', () => {
  assert.match(main, /var token: Int = 0/);
  assert.match(start, /val token = \+\+layer\.token/);
  assert.match(start, /if \(layer\.token != token\) return/g);
  assert.match(method('stopGiftOn'), /layer\.token\+\+/);
});

test('起播不再先全清礼物层，只收掉起不来（没有素材窗）的那块', () => {
  const startGift = method('startGift');
  assert.doesNotMatch(startGift, /^\s*stopAllGifts\(\)/);
  assert.match(startGift, /for \(b in 0 until n\) \{[\s\S]*?val ok = startGiftOn\(root, st\.gift, file\)[\s\S]*?if \(!ok && st\.gift\.player != null\) stopGiftOn\(root, st\.gift\)/);
});

test('音频分路：默认仍全无声，派对曲库播放器落 xvj-audio 独立线程（#348 防线）', () => {
  const build = method('buildExoPlayer');
  assert.match(main, /import android\.os\.Process/);
  assert.match(main, /HandlerThread\("xvj-audio", Process\.THREAD_PRIORITY_AUDIO\)/);
  assert.match(main, /private fun buildExoPlayer\(withAudio: Boolean = false\): ExoPlayer/);
  assert.match(build, /builder\.setLooper\(audioThread\.looper\)\.build\(\)/);
  assert.match(build, /builder\.setRenderersFactory\(noAudioRenderersFactory\(\)\)\.build\(\)/);
});

console.log(`gift regression selftest: ${checks} checks passed`);
