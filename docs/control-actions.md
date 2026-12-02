---
status: active
last_verified: 2026-12-01
source_of_truth: xvj-apk/app/src/main/java/com/xvj/app/FxController.kt
---

# 受控 VJ 动作（设备侧契约）

> 状态：活跃。最后核对：2026-12-01。

2026-11-25 定，2026-11-28 补六色保持，2026-12-01 补跳动（BOUNCE）与闪色（STROBE_COLOR）。PAD / 云端下发的动作在盒子上的落点、回执与去重口径。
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
  "ttl_ms": 1500
}
```

- `cmd_id`：服务端生成、全局唯一。设备按 LRU 256 去重，重复下发直接回放上次回执。
- `ts` + `ttl_ms`：`now - ts > ttl_ms` 直接回 `TIMEOUT`，不执行（断网积压的旧命令不能在现场突然生效）。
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
| `apply_material` | `scene` A/B、`folder` 1..99、`material` 文件名、`window` all/main/second | `all`（PAD 0.1.29 起默认）：主副两块根上找同目录的在播窗口（共享组取基准）各换一次，没给共享组的成员随基准一起变；`main/second` 只给旧版 PAD 用 | 只换 playlist，不开第二路解码；同目录没有素材窗时退回该屏通用素材窗；各屏都没可播窗才回 `CONFLICT`；落点账（`videoSurfaces.folderKey`）改记到点播那一格，之后切格/重建/墙板照常恢复成本格轮播 |
| `gift_play` | `scene` A/B、`folder` 1..99、`material` 文件名 | 主/副两块根各一路 luma-key 解码，按该屏可见的 A/B/HDMI 素材窗逐窗同几何、crop 与变换合成 | 隐藏或禁用窗不出礼物；播完或 12s 自动收层；墙板全关中回 `BUSY` |
| `fx` | `kind` ∈ BLACKOUT/STROBE/ROTATE/ZOOM/LOOP/SPEED/COLOR/BOUNCE/STROBE_COLOR、`value` 浮点 | `FxController.apply(..., REMOTE)` | 与 DMX 同一状态机；DMX 正持有该特效时回 `BUSY`；COLOR、BOUNCE、STROBE_COLOR 只走远端 |
| `fx_clear` | — | `FxController.clearRemote()` | 只释放远端特效；DMX 已落地且仍持有的通道保留 |
| `pause_all` | — | 所有窗口播放器 `playWhenReady = false` | 无播放器回 `OFFLINE` |
| `resume_all` | — | 撤远端黑幕 + 恢复所有播放器 | 黑幕被 DMX 持有回 `BUSY` |
| `stop_all` | — | 远端黑场 alpha = 1（播放继续） | 与 PAD「全关」同义；被 DMX 持有时回 `BUSY` |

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

- 只认上表 7 个动作；参数在云端先校验（scene/folder/material/window ∈ all·main·second/kind/value），非法直接 400。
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