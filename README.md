# Capsule_P

A lightweight Windows desktop media capsule built with **Tauri v2**, **Rust**, **React**, and **WebGL2**.

輕量級 Windows 桌面媒體膠囊工具，採用 **Tauri v2**、**Rust**、**React** 與 **WebGL2** 打造。

---

## Features / 主要功能

- **Liquid Glass & Dynamic Themes** — Real-time WebGL2 refractive glass, Spotify theme, and smooth album-cover dynamic color transitions.
  - 實時 WebGL2 液態玻璃折射、Spotify 主題與切歌封面動態取色平滑過渡。
- **System Media Control (SMTC)** — Play/pause, seek, track switching, multi-source switcher, and real-time WASAPI audio spectrum visualizer.
  - 系統媒體控制（SMTC）、多播放來源切換與即時 WASAPI 頻譜視覺化。
- **Per-App Volume Mixer & Audio Tools** — Multi-device WASAPI session mixer, scene presets, call auto-ducking, sleep timer with safe fade-out, and Equalizer APO integration.
  - 跨裝置應用程式獨立混音器、場景預設、通話自動閃避、睡眠計時淡出與 Equalizer APO 整合。
- **Flexible Display Modes** — Compact, Expanded, Strip, Pulse, Micro-HUD (Clock / Pomodoro / Volume), and gesture-based Waterdrop mode with multi-monitor DPI edge auto-hide.
  - 多種顯示模式（精簡、展開、精簡條、單線聲波、微環境儀、手勢水珠）與多螢幕異構 DPI 邊緣自動隱藏。
- **4 Languages** — Traditional Chinese (`繁體中文`), Simplified Chinese (`简体中文`), English, and Japanese (`日本語`).

---

## Download / 下載

Get the latest release from [GitHub Releases](https://github.com/nosaechou-bot/Capsule-P/releases):

- **`Capsule_P_1.0.0_x64-setup.exe`** — Windows x64 NSIS Installer（安裝版）
- **`capsule-p.exe`** — Portable Windows x64 executable（免安裝版）

**Requirements / 系統需求**: Windows 10 (Build 19041+) or Windows 11 x64 with WebView2 Runtime.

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
cd src-tauri && cargo test --lib
```

---

## License

[MIT](./LICENSE)
