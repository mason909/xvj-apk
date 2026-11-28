---
status: active
last_verified: 2026-11-28
source_of_truth: xvj-apk/.github/workflows/build.yml
AIGC:
    ContentProducer: Minimax Agent AI
    ContentPropagator: Minimax Agent AI
    Label: AIGC
    ProduceID: "00000000000000000000000000000000"
    PropagateID: "00000000000000000000000000000000"
    ReservedCode1: 3045022100bb181d1fa161fdd3002644825867e740a5963b0118de6f373984b236d4a0fcc402204575dded076da9858c9054e2f1491ec00691000b165d70c39da1f0f4e6e05fe6
    ReservedCode2: 3046022100835ed0dc99bb90afd32aa8137eebb9585a65bb1f2cfe1cc6b7a3ec2ad8807c02022100c365135fc237127ca380414acbae8f4c8a62b7bd5cd6e8d3c8f5f7f228a0f392
---

# XVJ Android APK 构建指南

> 状态：活跃。最后核对：2026-11-28。正式产物统一走 GitHub Actions，本地 Gradle 仅用于调试。

## 1. 当前构建入口

- Workflow：[`.github/workflows/build.yml`](.github/workflows/build.yml)
- 触发：push `main` 或手动 `workflow_dispatch`
- 环境：JDK 17、Android SDK 34、Gradle 8.2、AGP 8.2.0、Kotlin 1.9.20
- 版本：`versionCode = GITHUB_RUN_NUMBER`，`versionName = <run>`
- 产物：artifact `xvj-apk-<run>`，APK 文件名 `xvj-<run>.apk`
- 最新成功构建：[Actions #376](https://github.com/mason909/xvj-apk/actions/runs/46126865795)，提交 `3c076fa`

### 必需 Secrets

| Secret | 用途 | 缺失后果 |
| --- | --- | --- |
| `XVJ_DEBUG_KEYSTORE` | Base64 编码的固定 debug keystore | CI 会警告并可能生成随机签名，无法覆盖安装/OTA |
| `XVJ_MQTT_DEVICE_PW` | 写入 `BuildConfig.MQTT_DEVICE_PASSWORD` | APK 无法通过 broker 鉴权 |

固定证书 SHA-256 必须以 workflow 日志输出为准：
`D2:B0:8C:51:A0:BC:CA:1F:2B:C2:9F:20:FD:8F:F5:F3:92:77:25:A9:CE:3D:83:55:B7:70:EF:03:C5:C9:60:DF`。

## 2. 本地调试构建

前置：JDK 17、Android SDK Platform 34、Build Tools 34.0.0。仓库已带 Gradle Wrapper，**不要另装 Gradle，也不要从 `master` 下载 wrapper**。

```bash
./gradlew :app:signingReport
./gradlew assembleDebug
```

输出：`app/build/outputs/apk/debug/app-debug.apk`。

本地签名读取 `~/.android/debug.keystore`。需要覆盖安装 CI 包时，先把固定 keystore 恢复为该文件；否则随机签名会被系统拒绝。

## 3. 项目结构

```text
xvj-apk/
├── app/src/main/java/com/xvj/app/
│   ├── MainActivity.kt          播放、窗口、显示、MQTT、受控动作主入口
│   ├── FxController.kt          DMX 与远端特效唯一状态机
│   ├── ShareCanvasView.kt       同格共享解码与 GL 合成
│   ├── serial/                  485 墙板协议与帧解析
│   └── res/                     布局、字体、图片与网络配置
├── app/src/main/AndroidManifest.xml
├── app/build.gradle
├── build.gradle
├── gradle/wrapper/gradle-wrapper.properties
└── .github/workflows/build.yml
```

## 4. 已实现能力

- Media3/ExoPlayer 多窗口播放、素材同步、播放列表与切格恢复。
- MQTT 注册、配置/命令下发、状态与日志上报、OTA 版本回传。
- 窗口编辑、输出基准、主副屏异显（`Presentation`）、LOGO 叠加与礼物叠播。
- 485 墙板学习/跟随、DMX512 切格与 CH2~7 特效。
- PAD/云端受控动作：换素材、送礼、特效、暂停/恢复、全关；`cmd_id` 去重与 ack 回执。
- 六色保持：五个不透明纯色覆盖；黑白仅对 TextureView 去色，保留明暗。
- HDMI IN 采集（依赖 CX3588 相机 HAL 与 `CAMERA` 权限）。

完整契约见 [docs/control-actions.md](docs/control-actions.md) 与 [docs/dmx-fx-channels.md](docs/dmx-fx-channels.md)。

## 5. 技术参数

| 参数 | 值 |
| --- | --- |
| applicationId | `com.xvj.app` |
| compileSdk / targetSdk | 34 |
| minSdk | 24（Android 7.0） |
| JDK / Kotlin | 17 / 1.9.20 |
| Gradle / AGP | 8.2 / 8.2.0 |
| 播放器 | Media3 ExoPlayer 1.2.1 |
| MQTT | Eclipse Paho 1.2.5 |

## 6. 权限

主要包括：`INTERNET`、`ACCESS_NETWORK_STATE`、`READ_EXTERNAL_STORAGE`、`READ_MEDIA_VIDEO`、`CAMERA`、`RECEIVE_BOOT_COMPLETED`、`WAKE_LOCK`、`FOREGROUND_SERVICE`、`FOREGROUND_SERVICE_SPECIAL_USE`、`POST_NOTIFICATIONS`、`REQUEST_INSTALL_PACKAGES`。

HDMI IN 需要 `CAMERA`；CX3588 门店镜像有 root 时可通过 `su -c pm grant` 静默授予，无 root 才弹系统框。

## 7. 产物验收

下载 artifact 后至少核对：

```bash
md5sum xvj-<run>.apk
sha256sum xvj-<run>.apk
apksigner verify --print-certs xvj-<run>.apk
aapt2 dump badging xvj-<run>.apk | head -5
unzip -l xvj-<run>.apk | grep -E 'classes.*dex'
```

再核对 `versionCode == run`、证书指纹、文件大小与 dex 锚点；不要只看文件名。
