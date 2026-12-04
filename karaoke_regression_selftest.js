'use strict';

// 一次性自检：派对点歌（song_play/song_control）设备侧实现（docs/control-actions.md §6）。
// 盯四件事：① folder 硬卡 31/32 且整夹入队；② 有声播放器只在 xvj-audio 线程被碰（#348 防线）；
// ③ MV 层只给 31、排在礼物之上频闪之下，收播/释放窗口一并收干净；④ 心跳 song 快照字段齐全。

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
const stop = method('stopKaraoke');
const stack = method('restackFxLayers');
const status = method('sendStatus');
const release = method('releaseAllWindows');
const refresh = method('refreshGiftLayout');
const songFiles = method('songFilesOf');

test('命令分发：song_play/song_control 都挂 ackDone 并转主线程处理', () => {
  assert.match(dispatch, /^"song_play" -> \{[\s\S]*ackDone = true[\s\S]*mqttHandler\.post \{ startSong\(/);
  assert.match(dispatch, /"song_control" -> \{[\s\S]*ackDone = true[\s\S]*mqttHandler\.post \{ controlSong\(/);
  assert.match(dispatch, /sceneFolderKey\(cmd\.optString\("scene", "A"\), folder\)/);
});

test('folder 硬卡 31/32：越界直接 CONFLICT，不落播放器', () => {
  assert.match(startSong, /if \(folder != 31 && folder != 32\) \{/);
  assert.match(startSong, /publishAck\(cmdId, false, "CONFLICT"\)[\s\S]*?val queue = songFilesOf/);
});

test('整夹入队：队列 = 曲库目录音视频按名排序，点歌文件必须在清单里', () => {
  assert.match(songFiles, /it\.extension\.lowercase\(\) in \(VIDEO_EXTS \+ AUDIO_EXTS\)/);
  assert.match(songFiles, /sortedBy \{ it\.name \}/);
  assert.match(startSong, /queue\.indexOfFirst \{ it\.name == filename \}/);
  assert.match(startSong, /p\.setMediaItems\(items\)/);
  assert.match(startSong, /p\.seekTo\(idx, 0L\)/);
  assert.match(startSong, /p\.repeatMode = Player\.REPEAT_MODE_ALL/);
  assert.match(main, /private val AUDIO_EXTS = setOf\("mp3", "m4a", "aac", "wav", "flac", "ogg", "opus"\)/);
});

test('有声播放器只在 xvj-audio 线程被碰：全项目唯一的 withAudio=true 建在 karaokeHandler.post 里', () => {
  assert.equal((main.match(/buildExoPlayer\(withAudio = true\)/g) || []).length, 1);
  assert.match(startSong, /karaokeHandler\.post \{[\s\S]*buildExoPlayer\(withAudio = true\)/);
  assert.match(main, /private val karaokeHandler by lazy \{ Handler\(audioThread\.looper\) \}/);
  // 播放器调用（prepare/release/seekTo/volume）不得散落在 post 之外的主线程路径上
  const outsideStart = startSong.split('karaokeHandler.post')[0];
  assert.doesNotMatch(outsideStart, /\.prepare\(\)|\.release\(\)|\.seekTo|p\.volume =/);
});

test('MV 层只给 31：非 31 收层并摘画面，层挂在主屏根、bbox 用礼物同口径的可见窗包络', () => {
  assert.match(attach, /if \(folder != 31 \|\| root == null/);
  assert.match(attach, /detachKaraokeLayer\(\)[\s\S]*p\.setVideoSurface\(null\)/);
  assert.match(attach, /giftWindowMembers\(root, appliedScenes\)/);
  assert.match(attach, /tag = KARAOKE_TAG/);
  assert.match(attach, /root\.addView\(c,/);
});

test('层级：点歌层在礼物之上、频闪亮帧之下（黑幕始终压得住）', () => {
  const giftAt = stack.indexOf('giftAux.container?.bringToFront()');
  const karaAt = stack.indexOf('karaoke.container?.bringToFront()');
  const strobeAt = stack.indexOf('fxStrobeMain?.bringToFront()');
  assert.ok(giftAt >= 0 && karaAt > giftAt && strobeAt > karaAt, 'restackFxLayers 里 karaoke 顺序不对');
});

test('控制枚举齐全：pause/resume/next/prev/volume/seek 全在，stop 走收播；volume 0~100、seek 秒→毫秒夹时长', () => {
  ['"pause"', '"resume"', '"next"', '"prev"', '"volume"', '"seek"'].forEach(op =>
    assert.match(controlSong, new RegExp(`${op} ->`)));
  assert.match(controlSong, /if \(op == "stop"\) \{[\s\S]*stopKaraoke\(\)/);
  assert.match(controlSong, /\(value \/ 100\.0\)\.toFloat\(\)\.coerceIn\(0f, 1f\)/);
  assert.match(controlSong, /\(value \* 1000\.0\)\.toLong\(\)\.coerceIn\(0L, if \(d > 0\) d else Long\.MAX_VALUE\)/);
  assert.match(controlSong, /p\.hasNextMediaItem\(\)[\s\S]*p\.hasPreviousMediaItem\(\)/);
});

test('没在播点歌时控制回 OFFLINE；token 作废连点竞态', () => {
  assert.match(controlSong, /if \(!karaoke\.active\)[\s\S]*publishAck\(cmdId, false, "OFFLINE"\)/);
  // 起播与控制都在 post 前取 token、落地后比对，收播先生效就不再播回来
  assert.match(startSong, /val token = karaoke\.token[\s\S]*karaokeHandler\.post \{[\s\S]*if \(token != karaoke\.token\)/);
  assert.match(controlSong, /val token = karaoke\.token[\s\S]*karaokeHandler\.post \{[\s\S]*if \(token != karaoke\.token\)/);
});

test('收播收干净：快照清零、摘层、播放器 release 转 xvj-audio 线程', () => {
  assert.match(stop, /karaoke\.token\+\+/);
  assert.match(stop, /karaoke\.active = false/);
  assert.match(stop, /detachKaraokeLayer\(\)/);
  assert.match(stop, /karaokeHandler\.post \{ runCatching \{ p\.release\(\) \} \}/);
});

test('退出/停播/释放窗口一并收点歌；换格重建时 MV 层跟着包络重排', () => {
  assert.match(release, /stopAllGifts\(\)[\s\S]*stopKaraoke\(\)/);
  assert.match(refresh, /karaoke\.container != null\) attachKaraokeLayer\(31\)/);
});

test('心跳 song 快照：active 才带，五字段与契约一致（folder/material/position_ms/duration_ms/playing）', () => {
  assert.match(status, /if \(karaoke\.active && karaoke\.folderKey\.isNotEmpty\(\)\) \{/);
  ['folder', 'material', 'position_ms', 'duration_ms', 'playing'].forEach(k =>
    assert.match(status, new RegExp(`put\\("${k}", karaoke\\.`)));
  // 进度由 xvj-audio 线程 1s 一跳写快照，心跳线程只读 volatile 账
  assert.match(method('armKaraokeTick'), /karaoke\.positionMs = p\.currentPosition[\s\S]*karaoke\.playing = p\.isPlaying/);
  assert.match(main, /private class KaraokeState \{[\s\S]*@Volatile var player: ExoPlayer\? = null[\s\S]*@Volatile var active: Boolean = false/);
});

test('曲库进同步漏斗：对账扫到 32、清理按夹取音视频口径（CI #396 台架实测 A32 不下发之防）', () => {
  const syncScene = method('syncSceneFolders');
  const syncIds = method('syncFolderWithIds');
  assert.match(syncScene, /for \(i in 1\.\.32\) \{/);
  assert.match(syncScene, /playableFilesOf\(prefixedKey\)/);
  assert.match(syncIds, /it\.extension\.lowercase\(\) in syncExtsOf\(folderId\)/);
  assert.match(syncIds, /plan\.obsolete\.addAll\(playableFilesOf\(folderId\)\)/);
  assert.match(main, /private fun syncExtsOf\(folderId: String\): Set<String> =\s*\n\s*if \(folderId\.endsWith\("31"\) \|\| folderId\.endsWith\("32"\)\) VIDEO_EXTS \+ AUDIO_EXTS else VIDEO_EXTS/);
  assert.match(method('playableFilesOf'), /it\.isFile && it\.extension\.lowercase\(\) in exts/);
});

console.log(`\n${checks} karaoke regression checks passed`);
