'use strict';

// 一次性自检：派对点歌（song_play/song_control）设备侧实现（docs/control-actions.md §6）。
// 盯六件事：① folder 硬卡 31~35（五大板块）且队列按 PAD 传的顺序入队；② 有声播放器只在 xvj-audio 线程被碰（#348 防线）；
// ③ MV 层按扩展名挂（视频出画面、音频只出声），排在礼物之上频闪之下，收播/释放窗口一并收干净；
// ④ 单曲循环开关落地：1=这支反复播，0=整夹连播（播完一律接下一支，没有播完即收）；⑤ 心跳 song 快照字段齐全；
// ⑥ MV 定格看护：seek 不贴 EOF，视频在播却无新帧时递进自愈（首帧另给宽限，先重解后重挂）。

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const main = fs.readFileSync(
  path.join(__dirname, 'app/src/main/java/com/xvj/app/MainActivity.kt'),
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

const dispatch = main.slice(main.indexOf('"song_play" ->'), main.indexOf('"pause_all" ->'));
const startSong = method('startSong');
const controlSong = method('controlSong');
const attach = method('attachKaraokeLayer');
const listener = method('karaokeListener');
const queueOf = method('songQueueOf');
const stop = method('stopKaraoke');
const stack = method('restackFxLayers');
const status = method('sendStatus');
const release = method('releaseAllWindows');
const refresh = method('refreshGiftLayout');
const songFiles = method('songFilesOf');
const heal = method('healKaraokeStall');
const tick = method('armKaraokeTick');
const surfaceViewFn = method('newKaraokeSurfaceView');
const windowBoxes = method('karaokeWindowBoxes');
const mirror = method('syncKaraokeMirror');

test('命令分发：song_play/song_control 都挂 ackDone 并转主线程处理，点歌还带上 PAD 的队列序', () => {
  assert.match(dispatch, /^"song_play" -> \{[\s\S]*ackDone = true[\s\S]*mqttHandler\.post \{ startSong\(/);
  assert.match(dispatch, /"song_control" -> \{[\s\S]*ackDone = true[\s\S]*mqttHandler\.post \{ controlSong\(/);
  assert.match(dispatch, /sceneFolderKey\(cmd\.optString\("scene", "A"\), folder\)/);
  assert.match(dispatch, /cmd\.optJSONArray\("queue"\)/);
  assert.match(dispatch, /startSong\(folderKey, folder, material, cmdId, wanted\)/);
});

test('folder 硬卡 31~35（五大板块）：越界直接 CONFLICT，不落播放器', () => {
  assert.match(startSong, /if \(folder !in 31\.\.35\) \{/);
  assert.match(startSong, /不在曲库（31~35）/);
  assert.match(startSong, /publishAck\(cmdId, false, "CONFLICT"\)[\s\S]*?var queue = songQueueOf/);
  assert.match(main, /val SONG_FOLDERS = setOf\("31", "32", "33", "34", "35"\)/);
});

test('队列序：优先按 PAD 传来的顺序（屏上即文件名升序），一只都对不上才退回整夹按名排序', () => {
  assert.match(songFiles, /it\.extension\.lowercase\(\) in \(VIDEO_EXTS \+ AUDIO_EXTS\)/);
  assert.match(songFiles, /sortedBy \{ it\.name \}/);
  assert.match(queueOf, /if \(wanted\.isEmpty\(\)\) return local/);
  assert.match(queueOf, /wanted\.mapNotNull \{ name -> local\.firstOrNull \{ it\.name == name \} \}/);
  assert.match(queueOf, /\.distinctBy \{ it\.name \}[\s\S]*\.ifEmpty \{ local \}/);
  assert.match(startSong, /if \(queue\.none \{ it\.name == filename \}\) queue = songFilesOf\(folderKey\)/);
  assert.match(startSong, /queue\.indexOfFirst \{ it\.name == filename \}/);
  assert.match(startSong, /p\.setMediaItems\(items\)/);
  assert.match(startSong, /p\.seekTo\(idx, 0L\)/);
  assert.match(main, /private val AUDIO_EXTS = setOf\("mp3", "m4a", "aac", "wav", "flac", "ogg", "opus"\)/);
});

test('派对点歌起播成功后同样代墙板发码（31~35 五夹任何一首），拒绝分支不发', () => {
  assert.match(startSong, /点歌起播：[\s\S]*emitWallPanelCode\(folderKey, "点歌"\)[\s\S]*publishAck\(cmdId, true\)/);
  const reject = startSong.slice(0, startSong.indexOf('karaoke.folderKey = folderKey'));
  assert.doesNotMatch(reject, /emitWallPanelCode/);
});

test('有声播放器只在 xvj-audio 线程被碰：全项目唯一的 withAudio=true 建在 karaokeHandler.post 里', () => {
  assert.equal((main.match(/buildExoPlayer\(withAudio = true\)/g) || []).length, 1);
  assert.match(startSong, /karaokeHandler\.post \{[\s\S]*buildExoPlayer\(withAudio = true\)/);
  assert.match(main, /private val karaokeHandler by lazy \{ Handler\(audioThread\.looper\) \}/);
  // 播放器调用（prepare/release/seekTo/volume）不得散落在 post 之外的主线程路径上
  const outsideStart = startSong.split('karaokeHandler.post')[0];
  assert.doesNotMatch(outsideStart, /\.prepare\(\)|\.release\(\)|\.seekTo|p\.volume =/);
});

test('MV 层按扩展名挂：视频出画面、音频只出声；有点歌窗就只盖可见点歌窗包络，没有才回退旧口径包络', () => {
  assert.match(attach, /if \(!video \|\| mainRoot == null \|\| mainRoot\.width <= 0\) \{/);
  assert.match(attach, /val boxes = karaokeWindowBoxes\(\)/);
  assert.match(attach, /envelopeOf\(giftWindowMembers\(mainRoot, appliedScenes\)\)/);
  assert.match(attach, /tag = KARAOKE_TAG/);
  assert.match(attach, /root\.addView\(c,/);
  assert.match(main, /private fun isKaraokeVideo\(name: String\): Boolean = name\.substringAfterLast\('\.', ""\)\.lowercase\(\) in VIDEO_EXTS/);
  // 起播按这一支的扩展名定画面，换曲时也照样翻
  assert.match(startSong, /karaoke\.videoOn = isKaraokeVideo\(queue\[idx\]\.name\)[\s\S]*attachKaraokeLayer\(karaoke\.videoOn\)/);
  // 换曲翻画面层时要在落地前再核一遍：这期间收播/换歌就不能把空层挂上去
  assert.match(listener, /val video = isKaraokeVideo\(name\)[\s\S]*if \(video != karaoke\.videoOn\)[\s\S]*runOnUiThread \{\s*\n\s*if \(karaoke\.active && karaoke\.player === p && karaoke\.videoOn == video\) attachKaraokeLayer\(video\)/);
});

test('MTV 只认点歌窗（2026-12-10 老板口径）：可见 HDMI 窗包络；全关只出声；没配点歌窗才回退旧口径', () => {
  assert.match(windowBoxes, /if \(view\.parent !== root \|\| !isHdmiWindow\(winId\)\) continue/);
  assert.match(windowBoxes, /if \(view\.visibility != View\.VISIBLE\) continue/);
  assert.match(windowBoxes, /return if \(!configured\) null else boxes/);
  assert.match(attach, /for \(\(b, r\) in bandRoots\(\)\) \{[\s\S]*?boxes\.firstOrNull \{ it\.first === r \}\?\.second\?\.let \{ bandBoxes\[b\] = it \}/);
  assert.match(attach, /if \(bandBoxes\.isEmpty\(\)\) \{[\s\S]*?detachKaraokeLayerSafely\(\)[\s\S]*?detachKaraokeMirrorSafely\(b\)[\s\S]*?return/);
});

test('各段点歌窗镜像：静音独立播放器跟主路队列/播放头对账，收播一并释放', () => {
  assert.match(mirror, /if \(slot\.surfaceView == null\) \{\s*\n\s*releaseKaraokeMirror\(b\)/);
  assert.match(mirror, /val m = slot\.player \?: buildExoPlayer\(\)\.also \{ slot\.player = it \}/);
  assert.match(mirror, /KARAOKE_MIRROR_DRIFT_MS/);
  assert.match(mirror, /m\.playWhenReady = p\.playWhenReady/);
  assert.match(main, /private const val KARAOKE_MIRROR_DRIFT_MS = 700L/);
  assert.match(tick, /syncKaraokeMirror\(\)/);
  assert.match(stop, /for \(b in 1 until MAX_BANDS\) detachKaraokeMirror\(b\)/);
  assert.match(main, /private fun detachKaraokeMirrorSafely\(band: Int\)/);
  assert.match(main, /for \(b in 0 until n\) karaoke\.mirrors\[b\]\.container\?\.bringToFront\(\)/);
});

test('层级：点歌层在礼物之上、频闪亮帧之下（黑幕始终压得住）', () => {
  const giftAt = stack.indexOf('bands[b].gift.container?.bringToFront()');
  const karaAt = stack.indexOf('karaoke.mirrors[b].container?.bringToFront()');
  const strobeAt = stack.indexOf('bands[b].fxStrobe?.bringToFront()');
  assert.ok(giftAt >= 0 && karaAt > giftAt && strobeAt > karaAt, 'restackFxLayers 里 karaoke 顺序不对');
});

test('控制枚举齐全：pause/resume/next/prev/volume/seek/loop 全在，stop 走收播；volume 0~100、seek 秒→毫秒夹时长（上界留 1ms 不贴 EOF）', () => {
  ['"pause"', '"resume"', '"next"', '"prev"', '"volume"', '"seek"', '"loop"'].forEach(op =>
    assert.match(controlSong, new RegExp(`${op} ->`)));
  assert.match(controlSong, /if \(op == "stop"\) \{[\s\S]*stopKaraoke\(\)/);
  assert.match(controlSong, /\(value \/ 100\.0\)\.toFloat\(\)\.coerceIn\(0f, 1f\)/);
  assert.match(controlSong, /\(value \* 1000\.0\)\.toLong\(\)\.coerceIn\(0L, if \(d > 0\) d - 1L else Long\.MAX_VALUE\)/);
  // 单曲循环下 ExoPlayer 的 hasNext/seekToNext 会原地重播当前支；next/prev 改为按索引步进（2026-12-08）
  assert.match(controlSong, /"next" -> \{[\s\S]*?\(p\.currentMediaItemIndex \+ 1\) % n[\s\S]*?"prev" -> \{[\s\S]*?\(p\.currentMediaItemIndex - 1 \+ n\) % n/);
  assert.doesNotMatch(controlSong, /hasNextMediaItem|seekToNextMediaItem/, '切歌按索引走，不靠 hasNext/seekToNext');
});

test('单曲循环：loop 只认 0/1，1=这支反复播、0=整夹连播；起播也照这个偏好落 repeatMode', () => {
  assert.match(controlSong, /"loop" -> \{[\s\S]*if \(value != 0\.0 && value != 1\.0\) \{[\s\S]*karaoke\.loop = value == 1\.0[\s\S]*p\.repeatMode = if \(karaoke\.loop\) Player\.REPEAT_MODE_ONE else Player\.REPEAT_MODE_ALL/);
  assert.match(startSong, /p\.repeatMode = if \(karaoke\.loop\) Player\.REPEAT_MODE_ONE else Player\.REPEAT_MODE_ALL/);
  // 没有已点列表：播完一律接下一支，旧的「轮播关=播完即收」AUTO 分支不许回来（STATE_ENDED 只兜清单见底）
  assert.doesNotMatch(listener, /MEDIA_ITEM_TRANSITION_REASON_AUTO && !karaoke\.loop/);
  assert.match(listener, /state != Player\.STATE_ENDED\) return[\s\S]*runOnUiThread \{ if \(karaoke\.active\) stopKaraoke\(\) \}/);
});

test('没在播点歌时控制回 OFFLINE；token 作废连点竞态', () => {
  assert.match(controlSong, /if \(!karaoke\.active\)[\s\S]*publishAck\(cmdId, false, "OFFLINE"\)/);
  // 起播与控制都在 post 前取 token、落地后比对，收播先生效就不再播回来
  assert.match(startSong, /val token = karaoke\.token[\s\S]*karaokeHandler\.post \{[\s\S]*if \(token != karaoke\.token\)/);
  assert.match(controlSong, /val token = karaoke\.token[\s\S]*karaokeHandler\.post \{[\s\S]*if \(token != karaoke\.token\)/);
});

test('stop 幂等：墙板先收掉点歌时，PAD 的结束派对仍回成功（并收点播素材）', () => {
  const stopIdx = controlSong.indexOf('if (op == "stop")');
  const activeIdx = controlSong.indexOf('if (!karaoke.active)');
  assert.ok(stopIdx >= 0 && stopIdx < activeIdx, 'stop 分支必须在 active 闸门之前');
  assert.match(controlSong, /if \(op == "stop"\) \{[\s\S]*?if \(songOn\) \{[\s\S]*?stopKaraoke\(\)[\s\S]*?\} else \{[\s\S]*?stop 按已收处理[\s\S]*?restoreOnDemandMaterials\(\)[\s\S]*?publishAck\(cmdId, true\)/);
});

test('收播收干净：快照清零（含 videoOn）、摘层、播放器 release 转 xvj-audio 线程；单曲循环/音量偏好保留', () => {
  assert.match(stop, /karaoke\.token\+\+/);
  assert.match(stop, /karaoke\.active = false/);
  assert.match(stop, /karaoke\.videoOn = false/);
  assert.match(stop, /detachKaraokeLayer\(\)/);
  assert.match(stop, /karaokeHandler\.post \{\s*\n\s*if \(p != null\) runCatching \{ p\.release\(\) \}/);
  assert.doesNotMatch(stop, /karaoke\.loop = |karaoke\.volume = /);
});

test('退出/停播/释放窗口一并收点歌；换格重建时 MV 层按 videoOn 意图重挂', () => {
  assert.match(release, /stopAllGifts\(\)[\s\S]*stopKaraoke\(\)/);
  assert.match(refresh, /if \(karaoke\.active && karaoke\.videoOn\) attachKaraokeLayer\(true\)/);
});

test('墙板/DMX 有效触发让位（2026-12-04「播了 MTV 之后按墙板要能回去」）：去抖之后、切格之前整段收点歌并补一发心跳', () => {
  const panel = method('applyPanelSource');
  const wallEvent = method('handleWallPanelEvent');
  assert.match(panel, /if \(karaoke\.active\) \{[\s\S]*?stopKaraoke\(\)[\s\S]*?sendStatus\("online"\)/);
  // 位置就是口径本身：退出态与去抖重复帧都在它前面 return，不然「按了没反应」会变成「按一下就掐歌」
  const exitedAt = panel.indexOf('设备已退出到桌面');
  const debounceAt = panel.indexOf('去抖跳过');
  const stopAt = panel.indexOf('stopKaraoke()');
  assert.ok(exitedAt >= 0 && exitedAt < stopAt, '退出态不该收点歌（先 return）');
  assert.ok(debounceAt >= 0 && debounceAt < stopAt, '去抖重复帧不该收点歌');
  assert.ok(stopAt < panel.indexOf('playFolderInWindow('), '要在真正切格之前收，收完画面才露得出来');
  // 全开/全关码走的是覆盖层，命中即 return，压根到不了 applyPanelSource
  const blackoutAt = wallEvent.indexOf('applyPanelBlackout(true, hex)');
  assert.ok(blackoutAt >= 0 && wallEvent.indexOf('return', blackoutAt) < wallEvent.indexOf('applyPanelSource('),
    '全关码必须在查绑定表之前就 return');
});

test('墙板切格：第二幕窗同号夹无素材就回落播第一幕（2026-12-10 老板定调，不许停旧画面）', () => {
  const panel = method('applyPanelSource');
  assert.match(panel, /val act = sceneOfWindowConfig\(winId\)/);
  assert.match(panel, /val panelNo = if \(content\.optBoolean\("follow", false\)\) panelFolderFor\(\)\?\.trim\(\)\?\.toIntOrNull\(\)/);
  assert.match(panel, /if \(act == "B" && panelNo != null && \(folderId == null \|\| !folderHasVideos\(folderId\)\)\)/);
  assert.match(panel, /val own = sceneFolderKey\("B", panelNo\)/);
  assert.match(panel, /folderHasVideos\(own\) -> \{[\s\S]*?folderId = own/);
  assert.match(panel, /folderHasVideos\(first\) -> \{[\s\S]*?回落第一幕 \$first[\s\S]*?folderId = first/);
  assert.match(panel, /val gateFolder = if \(act != null && panelNo != null\) sceneFolderKey\(act, panelNo\) else folderId/);
  assert.match(panel, /dmxAllowedFor\(scenes, gateFolder, content\)/);
  assert.ok(panel.indexOf('var folderId = resolved[winId]') < panel.indexOf('playFolderInWindow(winId, folderId)'),
    '回落必须发生在换片之前');
});

test('心跳 song 快照：active 才带，六字段与契约一致（folder/material/position_ms/duration_ms/playing/loop）', () => {
  assert.match(status, /if \(karaoke\.active && karaoke\.folderKey\.isNotEmpty\(\)\) \{/);
  ['folder', 'material', 'position_ms', 'duration_ms', 'playing', 'loop'].forEach(k =>
    assert.match(status, new RegExp(`put\\("${k}", karaoke\\.`)));
  // 进度由 xvj-audio 线程 1s 一跳写快照，心跳线程只读 volatile 账
  assert.match(method('armKaraokeTick'), /karaoke\.positionMs = p\.currentPosition[\s\S]*karaoke\.playing = p\.isPlaying/);
  assert.match(main, /private class KaraokeState \{[\s\S]*@Volatile var loop: Boolean = false[\s\S]*@Volatile var videoOn: Boolean = false[\s\S]*\}/);
});

test('曲库进同步漏斗：对账扫到 35、清理按夹取音视频口径（CI #396 台架实测 A32 不下发之防）', () => {
  const syncScene = method('syncSceneFolders');
  const syncIds = method('syncFolderWithIds');
  assert.match(syncScene, /for \(i in 1\.\.35\) \{/);
  assert.match(syncScene, /playableFilesOf\(prefixedKey\)/);
  assert.match(syncIds, /it\.extension\.lowercase\(\) in syncExtsOf\(folderId\)/);
  assert.match(syncIds, /plan\.obsolete\.addAll\(playableFilesOf\(folderId\)\)/);
  assert.match(main, /private fun songFolderTail\(folderId: String\): Boolean =\s*\n\s*folderId\.takeLast\(2\) in SONG_FOLDERS/);
  assert.match(main, /private fun syncExtsOf\(folderId: String\): Set<String> =\s*\n\s*if \(songFolderTail\(folderId\)\) VIDEO_EXTS \+ AUDIO_EXTS else VIDEO_EXTS/);
  assert.match(method('playableFilesOf'), /it\.isFile && it\.extension\.lowercase\(\) in exts/);
  // 目录预建也要跟着铺到 35，否则新机首启时 33~35 是空路径
  assert.match(method('createMaterialFolders'), /for \(i in 1\.\.35\) \{[\s\S]*for \(i in 1\.\.35\) \{/);
  assert.equal((main.match(/for \(i in 1\.\.32\) \{/g) || []).length, 0);
});

test('MV 定格看护：视频在播却连续没有新帧上屏 → 先按当前位置关键帧重解、再重挂画面，出帧即归零', () => {
  assert.match(main, /private const val KARAOKE_STALL_MS = 3000L/);
  assert.match(main, /private const val KARAOKE_FIRST_FRAME_MS = 8000L/);
  assert.match(main, /@Volatile var frameAt: Long = 0L/);
  assert.match(main, /@Volatile var frameSeen: Boolean = false/);
  assert.match(main, /@Volatile var healStep: Int = 0/);
  assert.match(main, /@Volatile var healAt: Long = 0L/);
  // 帧账由渲染回调记（xvj-audio 线程），不依赖任何视图的刷屏回调，出帧即认为这一支已活
  assert.match(main, /np\.setVideoFrameMetadataListener \{ _, _, _, _ -> onKaraokeFrameRendered\(\) \}/);
  assert.match(main, /private fun onKaraokeFrameRendered\(\) \{\s*\n\s*karaoke\.frameAt = SystemClock\.elapsedRealtime\(\)\s*\n\s*karaoke\.frameSeen = true\s*\n\s*karaoke\.healStep = 0/);
  // 看护只在「该出画面的这支真的在播」时开口，纯点歌（音频）与暂停都不插手
  assert.match(heal, /if \(!karaoke\.videoOn \|\| karaoke\.surfaceView == null \|\| !p\.isPlaying\) return/);
  // 首帧另给宽限：台架实测冷启动首帧可超 3s（4K 素材窗与 HDMI 采集抢 VPU），别把起播判成定格
  assert.match(heal, /if \(stalled < \(if \(karaoke\.frameSeen\) KARAOKE_STALL_MS else KARAOKE_FIRST_FRAME_MS\)\) \{\s*\n\s*karaoke\.healStep = 0\s*\n\s*return/);
  assert.match(heal, /if \(now - karaoke\.healAt < KARAOKE_STALL_MS\) return/);
  // 台架 #400 实测：重挂 Surface 挡不住定格，按当前位置重解才救回来 ⇒ 重解在前
  const seekFirst = heal.search(/if \(step == 0\) \{[\s\S]{0,120}p\.seekTo\(p\.currentPosition\)/);
  // 重挂要把 Surface 周转回主线程再回播放器线程：holder 只许主线程碰
  const reattachSecond = heal.search(/\}\s*else \{[\s\S]{0,500}runOnUiThread \{[\s\S]{0,250}karaoke\.surfaceView\?\.holder\?\.surface[\s\S]{0,250}karaokeHandler\.post \{[\s\S]{0,250}p\.setVideoSurface\(null\)\s*\n\s*p\.setVideoSurface\(s\)/);
  assert.ok(seekFirst >= 0 && reattachSecond > seekFirst, '两档顺序：先关键帧重解、后重挂画面');
  // holder 只能在主线程碰：取 Surface 必须在 runOnUiThread 里；旧的 TextureView Surface 缓存整层已删
  assert.match(heal, /runOnUiThread \{\s*\n\s*val s = karaoke\.surfaceView\?\.holder\?\.surface/);
  assert.doesNotMatch(main, /karaokeSurfaceFor/);
  // 两档用尽就停手，只记一次 ERROR，不能变成每秒折腾播放器
  assert.match(heal, /if \(step >= 2\) \{[\s\S]*if \(step == 2\) \{[\s\S]*karaoke\.healStep = 3[\s\S]*两档用尽仍未出帧/);
  assert.match(tick, /healKaraokeStall\(p\)/);
});

test('定格账四处复位：起播、换曲、收播、纹理重建都重新起表（含首帧标记），收播后不留残账', () => {
  assert.match(startSong, /karaoke\.frameAt = SystemClock\.elapsedRealtime\(\)[\s\S]{0,80}karaoke\.frameSeen = false[\s\S]{0,80}karaoke\.healStep = 0[\s\S]*attachKaraokeLayer\(karaoke\.videoOn\)/);
  assert.match(listener, /karaoke\.durationMs = 0L[\s\S]{0,80}karaoke\.frameAt = SystemClock\.elapsedRealtime\(\)[\s\S]{0,80}karaoke\.frameSeen = false[\s\S]{0,80}karaoke\.healStep = 0/);
  assert.match(stop, /karaoke\.videoOn = false[\s\S]{0,80}karaoke\.frameAt = 0L[\s\S]{0,80}karaoke\.frameSeen = false[\s\S]{0,80}karaoke\.healStep = 0[\s\S]*detachKaraokeLayer\(\)/);
  // SurfaceView 的 Surface 新生（重建/重挂）后同样按首帧重新宽限
  assert.match(surfaceViewFn, /override fun surfaceCreated\(h: SurfaceHolder\) \{[\s\S]{0,300}karaoke\.frameAt = SystemClock\.elapsedRealtime\(\)[\s\S]{0,120}karaoke\.frameSeen = false[\s\S]{0,80}karaoke\.healStep = 0/);
});

test('MV 画布：SurfaceView 走独立硬件合成（冷启动首帧不再等 HWUI 整窗重绘）；Surface 归 holder 不归我们 release', () => {
  const karaokeState = main.slice(main.indexOf('private class KaraokeState'), main.indexOf('private val karaoke = '));
  assert.match(karaokeState, /var surfaceView: SurfaceView\? = null/);
  assert.match(karaokeState, /@Volatile var videoSurface: Surface\? = null/);
  assert.doesNotMatch(karaokeState, /var videoSt: SurfaceTexture\? = null/);
  // 画布钉在片源分辨率（1080p），别按 4K 包络开三块大缓冲；媒体叠层位保证盖过 PlayerView 这类默认底层 SurfaceView
  assert.match(surfaceViewFn, /setZOrderMediaOverlay\(true\)/);
  assert.match(surfaceViewFn, /holder\.setFixedSize\(1920, 1080\)/);
  // 挂/摘 Surface 都在 xvj-audio 线程，靠 karaoke.player 引用比对作废在途回调
  assert.match(surfaceViewFn, /surfaceCreated[\s\S]{0,900}p\.setVideoSurface\(s\)/);
  assert.match(surfaceViewFn, /surfaceDestroyed[\s\S]{0,700}p\.setVideoSurface\(null\)/);
  // 收播只放播放器：holder 给的 Surface 生命周期归 SurfaceView，这里不许 release
  assert.match(stop, /karaokeHandler\.post \{\s*\n\s*if \(p != null\) runCatching \{ p\.release\(\) \}\s*\n\s*\}/);
  assert.doesNotMatch(stop, /it\.release\(\)/);
});

test('心跳不会一站死掉：播放器暂时为空时只要还在点歌就继续排下一跳', () => {
  assert.doesNotMatch(tick, /karaoke\.player \?: return/);
  assert.match(tick, /if \(p == null\) \{[\s\S]*if \(karaoke\.active\) karaokeHandler\.postDelayed\(this, 1000L\)[\s\S]*return\n\s*\}/);
});

test('派对不冷场：队列见底先从头重播，连续见底超上限才收播；新点歌/收播清零续播账', () => {
  const reviveIdx = listener.indexOf('allowKaraokeRevive()');
  const stopIdx = listener.indexOf('runOnUiThread { if (karaoke.active) stopKaraoke() }');
  assert.ok(reviveIdx > 0 && stopIdx > reviveIdx, '先续播、后收播');
  assert.match(listener, /karaoke\.active && p\.mediaItemCount > 0 && allowKaraokeRevive\(\)[\s\S]{0,200}p\.seekTo\(0, 0L\)\s*\n\s*p\.play\(\)/);
  assert.match(listener, /点歌续播：队列见底，从头重放/);
  assert.match(listener, /点歌收播：队列见底且续播重试用尽/);
  const allow = method('allowKaraokeRevive');
  assert.match(allow, /now - karaoke\.reviveAt > KARAOKE_REVIVE_WINDOW_MS\) karaoke\.reviveCount = 0/);
  assert.match(allow, /if \(karaoke\.reviveCount >= KARAOKE_REVIVE_MAX\) return false/);
  assert.match(startSong, /karaoke\.active = true[\s\S]{0,160}karaoke\.reviveCount = 0/);
  assert.match(stop, /karaoke\.reviveCount = 0/);
  assert.match(main, /KARAOKE_REVIVE_WINDOW_MS = 60_000L/);
  assert.match(main, /KARAOKE_REVIVE_MAX = 3/);
});

console.log(`\n${checks} karaoke regression checks passed`);
