# 一起听 (Listen Together) 🎵

基于 **Node.js**、**Express**、**Socket.IO** 与 **@neteasecloudmusicapienhanced/api** 开发的实时同步音乐空间与管理系统。

支持多用户创建或加入音乐房间，实时同步当前播放歌曲、播放进度秒数与歌单列表，房间内成员可搜索全网歌曲添加到歌单并自由拖拽或按键调整歌单播放顺序。内置安全管理后台（`/#/admin`），支持动态配置 API 参数与监控房间。

---

## ✨ 核心特性

- **房间管理**：支持一键创建房间、输入 6 位房间号加入房间，支持生成带房间参数的邀请链接。
- **大厅活跃房间浏览**：大厅展示当前正在活跃的房间列表、在线听友数及正在播放的歌曲。
- **实时播放进度同步**：
  - 后端作为房间主时间源（Master Clock），每秒统一计算并广播 `playback_sync`。
  - 自动校准不同客户端之间的网络漂移（防抖动容差），保证房间内多端音频同步播放。
- **网易云音乐 API 深度集成**：
  - 参考接口文档：[`NeteaseCloudMusicApiEnhanced`](https://neteasecloudmusicapienhanced.js.org/#/?id=neteasecloudmusicapienhanced)
  - 搜索歌曲：通过 `cloudsearch` 接口获取网易云音乐单曲列表。
  - 音频直链与智能解灰：优先获取 320kbps 高音质音频直链；对 VIP 专享或无版权限制歌曲自动调用内置 `song_url_match` 进行智能解灰匹配。
  - 高可用流代理：服务端提供 `/api/stream` 支持 HTTP Range 206 断点分段传输，彻底解决浏览器跨域与防盗链问题。
- **全功能歌单管理**：
  - 房间成员可随时搜索并将心仪歌曲添加进房间待播歌单。
  - 支持 **拖拽排序 (Drag & Drop)** 与 **上下按键排序 (▲/▼)**，实时将调整后的歌单顺序同步至全房间。
  - 支持切歌、下一首、上一首、点播列表中的特定歌曲或移除歌曲。
- **⚙️ 后台管理系统 (`/#/admin`) 与安全鉴权**：
  - 访问路径：`/#/admin`（可通过右上角导航直接进入或手动输入 URL）。
  - **安全鉴权**：访问管理功能必须通过管理员密码鉴权（默认密码：`admin`），生成 24 小时有效的 Bearer Token；支持在线修改管理员密码。
  - **API 参数配置**：
    - 音频偏好码率（320kbps / 128kbps / 999000 无损）。
    - 灰色/VIP歌曲解灰智能匹配开关。
    - 网易云 Cookie 维护（支持 VIP 账号登录鉴权）。
    - 外部自定义 API 地址（可选对接独立镜像服务）。
  - **房间监控与运维**：
    - 实时查看系统所有活跃房间、在线成员、播放进度。
    - 支持管理员一键清空房间歌单、强制解散房间。
  - **系统监控**：内存占用（RSS / Heap）、运行时间、Node 版本、实时在线听友总数。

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
服务默认启动于：
- 前台主页：`http://localhost:3000`
- 管理后台：`http://localhost:3000/#/admin` （默认密码：`admin`）

### 3. 运行自动化测试
```bash
npm test
node test_admin.js
```

---

## 📡 API 与路由说明

### 1. 前台接口
- `GET /api/rooms`：获取活跃房间列表
- `GET /api/room/:id`：获取指定房间当前完整状态
- `GET /api/search?keywords=...`：调用网易云音乐搜索单曲
- `GET /api/song/url?id=...`：获取指定歌曲的播放直链
- `GET /api/stream?id=...`：高可用音频分段代理流

### 2. 管理后台接口（需携带 Authorization: Bearer <token> 鉴权）
- `POST /api/admin/login`：管理员登录鉴权
- `GET /api/admin/check-auth`：验证管理 Token 有效性
- `POST /api/admin/logout`：注销管理 Token
- `GET /api/admin/config`：读取公开可配置项
- `POST /api/admin/config`：动态更新并保存可配置项
- `POST /api/admin/change-password`：修改管理员密码
- `GET /api/admin/rooms`：管理端全量房间数据
- `DELETE /api/admin/rooms/:id`：管理端强制解散房间
- `POST /api/admin/rooms/:id/clear`：管理端清空房间歌单
- `GET /api/admin/status`：系统实时运行状态
