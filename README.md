# Capsule_P

A lightweight Windows desktop utility that keeps media playback, per-app volume, and everyday audio tools docked at the edge of your screen — so you don't have to Alt-Tab out of work or games just to skip a track or turn down Discord.

輕量級 Windows 桌面音訊與媒體工具，常駐於螢幕邊緣。切歌、調整個別應用程式音量、套用等化器或開啟專注計時，都不用再 Alt-Tab 跳出工作視窗或遊戲。

---

## Why It's Practical / 為什麼實用

On Windows, everyday audio tasks are scattered across the taskbar, the Volume Mixer, individual media players, and third-party EQ tools. Capsule_P puts the controls you actually reach for in one small edge-docked bar that stays out of the way until you need it, uses almost zero CPU when idle, and ships as a ~2.8 MB installer.

在 Windows 上，控制音樂、個別程式音量、通話閃避與等化器，通常得在工作列、音量混音器、播放器與外部軟體之間來回切換。Capsule_P 把這些每天都會用到的功能集中在一個會自動貼邊隱藏的小工具裡，待機幾乎不佔用 CPU，安裝檔也只有約 2.8 MB。

---

## Features / 主要功能

- **Edge-Docked Media Control (SMTC) / 隨手可得的媒體控制**
  Play/pause, seek, skip tracks, and switch between active players (Spotify, browsers, local players, etc.) directly from the screen edge without Alt-Tabbing out of fullscreen work or games.
  免切換視窗即可播放／暫停、拖曳進度、切歌，並在多個播放來源間快速切換。

- **Multi-Device Per-App Volume Mixer & Scene Presets / 跨裝置分程式混音與場景預設**
  Adjust volumes and mute Spotify, Discord, browsers, and games across speakers and headsets from a single panel. Switch balances in one click with scene presets like **Focus**, **Gaming**, and **Late Night**.
  在同一個面板控制喇叭與耳機上的各個應用程式音量，並支援「專注」、「遊戲」、「深夜」等場景一鍵切換。

- **Call Auto-Ducking / 通話自動閃避**
  Automatically lowers or pauses background music when a voice or video call starts, then restores your volume smoothly when the call ends.
  偵測到語音或視訊通話開始時自動降低或暫停音樂，通話結束後自動恢復原本音量。

- **Sleep Timer with Smooth Fade-Out / 睡眠計時平滑淡出**
  Set a countdown timer that gradually fades out audio instead of cutting it off abruptly — and safely restores the system master volume on exit.
  倒數結束時平滑淡出音量，不再突然斷音；程式關閉時也會安全還原系統主音量。

- **Equalizer APO Integration / 內建 Equalizer APO 整合**
  Manage Equalizer APO presets directly inside Capsule_P, with automatic per-app EQ switching when different audio sources are active.
  直接在工具內管理 Equalizer APO 設定，並可依不同應用程式自動切換對應的 EQ 預設。

- **Micro-HUD & Minimal Display Modes / 微環境儀與極簡顯示模式**
  Switch between expanded, compact, strip, pulse, and gesture modes when you want minimal distraction. Includes a built-in Micro-HUD for the clock, Pomodoro timer, and quick volume control.
  需要專心時可切換為精簡條、單線聲波或手勢模式，並內建時鐘、番茄鐘與快速音量微環境儀。

- **Multi-Monitor Edge Auto-Hide & Lightweight Footprint / 多螢幕自動隱藏與輕量常駐**
  Properly handles mixed-DPI multi-monitor setups with automatic edge hiding. Near-zero idle CPU usage, ~2.8 MB installer, built with Tauri v2 and Rust.
  支援多螢幕異構 DPI 邊緣自動隱藏，採用 Tauri v2 與 Rust 開發，體積小巧且低資源佔用。

- **4 Languages / 支援四種語系**
  `繁體中文` / `简体中文` / `English` / `日本語`

---

## Download / 下載

Download `v1.0.0` from [GitHub Releases](https://github.com/nosaechou-bot/Capsule-P/releases/tag/v1.0.0):

- [`Capsule_P_1.0.0_x64-setup.exe`](https://github.com/nosaechou-bot/Capsule-P/releases/download/v1.0.0/Capsule_P_1.0.0_x64-setup.exe) — Windows x64 Installer（安裝版，~2.8 MB）
- [`capsule-p.exe`](https://github.com/nosaechou-bot/Capsule-P/releases/download/v1.0.0/capsule-p.exe) — Portable Windows x64 executable（免安裝版）

**Requirements / 系統需求**: Windows 10 (Build 19041+) or Windows 11 x64 (with WebView2 Runtime).

---

## Build from Source / 從原碼建置

Prerequisites: **Node.js 20+**, **Rust (stable)**, and **Visual Studio C++ Build Tools**.

```powershell
npm install
npm run tauri dev     # Development
npm run tauri build   # Release (.exe & NSIS installer)
```

### Tests / 測試

```powershell
node --experimental-strip-types --test tests/capsuleLogic.test.ts
npx tsc --noEmit
Push-Location src-tauri; cargo test --lib; Pop-Location
```

---

## License

[MIT](./LICENSE)
