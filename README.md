# 一起听 (Listen Together) 🎵

基于 **Node.js**、**Express**、**Socket.IO** 与 **@neteasecloudmusicapienhanced/api** 开发的实时同步音乐空间。

支持多用户创建或加入音乐房间，实时同步当前播放歌曲、播放进度秒数与歌单列表，房间内成员可搜索全网歌曲添加到歌单并自由拖拽或按键调整歌单播放顺序。

---

## ✨ 核心特性

- **房间管理**：支持一键创建房间、输入 6 位房间号加入房间，支持生成带房间参数的邀请链接。
- **大厅活跃房间浏览**：大厅展示当前正在活跃的房间列表、在线听友数及正在播放的歌曲。
- **实时播放进度同步**：
  - 后端作为房间主时间源（Master Clock），每秒统一计算并广播 `playback_sync`。
  - 自动校准不同客户端之间的网络漂移，保证房间内多端音频同步播放。
- **网易云音乐 API 深度集成**：
  - 参考接口文档：[`NeteaseCloudMusicApiEnhanced`](https://neteasecloudmusicapienhanced.js.org/#/?id=neteasecloudmusicapienhanced)
  - 搜索歌曲：通过 `cloudsearch` 接口获取网易云音乐单曲列表（包含歌曲名、歌手、专辑封面、时长等）。
  - 音频直链下发：通过 `song_url` 接口获取 320kbps 高音质音频直链，并由后端下发给所有房间成员播放。
- **全功能歌单管理**：
  - 房间成员可随时搜索并将心仪歌曲添加进房间待播歌单。
  - 支持 **拖拽排序 (Drag & Drop)** 与 **上下按键排序 (▲/▼)**，实时将调整后的歌单顺序同步至全房间。
  - 支持切歌、下一首、上一首、点播列表中的特定歌曲或移除歌曲。
- **精致 UI & 播放体验**：
  - 暗黑音乐空间质感，配有黑胶唱片旋转动效、动态波形徽标。
  - 自动处理现代浏览器对于音频无手势自动播放的静音阻断策略（提供一键开启伴听声音引导）。

---

## 🛠️ 技术架构

- **后端**：
  - Node.js + Express
  - Socket.IO（房间管理、双向事件通信与高频秒数同步广播）
  - `@neteasecloudmusicapienhanced/api`（网易云音乐交互：`cloudsearch` 搜索、`song_url` 直链解析）
- **前端**：
  - 原生现代 HTML5 / CSS3（CSS 变量、Flexbox / Grid、Glassmorphism 玻璃拟态）
  - 原生 JavaScript（Socket.IO Client、HTML5 Audio 同步引擎、HTML5 拖拽 API）

---

## 🚀 快速启动

### 1. 安装依赖
```bash
npm install
```

### 2. 启动服务
```bash
npm start
```
服务默认启动于：`http://localhost:3000`

### 3. 运行端到端自动化测试
```bash
npm test
```
自动运行 REST API 测试、多客户端 Socket.IO 房间创建/加入、搜索歌曲、添加歌曲直链广播、歌单调整顺序与播放秒数时钟同步的完整链路测试。

---

## 📡 API & 事件说明

### 1. HTTP 接口
- `GET /api/rooms`：获取活跃房间列表
- `GET /api/room/:id`：获取指定房间当前完整状态
- `GET /api/search?keywords=...`：调用网易云音乐搜索单曲
- `GET /api/song/url?id=...`：获取指定歌曲的播放直链

### 2. Socket.IO 核心事件
- `create_room` / `created_room_success`：创建房间
- `join_room` / `joined_room_success`：加入房间
- `room_state`：全量下发房间状态（歌单、当前歌曲直链、播放状态、在线成员）
- `playback_sync`：后端时钟每秒下发当前播放秒数
- `add_to_playlist`：向歌单添加歌曲（后端异步解析音频直链后广播）
- `reorder_playlist`：调整歌单顺序（支持拖拽或上下移动）
- `play_song_at` / `skip_song` / `toggle_playback` / `seek_playback`：播放控制
