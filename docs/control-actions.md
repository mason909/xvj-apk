---
status: active
last_verified: 2026-12-03
source_of_truth: xvj-apk/app/src/main/java/com/xvj/app/FxController.kt
---

# 受控 VJ 动作（设备侧契约）

> 状态：活跃。最后核对：2026-12-04。

2026-11-25 定，2026-11-28 补六色保持，2026-12-01 补跳动（BOUNCE）与闪色（STROBE_COLOR），2026-12-03 补派对点歌（song_play/song_control、曲库 31/32、音频分路），2026-12-04 曲库按样张扩成五大板块（31~35）并补队列序 / 轮播 / 置顶 / 时长，同日按老板「不要已点列表」口径把 `loop` 重定义为单曲循环（0=连播 / 1=这支反复播）、置顶只留云端端点不再下发。PAD / 云端下发的动作在盒子上的落点、回执与去重口径。
上层设计见 `xvj-pad/docs/architecture.md` §3/§10，DMX 特效数值见 `docs/dmx-fx-channels.md`。

## 1. 信封

命令经私有主题 `xvj/device/<id>/command`（qos1，id 与 fingerprint 双发）：

```json
{
  "cmd_id": "pc_m3k9x_1a2b3c",
  "room_id": "room_...",
  "src": "tablet",
  "action": "fx",
  "kind": "STROBE",
  "value": 8.0,
  "ts": 1764050000000,
  "ttl_ms": 3000
}
```

- `cmd_id`：服务端生成、全局唯一。设备按 LRU 256 去重，重复下发直接回放上次回执。
- `ts` + `ttl_ms`：`now - ts > ttl_ms` 直接回 `TIMEOUT`，不执行（断网积压的旧命令不能在现场突然生效）。
  2026-12-07 起放宽到 3s：盒子板子 RTC 不保时、联网对表误差可达 1~2s，1.5s 窗口会把正常命令全判过期
  （PAD 还会因此误报设备离线）。服务端等回执同步放宽到 3.2s。
- 没有 `cmd_id` 的旧命令照常执行、不回执（管理台现有命令不受影响）。

回执走 `xvj/device/<id>/ack`（qos1）：

```json
{ "cmd_id": "pc_m3k9x_1a2b3c", "ok": true, "rev": "1234", "ts": 1764050000123 }
{ "cmd_id": "pc_...", "ok": false, "err": "BUSY", "ts": 1764050000123 }
```

`err` 取值：`TIMEOUT` / `OFFLINE` / `AUTH` / `ACL` / `BUSY` / `CONFLICT` / `RATE_LIMITED` / `UNKNOWN`。
`rev` 是设备已应用的配置版本（没有就不带）；**回执只代表动作已落地，最终态一律以 rev 为准**。

## 2. 动作表

| action | 参数 | 落点 | 备注 |
| --- | --- | --- | --- |
| `apply_material` | `scene` A/B、`folder` 1..99、`material` 文件名、`window` all/main/second | `all`（PAD 0.1.29 起默认）：主副两块根上找同目录的在播窗口（共享组取基准）各换一次，没给共享组的成员随基准一起变；`main/second` 只给旧版 PAD 用 | 只换 playlist，不开第二路解码；同目录没有素材窗时退回该屏通用素材窗；各屏都没可播窗才回 `CONFLICT`；落点账（`videoSurfaces.folderKey`）改记到点播那一格，之后切格/重建/墙板照常恢复成本格轮播；**派对点歌正在放 MV 时点素材：点歌画面与声音一起收（2026-12-07 老板口径；素材落屏后画面就是素材，点歌不再留声）**；**落屏成功后代发该格「发码」（`wallpanel_bindings` 里 `source=emit` 那条）到 485，给中控换灯光（2026-12-09；与墙板同一根线，PAD 借此替换墙板）** |
| `gift_play` | `scene` A/B、`folder` 1..99、`material` 文件名 | 主/副两块根各一路 luma-key 解码，按该屏可见的 A/B/HDMI 素材窗逐窗同几何、crop 与变换合成 | 隐藏或禁用窗不出礼物；播完或 12s 自动收层；墙板全关中回 `BUSY` |
| `fx` | `kind` ∈ BLACKOUT/STROBE/ROTATE/ZOOM/LOOP/SPEED/COLOR/BOUNCE/STROBE_COLOR、`value` 浮点 | `FxController.apply(..., REMOTE)` | 与 DMX 同一状态机；DMX 正持有该特效时回 `BUSY`；COLOR、BOUNCE、STROBE_COLOR 只走远端 |
| `fx_clear` | — | `FxController.clearRemote()` | 只释放远端特效；DMX 已落地且仍持有的通道保留 |
| `pause_all` | — | 所有窗口播放器 `playWhenReady = false` | 无播放器回 `OFFLINE` |
| `resume_all` | — | 撤远端黑幕 + 恢复所有播放器 | 黑幕被 DMX 持有回 `BUSY` |
| `stop_all` | — | 远端黑场 alpha = 1（播放继续） | 与 PAD「全关」同义；被 DMX 持有时回 `BUSY` |
| `song_play` | `scene` A/B、`folder` **31~35**、`material` 文件名、`queue` 文件名数组（可选，≤500） | 派对点歌：盒子用**带音频**的专用播放器（`buildExoPlayer(withAudio=true)`，见 §6）起这一只，并按 `queue` 的顺序入队；队列与本机一只都对不上才退回整夹按名排序 | 31~35 = 五大板块（MTV/前场/中场/后场/定制），是 PAD 专用有声夹，与 1~30 的墙板/DMX 格子域不交叠，只经此动作的显式 folder 号到达；非 31~35 云端直接 400。**出不出画面只看扩展名**：视频挂 MV 层（画面+声音），音频只出声 |
| `song_control` | `op` ∈ pause/resume/next/prev/stop/volume/seek/loop、`value`（volume 0~100、seek 秒、loop 0/1，其余忽略） | 对当前点歌播放器做传输控制 | next/prev 在入队的清单里跳；seek 定位（上界钳到片尾前 1ms，贴 EOF 解码器不再出帧＝画面看着定格）；volume 改音量；loop 改单曲循环（1=这支反复播，0=整夹连播播完接下一支）；stop 收掉点歌播放器。MV 层另有定格看护：视频在播却连续 3s 无新帧上屏（这一支的首帧另给 8s 宽限，台架实测冷启动出帧可超 3s），先按当前位置关键帧重解、再重挂画面（台架 #400 实测重解才救得回来），两档用尽只记一次账（快退/快进后定格之防） |

数值口径（`fx` 的 `value`，与 DMX 的 raw 同一套语义）：

| kind | value | 释放值 |
| --- | --- | --- |
| BLACKOUT | 0..1（alpha） | 0 |
| STROBE | 0..20（Hz，50% 占空，白/黑交替） | 0 |
| ROTATE | -90..90（°/s，负=逆时针） | 0 |
| ZOOM | 1..2（倍，绕窗口中心） | 1 |
| LOOP | ≥0.5 = 开（只循环当前素材） | <0.5 |
| SPEED | 0.25..2.0 | 1 |
| COLOR | 整数 0..6：0 原色、1 全红、2 冰蓝、3 黑白、4 全绿、5 玫红、6 金色 | 0 |
| BOUNCE | ≥0.5 = 开（120 BPM 一拍 500ms 缩放 100%→110%→100%），<0.5 = 停 | 0 |
| STROBE_COLOR | 整数 0..6：0 白、1 黑、2 红、3 冰蓝、4 绿、5 玫红、6 金（频闪**亮帧**取色，与 `FxStrobeColor` 同线序） | 0 |

COLOR 的 1/2/4/5/6 会先把素材与 LOGO 去色，再按目标色做**线性加深**（灰度 `L` 与目标色 `C` 计算 `max(0, L+C-1)`），形成所选色的单色明暗；3 只把素材 TextureView 去色、保留明暗，黑幕和运维文字不变。0 撤掉效果。Android 12 及以上直接对素材窗和 LOGO 应用 RenderEffect；Android 12 以下五色回退为不透明纯色覆盖。礼物不参与 COLOR 着色或 MONO 去色。

未实现（本期不给入口）：`switch_scene`（设备侧没有运行时切幕入口）、任何配置写入（apply_material 不写 config/rev）。

## 3. 设备侧行为

- **单一落点**：特效只经 `FxController`（`app/src/main/java/com/xvj/app/FxController.kt`），DMX 通道 2..7 与 PAD 的 `fx` 共用它；COLOR、STROBE_COLOR 不占 DMX 通道，只接受 REMOTE，不存在第二份实现。
- **双屏形态**：当前为异显双路，主屏 3840×2160，副屏通过 `Presentation` 独立输出 1920×1080；不是切片克隆。
- **层级**（自下而上）：素材窗 < LOGO < 五色着色 < 礼物 < 频闪亮帧 < 全关黑布/特效黑幕 < 运维文字。Android 12 及以上五色直接作用于素材窗与 LOGO；Android 12 以下的纯色覆盖、礼物、频闪与黑幕都是运行期加进主副两块根，收层/重建后按账重排（`restackFxLayers`）。
- **礼物逐窗合成**：每块屏只保留一路礼物解码，成员取该屏当前可见的 A/B/HDMI 素材窗，复用 `windowGeom`、`cropRect`、透明度、亮度与旋转/镜像；隐藏窗、禁用窗和其他屏的窗口不参与。窗口更新/重建、点歌窗显隐和副屏热插拔都会重算成员。普通素材与礼物同语义：按显式 crop 取景并拉伸填满窗口，允许变形，不做隐藏比例裁切。
- **黑幕合成**：黑色幕布有效 alpha = max(墙板全关 ? 1 : 0, 特效黑场)；频闪是独立覆盖层，50% 占空「亮帧/画面」交替并位于黑色幕布之下。黑场压暗亮帧，墙板全关期间不闪亮帧（全关始终盖得住）。
- **闪色**：`STROBE_COLOR` 只决定频闪**亮帧**的取色（白/黑/红/冰蓝/绿/玫红/金，见 `strobeFlashArgb`，与 PAD 闪色带同色系）；暗帧始终是画面本身。1 = **快闪黑**（黑帧盖住画面一下、亮一下），与 BLACKOUT 的持续关灯不同语义，两者可叠加。频闪由 DMX 通道 3 驱动时亮帧恒为白，不跟随 PAD 闪色带（`fx.ownerOf(STROBE)` 判定）。闪色是偏好，`releaseAll` / `clearRemote` 都不抹它，窗口重建后按覆盖表重放。
- **旋转/缩放**：作用在窗口容器（配置的裁剪/旋转/镜像是 TextureView 内部的另一层），绕窗口中心；窗口重建后按覆盖表重放。
- **跳动**：BOUNCE 只接受远端，不占 DMX 通道。开启后按 120 BPM 一拍 500ms 循环缩放，`scale = 1 + 0.1 × (1 − cos 2πφ) / 2`，与 DMX ZOOM 相乘后作用于两块屏所有素材窗，不作用于 LOGO 与礼物；关闭、`fx_clear`、释放全部窗口、重建后都归 1.0 / 按覆盖表重放（重放相位从 0 开始）。
- **LOOP / 速度**：改播放器参数，换清单/重建后由 `playFolderInWindow` 重新落一次；LOOP 释放后回 `loopPlay ? ALL : OFF`。这两项仍可由 DMX 使用，但 PAD 已移除对应按钮。
- **色彩保持**：COLOR 与黑场独立；按住黑场时盖住当前色彩，松手恢复此前保持的色彩。切格、窗口重建、礼物起播与副屏热插拔都会重放色彩层。
- **不落 config、不进 rev**；退出到桌面 / `stop` / 释放全部窗口时特效与礼物一并释放。
- **DMX 所有权**：链路 5s 内收过帧且该通道非零 ⇒ DMX 持有，此时 PAD 对同一特效的写回 `BUSY`；链路 3s 收不到帧 ⇒ 全部特效释放并记 `DMX LOST`。首帧非零只记基线，不算实际画面所有者。

## 4. 云端入口

`POST /api/pad/command`（`Authorization: Bearer <PAD token>`）：

```json
{ "action": "fx", "kind": "STROBE", "value": 8.0 }
```

- 只认上表 9 个动作（7 个特效/素材 + 2 个点歌）；参数在云端先校验（scene/folder/material/window ∈ all·main·second/kind/value；点歌 folder ∈ 31~35、`queue` 是不超过 500 项的文件名数组、op 枚举、volume 0~100、seek ≥0、loop ∈ {0,1}），非法直接 400。
- 房间当前执行盒必须在线，否则 503 `OFFLINE`；同一 PAD 限 45 次/秒（XY 垫 30Hz 合并后仍有余量）。
- 云端生成 `cmd_id` 并挂起 HTTP 响应，等设备 ack（2s 超时）；回执原样带回 `{ok, err, cmd_id, rev}`，并记一条 `operation_logs.pad_command`。
- 管理台直测可走既有 `POST /api/devices/:id/command`（`DEVICE_ACTIONS` 已加入这 7 个动作，会原样下发参数）。

## 5. 验证清单（台架）

1. 配对 PAD → `fx STROBE 8` 看频闪、`fx STROBE 0` 立刻停；
2. DMX 注帧 STROBE 90 时 PAD 再写 STROBE → 回 `BUSY` 且画面不变；
3. 停注 3s → 全部特效回基线、格子不动、日志一条 `DMX LOST`；
4. 持特效时切幕/重建 → 旋转缩放与黑幕仍在（覆盖表重放）；
5. `apply_material` 点 A30 某只（`window=all`）→ 主副屏同目录素材窗一起换单只，落点账记到 A30；再点同目录别的只落回同一窗；墙板切别格 → 换到那一格的轮播；再按回 A30 那一格 → 本格轮播装回来（不再是"按了没反应"）；
6. `gift_play` → 主副屏可见的 A/B/HDMI 素材窗同位置出礼物，播完自动收；隐藏/禁用窗不出礼物；全关期间送礼回 `BUSY`；
7. 断网 2s 后点按 → 云端 503/超时，现场画面不动。
8. 六色逐个点击：主副屏素材与 LOGO 同时变所选色单色明暗且保持；切格、重建、送礼后颜色仍在；五个彩色块不露原素材彩色。
9. 黑白：主副屏素材只去色、明暗仍在，黑幕与 debug 文字不变；原色撤销。
10. 黑场钢琴键：按下全黑，松手恢复此前保持的色彩；取消触摸也会释放；DMX 持有黑场时 PAD 回 `BUSY`。
11. 礼物：A/B/HDMI 窗与礼物几何、crop、旋转一致；隐藏点歌窗或禁用窗后礼物同步消失；默认 crop 时整帧填满窗口（允许变形），显式 crop 时直接取景、无隐藏裁切；切格/重建/送礼后礼物仍在色彩层上方且不受 COLOR/MONO 影响，频闪亮帧和黑幕仍压住礼物。
12. 跳动：点开看两块屏素材窗 500ms 一拍缩放、LOGO 与礼物不动；再点一下归 1.0；叠加 DMX ZOOM 时倍率相乘；持有时切幕/重建仍跳（相位重来）；断网重连后 PAD 补发 0 收层。
13. 闪色：`fx STROBE_COLOR 2` 后按住频闪 → 亮帧是红色；`1` 变快闪黑（黑一下亮一下，不同于黑场常黑）；`0` 回白；先 `fx STROBE 8` 再由 DMX 注帧持有通道 3 → 亮帧恒白；全关再全开后闪色仍保留。
14. 点歌（派对）：`song_play folder=31 material=<某只>` → 盒子起**有声**专用播放器，视频出画面+声音、音频只出声，按 `queue` 顺序入队；换到 33~35 任一夹同样能起（五大板块）；`song_control op=next/prev` 在队列里跳、`volume 50` 改音量、`seek 30` 定位、`pause/resume` 暂停恢复、`loop 1` 后这一支反复播、`loop 0` 恢复整夹连播、`stop` 收掉点歌播放器；`folder` 传 30/36 → 云端 400；心跳 `status_data.song` 带 `{folder, material, position_ms, duration_ms, playing, loop}`，`GET /api/pad/song` 读回给 PAD 校准进度与单曲循环初值。

## 6. 派对点歌与音频分路（2026-12-03 落地，2026-12-04 按样张扩成五大板块）

- **曲库五夹**：A 幕 `folder 31=MTV`、`32=前场`、`33=中场`、`34=后场`、`35=定制`（样张五大板块，一夹一板块），是 PAD 专用有声夹。**夹号不决定画面**：曲库里放的是视频就挂 MV 层出画面，是音频就只出声，同一夹混放也行，换曲按扩展名翻。目录沿用 `materialDirOf`（sceneA/31…sceneA/35），`isSafeFolderName` 天然放行；不进素材竖轨（01~10）、不进墙板/DMX（1~30）、不进预设格（`PRESET_FOLDER_RE` 仍 01~30）。云端 `folder_names` 已放宽到 01~35，五夹可存店级名字，工作台/素材管理标签条默认兜底名 MTV/前场/中场/后场/定制。
- **队列序**：PAD 把屏幕上看到的顺序随 `song_play` 整份传成 `queue`（2026-12-04 起按文件名升序，不再有置顶排前）；本机缺一只就跳过该只，一只都对不上（视图太旧）才退回整夹按文件名排序。云端 `song_pins` 端点原样留着，PAD 侧已停用，盒子也不参与。
- **时长**：上传时云端 `ffprobe` 量出 `materials.duration_ms`，随素材清单下发给 PAD 显示；盒子只回自己播放器读到的 `duration_ms`，不做二次解析。
- **单曲循环**（`loop` 口径 2026-12-04 重定义）：`song_control op=loop value=1` → `REPEAT_MODE_ONE`（这一支反复播）；`value=0` → `REPEAT_MODE_ALL`（整夹连播，播完自动接下一支，队列转圈）。**没有已点列表，所以任何取值下都不会播完即收**；播放器 `STATE_ENDED` 只作为清单见底/播放器坏掉的兜底收播。这个偏好跟音量一样跨曲、跨收播保留，起播时照它落 `repeatMode`（默认关 = 连播）。
- **音频分路（防 #348 死锁）**：全机 ExoPlayer 统一走 `buildExoPlayer(withAudio)`。默认 `false` → `noAudioRenderersFactory()`，本机不出声、彻底避开 audioserver binder 卡主线程那条 ANR 链（见 §播放器出口注释）。只有点歌五夹用 `true`：播放器整体挂到 `HandlerThread("xvj-audio", THREAD_PRIORITY_AUDIO)` 的 looper 上，渲染器与 `AudioTrack` 注册都在这条独立线程初始化，audioserver 再僵也只卡音频线程，主线程心跳/UI 不受牵连。
- **状态回显**：点歌起播后，盒子把当前曲目塞进心跳 `status` 载荷的 `song` 字段（`xvj/device/{id}/status`，整段原文入 `devices.status_data`），带 `{folder, material, position_ms, duration_ms, playing, loop}`；云端 `GET /api/pad/song`（Bearer PAD token）读回，并附本店 `pins` 置顶清单。**不是实时进度**——心跳 30s 一段，进度条由 PAD 本地按 `duration_ms` 推算，本端点用于进派对页/断线重连校准一次、播放中每 15s 补校一次；设备没在播回 `song:null`。
- **域界不交叠**：`song_play` 的 folder 硬卡 31~35，`apply_material` 仍可 1~99（含 31~35 走无声素材链）。同一物理目录两种语义：点歌动作→有声专用播放器（可按扩展名出画面）；素材动作→并入既有无声素材窗，各走各的，互不接管。
- **墙板/DMX 让位（2026-12-04 老板定调「播了 MTV 之后按墙板要能回去」）**：MV 层盖在素材窗包络之上，墙板切格只动底下那一路，不收层的话现场就是"按了没反应"。口径 = **任何一次有效的墙板/DMX 切格触发（`applyPanelSource` 过了 exited 与去抖两道闸）先 `stopKaraoke()`，画面与声音一起收**，随后补一发心跳让云端立刻知道 `song` 没了。三条边界：
  - 去抖吃掉的重复帧（按下/松开两帧）不算按键，不收；
  - **全开/全关码不收点歌**——那两个码的语义一直是"覆盖层、播放不停"，命中即 return，走不到这里；
  - PAD 自己按「切歌/下一支」不受影响，那是点歌内部的推进。
  PAD 侧配套：派对页播放中每 15s 借本地播放头的节拍补校一次 `GET /api/pad/song`，否则盒子被墙板按停后进度条会一直空转（刚点完歌的 40s 保护窗照旧，最迟一两拍内认回「待机」）。
- **素材点播收歌 + 结束派对收素材（2026-12-07 老板口径，同日两改后的最终版）**：①**切 VJ 素材时点歌画面与声音一起收**（与墙板切格同语义，不再「让位留声」；`apply_material` 命中即 `stopKaraoke()`，`screenOff` 机制已删）。②**结束派对红键对 VJ 素材也生效**：`song_control stop` 除了收点歌，还把点播过的素材窗收回本格轮播（`restoreOnDemandMaterials`，与墙板切格同一解析 `resolveWindowFolder`），没有点播窗时零动作、照旧回 `ok`——红键在「没歌但素材点播中」时仍然可用（PAD 靠心跳 `windows[].on_demand` / `GET /api/pad/song` 的 `material_on_demand` 点亮）。摘层顺序仍有讲究——**先让播放器 `setVideoSurface(null)` 并等它落地，再摘视图**：反着来 Surface 先死，渲染器报 `FAILED_RUNTIME_CHECK`，播放器进错误态连音频一起停（#406 台架实测）。
- **PAD 的「结束派对」键（2026-12-04 老板加）**：走的是同一条 `song_control(stop)`——盒子把 MV 画面与音乐一起收，并连同点播中的 VJ 素材收回本格轮播（2026-12-07 起两头都收）。两步确认（第一下点亮红面、3s 内第二下才算数）纯在 PAD 侧，盒子只认最终那一条命令。