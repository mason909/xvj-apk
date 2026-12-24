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
const status = methodBody('sendStatus');
const windowOn = methodBody('materialWindowOn');
const anyPlayerOn = methodBody('anyPlayerWindowOn');
const playIn = methodBody('playMaterialIn');
const advance = methodBody('advancePanelFolder');
const playFolder = methodBody('playFolderInWindow');

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`ok ${passed} - ${name}`);
}

test('DJ（A30）all 口径切每块屏的每一扇素材窗（共享组只调基准那一路）', () => {
  assert.match(method, /if \(folderKey == "A30"\)/);
  assert.match(method, /videoSurfaces\.keys\s+\.filter \{ windowPlayers\.containsKey\(it\) && !isSpanReplicaKey\(it\) \}\s+\.sorted\(\)\s+\.filter \{ winId -> winShareGroup\[winId\]\?\.let \{ it\.leaderId == winId \} \?: true \}/);
  assert.match(method, /picks\.forEach \{ playMaterialIn\(it, file, folderKey, filename\) \}/);
  assert.ok(method.indexOf('startHdmiMaterialLayers(file, folderKey, filename)') < method.indexOf('val secondKey'),
    '点歌窗叠层只挂在 DJ 分支里');
});

test('素材板块（A01~A10）按幕分派：第二幕窗同号夹有素材播第二幕，没有就同步播第一幕这只', () => {
  assert.match(method, /val secondKey = number\?\.let \{ sceneFolderKey\("B", it\) \}/);
  assert.match(method, /if \(act == "B" && secondKey != null && folderHasVideos\(secondKey\)\) \{/);
  assert.match(method, /playFolderInWindow\(winId, secondKey\)/);
  assert.match(method, /\} else \{\s+playMaterialIn\(winId, file, folderKey, filename\)\s+\}/);
  assert.match(method, /videoSurfaces\.keys\s+\.filter \{ windowPlayers\.containsKey\(it\) && !isSpanReplicaKey\(it\) \}\s+\.sorted\(\)\s+\.filter \{ winId -> winShareGroup\[winId\]\?\.let \{ it\.leaderId == winId \} \?: true \}/);
  assert.match(method, /listOfNotNull\(folderKey, secondKey\?\.takeIf \{ landedSecond \}\)/, '素材板块按幕分派后的回显');
});

test('按幕兜底：A 幕素材落 SCENE_A 窗，开着的那扇优先、共享组基准优先', () => {
  const pick = methodBody('sceneWindowOn');
  assert.match(pick, /folderKey\.startsWith\("B", ignoreCase = true\)/);
  assert.match(pick, /"SCENE_B" else "SCENE_A"/);
  assert.match(pick, /windowContentSigs\[it\]\?\.startsWith\("\$sceneType\|"\)/);
  assert.match(pick, /windowPlayers\.containsKey\(it\)/);
  assert.match(pick, /visibility == View\.VISIBLE/);
  assert.match(pick, /winShareGroup\[it\]\?\.leaderId == it/);
});

test('素材板块只收 DJ 点歌窗叠层，不收 MTV 与声音；DJ 板块与墙板切格仍整段收点歌', () => {
  const secAt = method.indexOf('val secondKey');
  const tearAt = method.indexOf('stopHdmiMaterialLayers("素材板块切素材")');
  assert.ok(secAt > 0 && tearAt > secAt, '收叠层要落在素材板块分支里');
  assert.doesNotMatch(method.slice(secAt, tearAt), /stopKaraoke\(\)/, '素材板块分支不收歌（MTV 与声音保留）');
  assert.match(method, /stopHdmiMaterialLayers\("素材板块切素材"\)[\s\S]{0,300}?if \(!karaoke\.active\) \{[\s\S]{0,150}?applyHdmiVisibility\(appliedScenes, listOfNotNull/,
    '有歌在播时不动点歌窗显隐，别把 MTV 关掉');
  const dj = method.slice(method.indexOf('if (folderKey == "A30")'), secAt);
  assert.match(dj, /if \(karaoke\.active\) \{[\s\S]*?stopKaraoke\(\)/, 'DJ 板块仍整段收点歌');
  assert.match(methodBody('applyPanelSource'), /if \(karaoke\.active\) \{[\s\S]*?stopKaraoke\(\)/, '墙板/DMX 切格仍全收');
});

test('试播进行中一律拒播，素材不抢试播画面', () => {
  assert.match(method, /if \(previews\.isNotEmpty\(\)\) \{\s+logToFile\("素材点播拒绝：试播进行中（试播=最高权限）"/);
  assert.match(method, /publishAck\(cmdId, false, "BUSY"\)/);
  assert.ok(method.indexOf('previews.isNotEmpty()') < method.indexOf('materialDirOf(folderKey)'),
    '试播判定必须在定位文件之前');
  assert.ok(method.indexOf('previews.isNotEmpty()') < method.indexOf('playMaterialIn('),
    '试播判定必须在任何换片之前');
});

test('点播只认视频扩展名，图片与未知格式保持 CONFLICT', () => {
  assert.match(method, /!file\.exists\(\) \|\| file\.extension\.lowercase\(\) !in VIDEO_EXTS/);
});

test('同目录窗口优先共享组基准且只认有解码器的窗', () => {
  assert.match(windowOn, /it\.value\.folderKey == folderKey/);
  assert.match(windowOn, /rootOfWinView\(it\.key\) === root/);
  assert.match(windowOn, /windowPlayers\.containsKey\(it\.key\)/);
  assert.match(windowOn, /onFolder\.firstOrNull \{ winShareGroup\[it\]\?\.leaderId == it \}/);
});

test('旧版 main/second 口径仍按屏挑窗（同名窗优先、通用窗兜底）', () => {
  assert.match(method, /materialWindowOn\(folderKey, root\) \?: sceneWindowOn\(folderKey, root\) \?: anyPlayerWindowOn\(root\)/);
  assert.match(anyPlayerOn, /rootOfWinView\(it\.key\) === root && windowPlayers\.containsKey\(it\.key\)/);
});

test('素材点播同时盖点歌窗：只盖开着的窗，TextureView 承载，复用解码器并对账播放头', () => {
  assert.match(method, /startHdmiMaterialLayers\(file, folderKey, filename\)/);
  assert.match(source, /stopHdmiMaterialLayers\("点歌接管点歌窗"\)/);
  assert.match(source, /stopHdmiMaterialLayers\("整屏重建"\)/);
  const layers = methodBody('startHdmiMaterialLayers');
  assert.match(layers, /isHdmiWindow\(winId\)/);
  assert.match(layers, /view\.visibility == View\.VISIBLE/, '关着的点歌窗不盖（那块地方素材窗已经在出同一只片）');
  assert.match(layers, /setVideoTextureView\(tv\)/, 'TextureView 才吃 RenderEffect，五色/黑白染得上');
  assert.match(layers, /releaseHdmiLayer\(winId\)/, '关掉的点歌窗才收叠层');
  assert.match(layers, /layer\.player\.setMediaItems\(listOf\(MediaItem\.fromUri\(Uri\.fromFile\(file\)\)\)\)/, '连点换片走同层换源，不拆不建');
  assert.ok(layers.indexOf('layer.player.setMediaItems(') < layers.indexOf('buildExoPlayer('), '复用在前，新建在后——账上永远只有当前数量的解码器');
  assert.match(layers, /ensureHdmiMaterialSyncTick\(\)/);
  assert.match(layers, /layer\.file\.absolutePath == file\.absolutePath/, '同一只片回 0 复用叠层');
  assert.match(layers, /applyFxTransforms\(\)/, '叠层后加要把当前旋转/缩放补上');
  const tick = methodBody('ensureHdmiMaterialSyncTick');
  assert.match(tick, /seekTo\(refPos\)/, '漂移超容忍值要拖回素材窗播放头');
  const transforms = methodBody('applyFxTransforms');
  assert.match(transforms, /for \(layer in hdmiMaterialLayers\.values\) \{[\s\S]*?layer\.container\.rotation = deg/,
    '旋转/缩放要带着点歌窗叠层一起动');
  const colorLayer = methodBody('applyFxColorLayer');
  assert.match(colorLayer, /hdmiMaterialLayers\.values\.mapNotNull \{/, '五色/黑白要连点歌窗叠层一起染');
  const restack = methodBody('restackFxLayers');
  assert.match(restack, /for \(layer in hdmiMaterialLayers\.values\) layer\.container\.bringToFront\(\)/,
    '叠层垫在纯色片之下、给礼物与点歌 MV 让位');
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
  assert.match(method, /if \(picks\.isEmpty\(\)\)/);
  assert.match(method, /if \(winId == null\)/);
});

test('结束派对=点歌画面/声音还给点歌机：收回点播后按 K歌模式重判点歌窗显隐', () => {
  const ctrl = methodBody('controlSong');
  assert.match(ctrl, /if \(op == "stop"\) \{[\s\S]*?stopKaraoke\(\)[\s\S]*?restoreOnDemandMaterials\(\)[\s\S]*?applyHdmiVisibility\(appliedScenes\)/,
    'stop 先收歌收素材，再按落回的 K歌夹重判点歌窗显隐');
  const restore = methodBody('restoreOnDemandMaterials');
  assert.doesNotMatch(restore, /applyHdmiVisibility/, '显隐只在结束派对入口统一重判，收回本身不碰');
});

test('换片只在拿到播放器后进行，日志带实际窗口与屏', () => {
  assert.match(playIn, /val player = windowPlayers\[winId\] \?: return/);
  assert.match(playIn, /player\.setMediaItems\(listOf\(MediaItem\.fromUri\(Uri\.fromFile\(file\)\)\)\)/);
  assert.match(playIn, /val screen = if \(rootOfWinView\(winId\) === flSurface\) "主屏" else "副屏"/);
  assert.match(playIn, /窗口 \$winId（\$screen）/);
});

test('all 与旧口径落地后都先同步该夹点歌窗配置、代发灯光码再回成功回执', () => {
  const gap = '[\\s\\S]*?';
  assert.match(method, new RegExp(`picks\\.forEach \\{ playMaterialIn\\(it, file, folderKey, filename\\) \\}${gap}applyHdmiVisibility\\(appliedScenes, listOf\\(folderKey\\)\\)${gap}emitWallPanelCode\\(folderKey, "素材点播"\\)${gap}publishAck\\(cmdId, true\\)`));
  assert.match(method, new RegExp(`playMaterialIn\\(winId, file, folderKey, filename\\)${gap}applyHdmiVisibility\\(appliedScenes, listOf\\(folderKey\\)\\)${gap}emitWallPanelCode\\(folderKey, "素材点播"\\)${gap}publishAck\\(cmdId, true\\)`));
  assert.doesNotMatch(method, /val fallback = roots\.firstNotNullOfOrNull/);
});

test('发码只挂在 PAD 主动切格的三处入口（素材点播 + 试播 + 派对点歌），墙板帧不转发', () => {
  const calls = source.match(/emitWallPanelCode\([^)]*"[^"]*"\)/g) || [];
  assert.deepEqual(calls.slice().sort(), ['emitWallPanelCode(folderId, "试播")', 'emitWallPanelCode(folderKey, "素材点播")',
    'emitWallPanelCode(folderKey, "素材点播")', 'emitWallPanelCode(folderKey, "素材点播")', 'emitWallPanelCode(folderKey, "点歌")'].sort());
  const preview = methodBody('startGroupPreview');
  assert.ok(preview.indexOf('armPreview(folderId, winId, file, filename, maxMs)') < preview.indexOf('emitWallPanelCode(folderId, "试播")'),
    '试播起播成功后才代发（armPreview 之前不动总线）');
  const handle = methodBody('handleWallPanelEvent');
  assert.doesNotMatch(handle, /emitWallPanelCode/, '收到墙板帧不原样回发（避免中控听见自己链路的码）');
});

test('发码：没录发码/发码2的格静默跳过；有口才发，先发码后发码2', () => {
  const emit = methodBody('emitWallPanelCode');
  assert.ok(emit.indexOf('val second = wallPanelBindings.emit2For(fid)') < emit.indexOf('val link = wallPanelLink'),
    '两条码先查表，没录就不该打链路日志');
  assert.match(emit, /if \(first == null && second == null\) return/);
  assert.match(emit, /if \(link == null\) \{\s+logToFile\("发码 \$origin → 格 \$fid 未发出：墙板串口总闸关着"/);
  assert.match(emit, /if \(!WallPanelHex\.isFolderCell\(fid\)\) return/);
  assert.match(emit, /sendEmit\(link, fid, "发码", first, origin\)/);
  assert.match(emit, /statusHandler\.postDelayed\(\{ sendEmit\(link, fid, "发码2", second, origin\) \}, EMIT_GAP_MS\)/);
  const send = methodBody('sendEmit');
  assert.match(send, /val bytes = WallPanelHex\.parse\(frameHex\) \?: return/);
  assert.match(send, /if \(link\.send\(bytes\)\)/);
  assert.match(send, /未发出：墙板串口未开/);
  assert.match(source, /private const val EMIT_GAP_MS = 40L/);
});

test('点播把落点账落到素材那一格，共享组成员跟着基准', () => {
  assert.match(source, /private val onDemandFolders = mutableMapOf<String, String>\(\)/);
  assert.match(playIn, /videoSurfaces\[winId\]\?\.folderKey = folderKey/);
  assert.match(playIn, /onDemandFolders\[winId\] = folderKey/);
  assert.match(playIn, /winShareGroup\[winId\]\?\.let \{ grp ->\s+for \(mid in grp\.members\) if \(mid != winId\) \{/);
  assert.match(playIn, /onDemandFolders\[mid\] = folderKey/);
});

test('切面板时这一格正在点播 → 回到本格轮播，不去 seek 单只清单', () => {
  assert.match(advance, /if \(onDemandFolders\.containsKey\(leaderWinId\)\) \{/);
  assert.match(advance, /正在点播，回到本格轮播/);
  assert.ok(advance.indexOf('onDemandFolders.containsKey') < advance.indexOf('player.seekToNextMediaItem()'),
    '点播判定必须在 seekToNextMediaItem 之前');
  assert.match(advance, /playFolderInWindow\(leaderWinId, folderId\)\s+return/);
});

test('整格轮播一装回就清掉点播账（含跟随窗）', () => {
  assert.match(playFolder, /videoSurfaces\[winId\]\?\.folderKey = folderId\s+onDemandFolders\.remove\(winId\)/);
  assert.match(playFolder, /it\.folderKey = folderId\s+onDemandFolders\.remove\(mid\)/);
  assert.match(playFolder, /onDemandFolders\.remove\(winId\)\s+onDemandFiles\.remove\(winId\)\s+return/);
});

test('多扇素材窗同播一只片：按播放头对账，偏差超容忍拖回基准窗', () => {
  assert.match(playIn, /onDemandFiles\[winId\] = file\.absolutePath/);
  assert.match(playIn, /onDemandFiles\[mid\] = file\.absolutePath/);
  assert.match(playIn, /ensureMaterialWindowSyncTick\(\)/);
  assert.match(source, /private const val MATERIAL_WINDOW_DRIFT_MS = 200L/);
  const tick = methodBody('ensureMaterialWindowSyncTick');
  assert.match(tick, /groups\.getOrPut\(path\)/);
  assert.match(tick, /playbackState == Player\.STATE_READY/);
  assert.match(tick, /val drift = player\.currentPosition - refPos/);
  assert.match(tick, /player\.seekTo\(refPos\)/);
  assert.match(tick, /素材窗同步：窗口 \$winId 偏差/);
  assert.match(tick, /postDelayed\(this, 1000L\)/);
  assert.match(tick, /onDemandFiles\.isEmpty\(\)/);
});

test('窗口全拆的两处一起清点播账', () => {
  const clears = source.match(/windowPlayers\.clear\(\)\s+videoSurfaces\.clear\(\)\s+onDemandFolders\.clear\(\)\s+onDemandFiles\.clear\(\)/g) || [];
  assert.equal(clears.length, 2, 'applySceneConfigs 与 releaseAllWindows 各一处');
});

test('心跳回传素材窗真值：每扇窗的在播夹/文件/是否点播', () => {
  assert.match(status, /for \(\(winId, vs\) in videoSurfaces\)/);
  assert.match(status, /put\("folder", folder\)/);
  assert.match(status, /localConfiguration\?\.uri\?\.lastPathSegment/);
  assert.match(status, /put\("on_demand", onDemandFolders\.containsKey\(winId\)\)/);
  assert.match(status, /if \(wins\.length\(\) > 0\) put\("windows", wins\)/);
});

test('点播落地后立刻补发心跳，PAD 不必等 30s 才看到 LIVE 真值', () => {
  const hits = method.match(/publishAck\(cmdId, true\)\s+sendStatus\("online"\)/g) || [];
  assert.equal(hits.length, 3, 'DJ / 素材板块 / 旧口径三条成功路径各一处');
});

console.log(`\n${passed} 项素材点播回归全部通过`);
