# Lumen · 全屏沉浸式「正在播放」

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Electron](https://img.shields.io/badge/Electron-28.3.3-47848F.svg)](https://www.electronjs.org/)
[![Platform](https://img.shields.io/badge/Platform-Windows%2010%2F11%20x64-0078D6.svg)](#下载)

> 把 Windows 正在播放的歌，变成一整块会呼吸的全屏画面。

![Lumen 正在播放](screenshots/hero.jpg)

Lumen 是一个 Windows 桌面小工具：打开后直接全屏，实时跟随系统媒体会话（SMTC）——无论是 Spotify、Apple Music、网易云音乐、QQ 音乐还是浏览器里的网页播放器——把大封面、黑胶唱片、随封面取色的极光背景、衬线大标题、可拖动进度条和上一首 / 播放暂停 / 下一首控制，铺满整块屏幕。

## 功能特性

- **全屏正在播放**：无边框全屏窗口，打开即用；鼠标静止 3 秒自动隐藏光标。
- **大封面 + 黑胶**：封面后露出缓缓旋转的黑胶唱片，播放时旋转、暂停停转；找不到封面时自动生成同色系渐变占位封面（带歌名首字与 Lumen 标记）。
- **封面取色**：在渲染进程用 Canvas 对封面聚类出 3 个主色，驱动极光光斑、模糊铺底、黑胶标签、底部取色色板与均衡器。
- **实时跟随系统媒体**：通过 PowerShell + WinRT `GlobalSystemMediaTransportControlsSessionManager` 每 700ms 读取当前会话的歌名、歌手、专辑、播放状态、进度/时长与控制能力；没有 SMTC 会话时回退读取网易云 / QQ 音乐窗口标题。
- **完整的播放控制**：上一首 / 播放暂停 / 下一首 / 进度点击与拖动；优先调用 SMTC 原生控制，失败时回退系统媒体键；乐观更新 + 超时回滚 + 错误提示，不会卡住状态。
- **编辑式全屏排版**：大封面与衬线标题占满画布，两侧竖排刊头、底部通栏信息条、右下描边「LUMEN」幽灵字、封面下方取色色板与年份；长英文 / 超长中文标题自动降档换行，上伸下伸字母完整显示。
- **响应式**：全屏 16:9（如 2560×1440@125%）、窗口 1600×900、小窗口 1000×640、竖屏（宽高比 ≤ 1:1）都有对应布局。
- **贴心细节**：播放时阻止息屏、封面结果本地持久化缓存、单实例锁、右键菜单、日志落盘。

| 暂停态 | 长标题 + 无封面占位 |
| --- | --- |
| ![暂停](screenshots/paused.jpg) | ![长标题](screenshots/long-title.jpg) |

| 空闲待机 | 窗口模式 |
| --- | --- |
| ![待机](screenshots/idle.jpg) | ![窗口](screenshots/windowed.jpg) |

<p align="center"><img src="screenshots/icon.png" width="112" alt="Lumen 应用图标"></p>

## 下载

前往 [Releases](../../releases/latest) 下载 `Lumen-1.0.0-win32-x64.zip`（约 120 MB）：

1. 解压到任意目录（例如桌面）。
2. 双击 `Lumen.exe`，自动进入全屏并跟随当前正在播放的歌曲。
3. 再次双击 `Lumen.exe` 不会多开，只会把已有窗口唤回前台。

免安装、无需 Node.js 环境；系统要求 Windows 10 1809+ / Windows 11 x64。包内附 `使用说明.txt`。

## 快捷键与鼠标

| 操作 | 作用 |
| --- | --- |
| `Space` | 播放 / 暂停 |
| `←` / `→` | 上一首 / 下一首（遵循播放器自身语义） |
| `F` 或 `F11` | 全屏 / 窗口切换（窗口模式 1600×900，可拖动） |
| `Esc` | 全屏时退出到窗口（窗口模式下不响应） |
| `Ctrl+W` | 退出 Lumen |
| 左键点击 / 拖动进度条 | 跳转播放位置（仅当播放器支持 SMTC 定位） |
| 鼠标悬停 | 按钮放大 + 功能提示；进度条变粗并出现滑块 |
| 鼠标右键 | 菜单：进入/退出全屏、重新载入界面、退出 Lumen |
| 右上角两个圆按钮 | 全屏/窗口切换、退出 |

> 关于「上一首」：Spotify 等播放器自身逻辑是播放超过约 3 秒时先回到本曲开头，连按两次（或连点两次）才会切到上一曲——Lumen 只是如实转发系统媒体控制。

## 工作原理

```
┌───────────────────────── Electron 主进程 (app/main.js) ─────────────────────────┐
│  media-bridge.ps1 (PowerShell + WinRT SMTC, 700ms/行 JSON) ──stdout──▶ 状态归一化 │
│  media-control.ps1 (TryTogglePlayPause / SkipNext / SkipPrevious /            │
│                     ChangePlaybackPosition，失败回退 VK_MEDIA_* 媒体键)          │
│  lib/cover-lookup.js (QQ 音乐 + iTunes + 网易云 → 打分排序 → 下载转 data URL)      │
│  IPC: lumen:command / lumen:toggle-fullscreen / lumen:exit-fullscreen / quit  │
│  BrowserWindow: 无边框 + 显式 setFullScreen(true)，单实例锁，powerSaveBlocker   │
└──────────────────────────────────────┬─────────────────────────────────────────┘
                                       │ preload.js (contextBridge → window.lumen)
┌──────────────────────────────────────▼─────────────────────────────────────────┐
│ 渲染进程 (app/renderer/)  contextIsolation + sandbox + CSP default-src 'none'   │
│  状态 → 排版/封面交叉淡入/背景模糊/取色极光；进度条 rAF 插值；乐观控制与回滚       │
└─────────────────────────────────────────────────────────────────────────────────┘
```

- **封面匹配**：先并发检索 QQ 音乐与 iTunes，按「歌名 + 歌手 + 专辑」做归一化文本打分与歌手匹配，命中后下载图片并在主进程转成 data URL；未命中再补充检索网易云（二次请求专辑详情图）。结果按曲目指纹缓存到 `%APPDATA%\Lumen\cover-cache.json`。
- **安全**：渲染进程禁用 Node 集成，仅通过 `contextBridge` 暴露精简 API；CSP 为 `default-src 'none'`，只加载本地资源与 `data:` 图片。
- **日志**：`%APPDATA%\Lumen\logs\main.log`（启动信息、切歌、封面命中、控制失败、退出原因等）。

## 目录结构

```
app/                       应用源码（整体放进 resources/app 即可运行）
  main.js                  Electron 主进程：窗口、IPC、媒体桥、控制队列、封面缓存、右键菜单、日志
  preload.js               contextBridge 暴露 window.lumen
  package.json
  renderer/
    index.html             结构 + 内联 SVG 图标
    style.css              全屏排版、背景/黑胶/极光、响应式
    app.js                 状态渲染、封面取色、进度条与全部交互
  media/
    media-bridge.ps1       SMTC 轮询 → UTF-8 JSON Lines
    media-control.ps1      SMTC 控制 + 媒体键回退
  lib/cover-lookup.js      封面检索、匹配打分与下载
  assets/
    fonts/                 Google Sans Flex、Noto Serif SC（OFL，见 OFL.txt）
    icons/lumen.ico        多尺寸应用图标
    noise.svg              背景噪点纹理
build/
  make-icon.mjs            纯 Node 生成多尺寸 lumen.ico（含 256 PNG）
  patch-exe-icon.py        纯 stdlib ctypes 改写 exe 图标资源（替代 rcedit）
  package.py               用官方 Electron zip 一键组装 / 打包便携版
使用说明.txt                随发布包分发的终端用户说明
LICENSE                    MIT
```

## 从源码运行 / 开发

不需要 `npm install`（Electron 由官方 zip 提供，应用本身零 npm 依赖）。

```powershell
# 1) 下载官方 Electron 28.3.3 (win32-x64) 并解压到 build/electron/
#    https://github.com/electron/electron/releases/download/v28.3.3/electron-v28.3.3-win32-x64.zip

# 2) 直接以开发模式启动（LUMEN_DEV=1 会把日志打到控制台并开启 DevTools）
$env:ELECTRON_RUN_AS_NODE = ""
$env:LUMEN_DEV = "1"
.\build\electron\electron.exe .\app
```

开发用环境变量（正常双击启动不会触发）：

| 变量 | 作用 |
| --- | --- |
| `LUMEN_DEV=1` | 控制台日志、DevTools、右键菜单显示「检查元素」 |
| `LUMEN_MOCK=idle\|track\|long` | 用内置演示数据检查界面（待机 / 短歌名 / 超长标题），不依赖真实媒体会话 |
| `LUMEN_USER_DATA=<dir>` | 覆盖 userData 目录（隔离测试） |

## 打包发布

```powershell
node build/make-icon.mjs app/assets/icons      # 如改了图标设计，先重新生成 lumen.ico
python build/package.py                        # 使用 build/electron-v28.3.3-win32-x64.zip
# → dist/Lumen-1.0.0-win32-x64/  与  dist/Lumen-1.0.0-win32-x64.zip  （约 120 MB）
```

`package.py` 会解压官方 Electron、把 `electron.exe` 改名为 `Lumen.exe`、写入 `lumen.ico`、移除 `default_app.asar`、复制 `app/` 到 `resources/app/`、附上 `使用说明.txt`，并打出以 `Lumen/` 为根目录的 zip。

## 许可与致谢

- 代码以 [MIT License](LICENSE) 开源。
- 界面字体 [Google Sans Flex](https://fonts.google.com/specimen/Google+Sans+Flex) 与 [Noto Serif SC](https://fonts.google.com/noto/specimen/Noto+Serif+SC) 均以 SIL OFL 1.1 授权，许可全文见 [`app/assets/fonts/OFL.txt`](app/assets/fonts/OFL.txt)。
- 运行时为 [Electron](https://www.electronjs.org/) 28.3.3（MIT 及内置 Chromium 的 BSD-style 许可）。
- 更多第三方说明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

## 已知限制

- 仅支持 Windows 10 1809+ / Windows 11 x64（依赖 WinRT SMTC）。
- 控制与定位依赖播放器对系统媒体会话的支持程度：个别播放器不支持定位时进度条只作展示；控制失败会提示并自动回滚界面状态。
- 封面来自 QQ 音乐 / iTunes / 网易云的公开检索接口，冷门曲目可能匹配不到而显示渐变占位封面。
- 英文长标题最多 3 行，超出部分按设计省略（正常歌名均能完整显示）。

---

**English (short)** — Lumen is a fullscreen "now playing" overlay for Windows built with Electron 28. No npm dependencies. It reads the current media session via WinRT SMTC, matches album art from public catalogs (QQ Music / iTunes / NetEase), derives a color palette from the cover, and offers prev / play-pause / next / seek controls with keyboard shortcuts. Download the portable zip from Releases and run `Lumen.exe`. MIT licensed.
