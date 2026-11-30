# 一起听 (Listen Together) 🎵 架构与全代码逻辑开发文档

> 本文档深入全面地剖析「一起听 (Listen Together)」项目的全套内部代码逻辑、系统架构、通信协议、时钟同步算法、权限安全模型、异步竞态控制与状态持久化设计。

---

## 目录
1. [系统整体架构与模块职责划分](#一系统整体架构与模块职责划分)
2. [匿名会话、统一昵称与房主恢复](#二匿名会话、统一昵称与房主恢复)
3. [房间全生命周期与数据模型 (RoomManager)](#三房间全生命周期与数据模型-roommanager)
4. [三级权限控制与前端视图隔离逻辑](#四三级权限控制与前端视图隔离逻辑)
5. [本地房间存储与分流逻辑 (LocalRooms)](#五本地房间存储与分流逻辑-localrooms)
6. [时钟同步算法：锚点时间 + 事件驱动 + 低频校准](#六时钟同步算法锚点时间--事件驱动--低频校准)
7. [起播缓冲对齐与直链高可用兜底机制](#七起播缓冲对齐与直链高可用兜底机制)
8. [切歌与 Seek 异步竞态版本号控制 (Version Guards)](#八切歌与-seek-异步竞态版本号控制-version-guards)
9. [状态持久化分层与服务重启恢复机制](#九状态持久化分层与服务重启恢复机制)
10. [身份与凭据安全加固 (SHA-256 与公网安全部署)](#十身份与凭据安全加固-sha-256-与公网安全部署)
11. [网易云音乐接口对接与分段流媒体代理](#十一网易云音乐接口对接与分段流媒体代理)
12. [部署者管理后台与隐蔽入口安全机制](#十二部署者管理后台与隐蔽入口安全机制)
13. [WebSocket 实时事件交互协议全集](#十三websocket-实时事件交互协议全集)
14. [REST API 接口规范与参数说明](#十四rest-api-接口规范与参数说明)
15. [自动化测试套件说明](#十五自动化测试套件说明)
16. [Docker 部署与多架构镜像构建 (GHCR)](#十六docker-部署与多架构镜像构建-ghcr)

---

## 一、系统整体架构与模块职责划分

系统基于 **Node.js (Express)**、**Socket.IO** 与客户端纯原生 ES6 模块构建，前后端代码严格按照单一职责原则进行分层拆分。

```
├── server.js                          # 应用启动入口、Socket.IO 初始化与路由装配
├── config.json                        # 本机运行配置（API、房间、管理员哈希等），首次运行自动生成，不纳入版本控制
├── config.example.json                # 配置模版（唯一提交到仓库的配置示例）
│
├── data/                              # 运行时持久化关键状态数据目录
│   └── listen.db                      # SQLite 数据库文件 (长期房间元数据、歌单、锚点播放状态、管理员活跃 Token)
│
├── services/                          # 核心业务服务层
│   ├── db.js                          # SQLite 数据库服务层 (基于 Node 原生 node:sqlite，WAL 高性能模式)
│   ├── guestService.js                # 匿名会话和服务端昵称
│   ├── configService.js               # 动态配置、SHA-256 密码哈希与 Token 鉴权持久化
│   ├── neteaseApi.js                  # 网易云音乐 API 深度封装（搜索、直链、解灰代理）
│   └── roomManager.js                 # 房间状态机、锚点时钟、竞态版本控制、持久化与生命周期
│
├── sockets/                           # 实时通信层
│   └── roomSocketHandler.js           # 房间 WebSocket 事件监听与业务分发（事件驱动同步）
│
├── routes/                            # HTTP 路由层
│   ├── apiRoutes.js                   # 前台公共 API 接口（房间列表、搜索、音频流分段代理）
│   └── adminRoutes.js                 # 管理控制台受保护 API 接口
│
└── public/                            # 前端单页面应用 (SPA)
    ├── index.html                     # 主结构页面（大厅、房间内、管理后台及弹窗）
    ├── style.css                      # 完整视觉样式体系（玻璃拟态、响应式排版）
    └── js/                            # 模块化前端脚本
        ├── state.js                   # 全局响应式状态（含 anchorSeconds、roomVersion）与 DOM 索引
        ├── guest.js                   # 匿名会话初始化和统一昵称设置
        ├── recovery.js                # 私下展示、复制和使用房主恢复码
        ├── localRooms.js              # 纯本地浏览器存储管理器（创建与加入严格隔离）
        ├── audioPlayer.js             # HTML5 Audio 封装、起播缓冲对齐、直链降级与平滑容差校准
        ├── lobby.js                   # 大厅交互（创建房间、加入房间、房间网格渲染）
        ├── room.js                    # 房间视图交互、权限视图动态切换、设置与删除
        ├── playlist.js                # 歌单拖拽与按键顺序调整、切歌、点播控制
        ├── search.js                  # 音乐搜索、防抖请求、动态添加到歌单
        ├── admin.js                   # 管理控制台认证、配置热更新与活跃监控
        ├── utils.js                   # 工具函数（时间格式化、XSS 转义、Toast 提示）
        └── main.js                    # 主路由分发器、Socket 事件统一接收调度
```

---

## 二、匿名会话、统一昵称与房主恢复

无需注册。首次打开可直接浏览大厅；建房、进房或恢复房主前设置一个 **1–12 字昵称**。点击顶栏昵称可修改，同一浏览器会话中的所有房间和已连接标签页同步更新。允许重名；昵称不是权限凭据。历史歌单中的添加者名称是添加当时的快照。

- `GET /api/guest` 初始化匿名会话或读取当前昵称；`PUT /api/guest` 接受 `{ "username": "新昵称" }`。会话依靠随机 `HttpOnly; SameSite=Lax` Cookie，不采集设备指纹。SQLite 的 `guest_sessions` 表保存令牌摘要、独立访客 ID、昵称及到期时间，不保存令牌原文。Cookie 有效期为一年；浏览器清除 Cookie、过期或换设备即为新的匿名访客。
- Socket 握手必须带有效会话 Cookie。身份、权限和操作通知的昵称由服务端取得，不接受事件载荷中的 `userId` 或 `username` 自行认领。每条连接同时只加入一个业务房间，不同标签页可加入不同房间。
- **邀请链接用于听歌，恢复码用于接管房间。** 新建长期房间时，单独向创建者展示恢复码，请自行保存。新设备在大厅设置昵称后，输入房间号与恢复码即可找回该房间的房主身份。每次使用都会轮换，旧码立即失效，旧会话不再拥有房主权限。此操作不恢复原访客的昵称、其他房间角色或本地浏览记录。临时房间不签发恢复码。
- 公网部署使用 HTTPS，并设置 **`NODE_ENV=production`**，以便反向代理终止 TLS 时仍设置 `Secure` Cookie。反向代理应保留原始 `Host` 并支持 Socket.IO 升级。管理员后台仍有独立的登录和 Token，不使用访客凭据。

---

## 三、房间全生命周期与数据模型 (RoomManager)

房间模型是系统的核心状态机，代码集中于 [services/roomManager.js](file:///d:/Downloads/工具/一起听/services/roomManager.js)。

### 1. 房间内存数据结构
每个房间为一个高聚合的 JavaScript 对象：
```javascript
{
  id: "7A9B2C",                      // 6位大写随机字母数字房间代码
  name: "我的音乐空间",                // 房间名称
  ownerSocketId: "...",               // 房主当前 Socket 连接 ID
  ownerUserId: "guest_...",              // 房主匿名访客 ID（跨连接不变）
  adminUserIds: Set<string>,          // 管理员访客 ID 集合
  members: Map<socketId, Member>,     // 在线成员字典
  playlist: Array<Song>,              // 房间待播歌单
  currentIndex: 0,                    // 当前播放歌曲索引
  anchorSeconds: 45,                  // 锚点基准播放秒数
  anchorTimestamp: 1774000045000,     // 记录锚点秒数时的服务端时间戳
  isPlaying: true,                    // 当前是否处于播放状态
  version: 12,                        // 状态递增版本号 (用于并发切歌与 Seek 竞态控制)
  isTemporary: false,                 // 是否为临时房间 (true/false)
  isVisible: true,                    // 大厅是否可见 (true/false)
  bitrate: 320000,                    // 房间播放音质 (128000 / 320000 / 999000 / 1999000)
  passwordHash: "a9b8c7...",          // 加盐 SHA-256 密码哈希 (内存与磁盘绝不存明文)
  hasPassword: true,                  // 公开属性：是否设有访问密码
  createdAt: 1774000000000,           // 房间创建时间戳
  lastJoinedAt: 1774000000000,        // 最后有成员加入的时间戳 (用于超时清理)
  savedState: null                    // 长期房间全员离线时保留的记忆数据
}
```

### 2. 临时房间 (Temporary Room) 销毁逻辑
- **判定标准**：创建时勾选 `isTemporary = true`。
- **自动销毁**：当最后一名成员离线（`room.members.size === 0`）时，系统立刻释放该房间所有内存数据，销毁房间码，歌单与播放进度彻底清空，大厅不再展示，且**绝不落盘持久化**。

### 3. 普通/长期房间 (Persistent Room) 挂起与恢复逻辑
- **全员离线保存状态**：当普通房间成员全部离线时，系统记录静止秒数并安全保存：
  ```javascript
  const curSec = this.getCurrentPlaybackSeconds(room);
  room.isPlaying = false;
  room.anchorSeconds = curSec;
  room.anchorTimestamp = Date.now();
  room.savedState = {
    songId: currentSong ? currentSong.id : null,
    currentSeconds: curSec,
    savedAt: Date.now()
  };
  this.savePersistentRooms();
  ```
- **成员重返恢复**：当后续有任意成员重新输入房间号加入时：
  1. 系统识别到挂起状态 `room.savedState`；
  2. 触发 `neteaseService.getSongUrl(songId, room.bitrate)` 向网易云音乐接口换取**全新未过期的音频直链**；
  3. 将换取到的直链注入歌曲对象，并自动同步恢复到 `savedSeconds` 继续播放；
  4. 清除 `savedState`，下发全新播放状态给全房间。

### 4. 长期房间超时清理逻辑 (Inactive Auto-Deletion)
- **触发机制**：系统全局定时器每 30 秒执行一次 `checkInactiveRooms()`。
- **清理判定**：
  若满足 `!room.isTemporary && room.members.size === 0`，且当前时间距离 `room.lastJoinedAt`（最后有人加入时间）超过设定的天数阈值：
  $$\Delta t \ge n \times 24 \times 3600 \times 1000\text{ ms}$$
- **参数控制**：天数 $n$ 默认为 7 天，网站部署者可直接在后台控制台（`/#/admin`）修改并即时保存应用。
- **销毁动作**：自动彻底从服务端内存与持久化文件中删除该房间。

### 5. 房主主动删除房间与错误类型精准区分
- **房主删除**：房主调用 `delete_room`，后端核验身份后彻底销毁房间，并记录到 `deletedRoomIds` 集合中，同时广播 `room_deleted` 强制移出当前在线所有成员。
- **状态区分规则**：
  - 当通过历史记录重返一个已被房主删除的房间时：后端返回 `ROOM_DELETED`，前端明确显示 **`该房间已删除`**，并从本地已加入记录中清除；
  - 当输入或搜索一个从未存在过的房间码时：后端返回 `ROOM_NOT_FOUND`，前端明确显示 **`找不到该房间`**。

---

## 四、三级权限控制与前端视图隔离逻辑

### 1. 三级权限模型
| 角色 | 标识 | 权限范围 |
| :--- | :--- | :--- |
| **👑 房主 (Owner)** | `owner` | 最高权限：任免管理员、删除/解散房间、修改房间名称/音质/可见性、切歌/暂停/播放/拖动进度条、调整歌单、搜索添加歌曲 |
| **🛡️ 管理员 (Admin)** | `admin` | 操作权限：切歌/暂停/播放/拖动进度条、调整歌单顺序、搜索添加歌曲 |
| **👤 普通成员 (Member)**| `member` | 听歌模式：仅可听歌、搜索歌曲、添加歌曲到歌单 |

### 2. 前端界面层级强制隔离
为了给予普通成员最佳的沉浸式听歌体验并避免误触或越权操作，前端针对 `member` 角色执行了**彻底的 DOM 控件隐藏**（见 [public/js/room.js](file:///d:/Downloads/工具/一起听/public/js/room.js)）：
- 播放控制栏 (`#playerControls`)、上一首 (`#prevSongBtn`)、暂停/播放 (`#playPauseBtn`)、下一首 (`#nextSongBtn`) 针对普通成员直接添加 `.hidden` 类从视觉上隐藏；
- 替换为温和的听歌提示条：“`💡 成员听歌模式（可搜索并添加歌曲）`”；
- 进度条拖拽光标设为 `default`，禁用点击寻道交互；
- 歌单列表中的上下移动调序按钮 (`▲ / ▼`) 及拖拽抓手在普通成员视图中全部隐去；
- 房主专属设置按钮 (`#openSettingsBtn`) 及删除房间按钮 (`#deleteRoomTopBtn`) 仅对 `owner` 展示。

### 3. 服务端双重鉴权防御
即便恶意用户绕过前端修改 DOM 或直接发送 WebSocket 报文，服务端统一在 [sockets/roomSocketHandler.js](file:///d:/Downloads/工具/一起听/sockets/roomSocketHandler.js) 判定：
- `toggle_playback`、`seek_playback`、`skip_song`、`reorder_playlist` 均必须通过 `roomManager.canControlPlayback(room, socket.id)` 校验；
- `set_admin`、`revoke_admin`、`update_room_settings`、`delete_room` 必须通过 `roomManager.isOwner(room, socket.id)` 校验；
- 未获授权调用直接返回 `error_message: 权限不足`。

---

## 五、本地房间存储与分流逻辑 (LocalRooms)

在用户本地浏览器实现房间快速重返能力，代码位于 [public/js/localRooms.js](file:///d:/Downloads/工具/一起听/public/js/localRooms.js)。

### 1. 存储键名严格分离
- `listen_my_created_rooms`：**我创建的房间**专属存储槽。
- `listen_my_joined_rooms`：**我加入过的房间**专属存储槽。

### 2. 自动分流与单向排他规则
当用户在房间内更新或保存记录时调用 `saveRoomRecord({ id, name, role, ... })`：
1. **若当前角色是房主 (`role === 'owner'`)**：
   - 写入 `listen_my_created_rooms`；
   - **立即从 `listen_my_joined_rooms` 中移除该房间 ID**；
   - 严格保证：自己创建的房间**绝对不会**混入加入过的房间列表中。
2. **若当前角色是成员或管理 (`role !== 'owner'`)**：
   - 若服务端角色已不再是房主，从 `listen_my_created_rooms` 移除此房间（例如恢复码已转移所有权）；
   - 写入 `listen_my_joined_rooms`。
3. **渲染隔离**：
   - 大厅上方独立渲染「👑 我创建的房间」（支持进入管理与卡片删除）；
   - 大厅下方独立渲染「🕒 我加入过的房间」（支持点击重返与清空历史）。

---

## 六、时钟同步算法：锚点时间 + 事件驱动 + 低频校准

旧版本采用服务端每秒全量向所有房间广播 `playback_sync`，在多房间并发时不仅带来高昂的网络 I/O 与 CPU 序列化负担，整秒跳变推送还会导致客户端播放进度呈现阶梯式跳变。

全新架构重构为**“锚点时间 (Anchor Time) + 事件驱动 (Event-driven) + 低频校准 (Low-frequency Calibration)”**模型：

```
                [ 服务端 RoomManager ]
                          |
    +---------------------+---------------------+
    | 锚点状态:                                  | 内部检测 (每秒仅自查不广播)
    | anchorSeconds: 45                         | 当前歌曲是否播完？
    | anchorTimestamp: T0                       | -> 是: 自动触发下一首切歌事件
    | isPlaying: true                           |
    +---------------------+---------------------+
                          |
             发生事件时 / 低频校准(每15s)
                          |
                          v emit('playback_sync', { anchorSeconds, anchorTimestamp, version })
                          |
                          v
                [ 客户端 AudioPlayer ]
                          |
        +-----------------+-----------------+
        |                                   |
 本地平滑推进 (timeupdate/RAF):        平滑误差校准判定:
 T_target = anchorSeconds +          Δ = |audio.currentTime - T_target|
           (now - anchorTimestamp)   若 Δ > 1.8s -> 强制对齐到 T_target
                                     若 Δ ≤ 1.8s -> 容差窗口内，本地自然播放
```

### 1. 服务端锚点时间与动态秒数求值
服务端在内存中仅记录状态突变时的瞬时基准，任何时刻的真实播放秒数由纯函数动态求值：
```javascript
getCurrentPlaybackSeconds(room) {
  if (!room.isPlaying) return room.anchorSeconds;
  const elapsed = (Date.now() - room.anchorTimestamp) / 1000;
  return room.anchorSeconds + Math.max(0, elapsed);
}
```

### 2. 事件驱动广播 (Event-driven Broadcasting)
只有发生影响播放状态的离散业务事件时，服务端才触发广播：
- **`toggle_playback` (播放/暂停)**：更新 `anchorSeconds` 为当前求值秒数，重置 `anchorTimestamp = Date.now()`，广播更新；
- **`seek_playback` (拖动进度条)**：直接将 `anchorSeconds` 设为寻道目标秒数，重置 `anchorTimestamp = Date.now()`，广播更新；
- **`skip_song` / 自动切歌**：`anchorSeconds = 0`，`anchorTimestamp = Date.now()`，广播切歌事件；
- **成员加入 / 重连**：下发包含 `anchorSeconds` 与 `anchorTimestamp` 的完整 `room_state`。

### 3. 低频漂移校准 (Low-frequency Drift Calibration)
- 服务端内部计时器每秒仅检查 `curSeconds >= currentSong.duration` 是否自然播完切歌，**不对外广播**；
- 仅在每隔 15 秒的固定刻度上，向活跃房间下发一次轻量级校准包，将 WebSocket 广播吞吐降低 **93% 以上**。

### 4. 客户端本地平滑推进与 1.8s 容差窗口
- 客户端基于 HTML5 Audio 的原生 `timeupdate` 和微任务调度本地推进进度条，毫秒级平滑过渡；
- 接收到校准信号时计算动态理论秒数：
  $$T_{\text{expected}} = \text{anchorSeconds} + \frac{\text{Date.now()} - \text{anchorTimestamp}}{1000}$$
- **容差平滑窗口 ($\Delta \le 1.8\text{s}$)**：判定为网络传输耗时或本地自然时基微差，**不强行调整 `currentTime`**，确保听感连贯无杂音；
- **超出容差 ($\Delta > 1.8\text{s}$)**：判定为设备切后台休眠或网络重连，平滑将 `audio.currentTime` 一次性对齐至 $T_{\text{expected}}$。

---

## 七、起播缓冲对齐与直链高可用兜底机制

### 1. 不同客户端加载缓冲耗时不同的起播对齐
在实际网络环境中，设备性能与网络带宽差异会导致：
- 房主或网速快的设备 200ms 内完成音频缓冲并起播；
- 弱网设备耗时 1800ms 才完成缓冲。若弱网设备缓冲完直接从 0 秒播放，将产生 1.6 秒的严重不同步。

**解决方案**：
在 [public/js/audioPlayer.js](file:///d:/Downloads/工具/一起听/public/js/audioPlayer.js) 中，监听 `loadedmetadata` 与 `canplay` 事件：
```javascript
const onMetadataLoaded = () => {
  if (state.roomState && state.roomState.isPlaying) {
    const elapsed = Math.max(0, (Date.now() - state.anchorTimestamp) / 1000);
    const targetSeconds = (state.anchorSeconds || 0) + elapsed;
    const boundedTarget = Math.min(targetSeconds, state.roomState.currentSong?.duration || Infinity);

    // 若缓冲耗时使得房间已往前播放超过 0.3 秒，起播时立刻补偿寻道至房间当前进度
    if (boundedTarget > 0.3 && Math.abs(audio.currentTime - boundedTarget) > 0.3) {
      audio.currentTime = boundedTarget;
    }
  }
};
```
当慢速客户端完成缓冲准备发声时，自动跨越加载延迟，与快速客户端在相同毫秒刻度起播。

### 2. 直链防盗链、跨域与时效失效容灾降级
直链外链直连能够极大节约服务器中转带宽，但网易云音乐直链存在时效限制与部分网络环境下的防盗链拦截。系统用「本地代理兜底 + 全局直链自愈」两层机制处理：

1. **优先直连播放**：首次加载直接将 `audio.src` 指向 CDN 直链；
2. **本地代理兜底**：监听 HTML5 Audio `error` 事件（捕获 403 Forbidden、CORS Blocked 或链接过期），立即切到服务端 HTTP Range 206 分段反向代理，保证当前听众不中断：
   ```javascript
   audio.addEventListener('error', () => {
     if (!state.usingStreamProxy) {
       state.usingStreamProxy = true;
       audio.src = `/api/stream?id=${currentSong.id}&bitrate=${state.roomState.bitrate}`;
       audio.load();
       audio.play();
     }
   });
   ```
3. **直链过期上报与全房自愈**：同一个失效直链在本机只上报一次（`failedUrls` 记录 `songUid|url`）。
   ```javascript
   state.socket.emit('refresh_song_url', { roomId: state.currentRoomId, songUid: currentSong.uid });
   ```
   服务端 `RoomManager.refreshSongUrl` 校验调用者是房间成员、歌曲仍在歌单中，按歌曲 ID 用房间码率重新解析，然后向 `room:<id>` 广播 `song_url_refreshed`（`{ songUid, songId, url, streamUrl }`）。房间内每个客户端据此换源，并从房间锚点时间继续播放，不必各自等待代理通道。
   - **合并重复上报**：同一首歌 5 秒内的并发/重复上报只触发一次上游请求，其余直接返回 `refreshed: false`，避免一次断流耗尽解析额度；上报不递增 `version`，播放锚点不变。
   - **不来回重试**：客户端收到的新直链若与本地已失败的地址相同，继续保持代理通道，不会陷入「换源—失败—再换源」的循环；同一首歌最多自动刷新 3 次，上游持续异常时留在代理通道。
   - **单曲上报失败不影响播放**：上报本身是尽力而为，代理兜底仍然生效。

---

## 八、切歌与 Seek 异步竞态版本号控制 (Version Guards)

在实际使用中，用户可能连续快速点击“下一首”或快速拖动进度条。由于网络请求 `neteaseService.getSongUrl` 具有 200ms~800ms 不等的异步耗时，可能发生：
- 第一次切歌（歌曲 A）请求较慢，耗时 600ms；
- 第二次切歌（歌曲 B）请求较快，耗时 200ms 先返回并播放；
- 歌曲 A 随后返回，旧请求错误覆盖了歌曲 B。

### 1. 服务端版本递增与竞态拦截
每个房间对象维护自增序列号 `room.version`：
```javascript
async resolveSongAndAdvance(room, targetIndex) {
  // 记录发起此操作时的版本号
  const opVersion = ++room.version;
  room.currentIndex = targetIndex;
  room.anchorSeconds = 0;
  room.anchorTimestamp = Date.now();

  const freshUrl = await neteaseService.getSongUrl(song.id, room.bitrate);

  // 竞态校验：若在等待异步网络请求期间，房间版本已发生变化，丢弃旧响应
  if (room.version !== opVersion) {
    console.log(`[RoomManager] Stale advance discarded (opVersion: ${opVersion}, currentVersion: ${room.version})`);
    return;
  }
  // 仅在当前操作依然是最新的情况下应用结果
  song.url = freshUrl.url;
}
```

### 2. 客户端版本丢弃机制
服务端下发的 `room_state`、`playback_sync`、`song_changed` 均携带当前 `version`。
前端 [public/js/audioPlayer.js](file:///d:/Downloads/工具/一起听/public/js/audioPlayer.js) 在处理同步时：
```javascript
if (syncData.version !== undefined && syncData.version < state.roomVersion) {
  console.log('[Audio] Discarding stale sync packet');
  return;
}
state.roomVersion = syncData.version;
```
彻底终结网络乱序与异步并发造成的界面倒退与状态错乱。

---

## 九、状态持久化分层与 SQLite 存储设计

### 1. 高频热状态与低频配置冷数据分层
- **高频热状态（播放进行秒数）**：不再每秒写盘，而是完全由 `anchorSeconds + anchorTimestamp` 在内存中闭包计算，**磁盘零 I/O 损耗**；
- **重要冷数据与配置**：房间元数据（ID、名称、属性、音质、密码哈希、房主访客 ID、歌单、当前索引、离线秒数），仅在状态发生实质变更时写入 SQLite 数据库。

### 2. SQLite 数据库持久化存储设计 (`data/listen.db`)
系统已全面淘汰传统 `data/*.json` 文件存储，基于 Node.js 原生内置的高性能同步引擎 `node:sqlite`（`DatabaseSync`）构建底层数据库服务（[services/db.js](file:///d:/Downloads/工具/一起听/services/db.js)），运行于 **WAL (Write-Ahead Logging)** 模式，具备无并发锁死、原子性写入与崩溃恢复安全保障：
- **核心数据表结构**：
  1. **`rooms` 长期房间表**：
     - `id TEXT PRIMARY KEY`：6 位大写房间唯一编号；
     - `name TEXT NOT NULL`：房间名称；
     - `created_at INTEGER` / `last_joined_at INTEGER`：创建时间戳与最后加入时间戳（用于超时清理）；
     - `owner_user_id TEXT`：房主匿名访客 ID；
     - `admin_user_ids TEXT`：管理员用户 ID 列表（JSON 序列化存储）；
     - `playlist TEXT`：房间播放列表，**只序列化歌曲 ID 引用**（`{ uid, id, addedBy, addedAt }`）；名称、封面、时长与音频直链统一从全局歌曲表按 ID 解析，不重复落库；
     - `current_index INTEGER`：当前播放曲目索引；
     - `anchor_seconds REAL`：播放进度基准锚点秒数；
     - `loop_mode TEXT`：循环模式（`list` / `single` / `random`）；
     - `is_visible INTEGER`：是否公开展示在大厅（0/1）；
     - `bitrate INTEGER`：房间音质码率；
     - `password_hash TEXT`：加盐 SHA-256 房间密码哈希（无明文暴露）；
     - `has_password INTEGER`：是否需要密码（0/1）；
     - `version INTEGER`：竞态版本序号；
     - `saved_state TEXT`：全员离线挂起保存状态；
     - `updated_at INTEGER`：记录最后修改时间戳。
  2. **`songs` 全局歌曲表**（所有房间共享一条记录，[services/songStore.js](file:///d:/Downloads/工具/一起听/services/songStore.js)）：
     - `id TEXT PRIMARY KEY`：网易云歌曲 ID（统一以字符串存储）；
     - `name` / `artists` / `album`：歌曲元数据；
     - `cover TEXT`：封面直链；
     - `duration INTEGER`：时长（秒），可由任一客户端上报的音频元数据补齐；
     - `fee INTEGER`：付费标记（可空）；
     - `updated_at INTEGER`：最后写入时间戳。
  3. **`song_urls` 音频直链表**：
     - `id TEXT` + `br INTEGER`：歌曲 ID 与码率组成主键，128k/320k/无损各自独立缓存；
     - `payload TEXT`：解析结果 JSON（`url`、`br`、`size`、`type`、`duration` 等，已做凭据清洗）；
     - `resolved_at INTEGER`：解析时间戳，每小时清理一次 7 天未更新的记录。
  4. **`admin_tokens` 管理员认证会话表**：
     - `token TEXT PRIMARY KEY`：32 字节高强度随机十六进制令牌；
     - `created_at INTEGER`：生成时间戳；
     - `expires_at INTEGER`：过期时间戳（默认 24 小时）。
- **临时房间排他原则**：临时房间（`isTemporary: true`）严格恪守阅后即焚原则，仅保留在 Node.js 内存 Map 中，绝不写入 SQLite 数据库。

### 3. 全局歌曲缓存与乐观缓存策略
网易云直链有时效，且同一首歌会被多个房间反复点播。为避免每间房各自解析、各自失效，系统把歌曲数据收拢成**一份全局缓存**：

- **房间歌单只存 ID**：`room.playlist[i]` 只有 `{ uid, id, addedBy, addedAt }`。对外下发 `room_state` 时由 `RoomManager.hydrateSong` 用 `id` 去 `songStore` 取元数据与当前房间码率的直链，合成为完整条目。`uid` 是房间内的操作句柄（点播、删除、排序都按它定位），与歌曲 ID 分离，所以同一首歌可以在一个房间里出现多次。
- **乐观缓存（optimistic cache）**：`songStore.getAudio(id, br)` 命中即直接下发，**不校验时效**。这避免了“每次都验证一次 → 等于没缓存”的问题；过期由客户端发现（`error` 上报）后触发强制重新解析。
- **强制重新解析**：`neteaseService.getSongUrl(id, br, { force: true })` 跳过快取，解析成功后写回 `song_urls`，其他房间下一次水合就拿最新地址。这就是「一个客户端发现直链失效 → 服务端重解析 → 全房（乃至全站同曲）更新」的闭环。
- **两级存储**：进程内 LRU（`songs` / `urls` 各上限 5000 条）挡在前面，SQLite 负责持久化，重启后歌单引用仍能恢复到完整状态（`loadPersistentRooms` 会用 `normalizePlaylist` 按 ID 重新水合）。旧版本把整个歌曲对象写进 `playlist` 的历史数据会在首次加载时自动补录进 `songs`，之后落库只剩引用。
- **写入时机**：搜索、歌单/专辑/单曲导入、点歌、`report_duration` 都会 `songStore.upsert(...)`，所以搜过一次的歌，之后在别的房间按 ID 添加入库就能直接拿到名称与封面。

### 4. 下一首预取与客户端预缓冲
切歌空档主要来自「检测到播完 → 解析直链 → 下发 → 客户端建连缓冲」。现在把前两步提前：

1. **服务端预取**：全局时钟每秒检查活跃房间，当 `duration - curSeconds <= 15` 且歌单多于一首时，调用 `prefetchNextSong` 解析下一首（优先命中全局缓存，命中则零上游请求；并发预取按 `prefetchInflight` 合并），成功后广播 `song_url_prefetched`（`{ songUid, songId, url, streamUrl }`），并记在 `room.prefetch`。
2. **切歌直接复用**：`resolveSongAndAdvance` 通过 `resolveSongAudio` 优先取 `room.prefetch`，其次取全局缓存，都没有才请求上游；用完清空，形成滚动预取。
3. **客户端预缓冲**：`public/js/audioPlayer.js` 的 `preloadNextSong()` 在每次 `room_state` 渲染后、拿到 `song_url_prefetched` 后，用隐藏的 `new Audio()` 以 `preload='auto'` 预加载下一首；切歌时 `stopPrefetch()` 释放旧对象。真正播放仍由主 `<audio>` 加载，但连接与缓冲区已就绪，起播更快。
4. **不改变播放语义**：预取只解析地址、不改锚点、不递增 `version`，预取失败也不阻塞播放（切歌时会再解析一次）。

### 5. 服务端重启无感恢复
当 Node.js 进程重启（更新升级或崩溃自愈）：
1. 服务启动时调用 `roomManager.loadPersistentRooms()` 从 SQLite `rooms` 表查询全部长期房间；
2. 恢复房间歌单与配置，初始化 `isPlaying = false`，等待成员进入；
3. 客户端由于断线自动重连，使用匿名会话重新加入之前的房间（受保护的房间可能需要重新输入密码）；
4. 房间激活并自动从上次留存的位置无缝续播。

---

## 十、身份与凭据安全加固 (SHA-256 与公网安全部署)

### 首次部署建议

首版推荐**单域名、单 VPS、一个 Node 进程**，前面使用 Caddy 或 Nginx 提供 HTTPS。Express 提供 `public/`，同源的 `/api/*`、`/socket.io/*` 和 `/admin/*` 也交给 Node。房间在线状态在进程内，SQLite 放在 VPS 的持久磁盘上；不启用多进程负载均衡。首次部署使用新的数据库（默认 `data/listen.db`，可用 `DB_PATH` 指定新文件），不要上传本地试验库或复用默认管理员密码。

Cloudflare 可选作 DNS/CDN，不必先使用 Pages。只缓存明确的静态资源；`/api/*`、`/socket.io/*` 和 `/admin/*` 绕过边缘缓存，保留 `Set-Cookie` 并支持 WebSocket 和 Socket.IO 轮询。若日后拆出独立静态站，仍建议在一个公开域名按路径路由：静态文件走静态托管，上述动态路径回源 VPS，保留与浏览器 Origin 匹配的 Host。

### 1. 房间访问密码加盐 SHA-256 哈希
- 绝不在内存对象或持久化磁盘中留存明文房间密码；
- 创建房间或校验密码时，使用房间号作为盐值计算单向散列：
  $$\text{passwordHash} = \text{SHA256}(\text{RoomID} + \text{":"} + \text{Password})$$
- 校验通过对比哈希值完成，外部 API 与前端状态只公开 `hasPassword: true/false`，无任何密码反解风险。

### 2. 管理员凭据哈希化
- `config.json` 自动将明文 `adminPassword` 升级为 `adminPasswordHash` 并彻底抹除明文记录；
- 管理员 Token 会话存储至 SQLite `admin_tokens` 表，支持 24 小时内跨重启保持登录态。

### 3. 公网安全部署建议 (Production Deployment)
1. **反向代理与 HTTPS**：公网环境下必须通过 Caddy 或 Nginx 配置 SSL/TLS 证书，防止 WebSocket 明文抓包；
2. **Nginx 配置示例**：
   ```nginx
   server {
       listen 443 ssl http2;
       server_name listen.yourdomain.com;
       ssl_certificate /path/to/cert.pem;
       ssl_certificate_key /path/to/key.pem;

       location / {
           proxy_pass http://127.0.0.1:3000;
           proxy_http_version 1.1;
           proxy_set_header Upgrade $http_upgrade;
           proxy_set_header Connection "upgrade";
           proxy_set_header Host $host;
           proxy_set_header X-Real-IP $remote_addr;
       }
   }
   ```
3. **安全标头**：配置反向代理添加 `X-Frame-Options: SAMEORIGIN`、`X-Content-Type-Options: nosniff` 增强防护。

---

## 十一、网易云音乐接口对接与分段流媒体代理

在 **管理后台 → API 与服务配置** 分别选择两个来源，保存后对后续请求生效，默认均为 EnhancedAPI。不必更改前台 API 地址。

| 选择项 | 负责的操作 | 可选来源 |
| --- | --- | --- |
| 搜索服务 `searchProvider` | 关键词搜索、歌词、歌单解析（导入歌单）；专辑与单曲详情固定走 EnhancedAPI | `enhanced` 或 `chksz` |
| 直链服务 `downloadProvider` | 根据网易云歌曲 ID 解析下载/播放地址、房间点歌、流代理回源 | `enhanced` 或 `chksz` |

例如搜索选 EnhancedAPI，直链选 ChKSz：`GET /api/search?keywords=海底` 得到 `songs[i].id`，再请求 `GET /api/download?id=<歌曲ID>&br=320000`，后者只使用 ChKSz。也可反向搭配或全部选同一来源。`/api/download` **返回含 `url` 的 JSON，不是音频字节**；需要分段音频数据时用 `/api/stream`。

直链解析结果会写入全局 `song_urls` 缓存（按歌曲 ID + 码率），命中时不再请求上游；切换来源后如需立即生效，可清空缓存或等待客户端触发重新解析。详见第 [9.3 节](#3-全局歌曲缓存与乐观缓存策略)。

**ChKSz：** 服务器自动使用固定地址 `https://api.chksz.com`。只要任一项选 ChKSz，就需要管理员从[账户页](https://api.chksz.com/login)取得自己的 API Key，在后台填写一次。后台只显示配置状态，不回显密钥。切回 EnhancedAPI 后可以保留或主动清除 Key。Key 存在配置文件旁的 `.chksz-key` 文件，限制文件/备份读取权限，不提交 Git。按[官方接入说明](https://api.chksz.com/CHKSZ_API.MD)，Key 必须加在**服务器发往 ChKSz 的查询参数**中；不要记录带查询串的出站 URL。匿名听众和 EnhancedAPI 都不会收到 Key，ChKSz 也不会收到网易云 Cookie。站内听众共享管理员的 ChKSz 额度；公网部署时应对音乐接口设置限流，以免额度被耗尽。

ChKSz 搜索使用 `/api/163_search`，歌词和歌单使用 `/api/163_lyric`、`/api/163_playlist`，直链使用 `/api/163_music` 的 JSON 模式。房间的 128k、320k、无损分别映射 `standard`、`exhigh`、`lossless`。拒绝访问、额度不足或限流时返回错误，不会擅自改用另一家服务。

**EnhancedAPI：** 默认使用本地 `@neteasecloudmusicapienhanced/api` 模块，也可接入自己部署的 HTTP API。

**已有网易云登录态，不必在上游再登录。** [上游文档「登录」](https://neteasecloudmusicapienhanced.js.org/#/?id=登录) 支持每次在 POST 正文里传 `cookie`，例如 `MUSIC_U=…`。这是部署者授权使用的网易云凭据，不是听众的本站匿名 Cookie，也不会赋予账号原本没有的权益。

1. 进入管理后台 → **API 与服务配置**。自建上游时填 API 根地址（可含部署路径前缀）；留空继续用内置模块。
2. 如需登录态，填入自己账号的 `MUSIC_U=…` 或完整的 `名称=值; 名称=值` 字符串并保存。后续分配给 EnhancedAPI 的请求会使用最新值，无需重启。后台只显示是否已设置，不检测登录状态；过期后须手动替换。留空保存保留现有值，清除请使用专门的清除选项。
3. 仅填写自己控制的 HTTPS 上游（同机可用 `http://127.0.0.1:端口`）。**上游能读取该 Cookie**，请勿使用公共镜像或记录请求正文。远程请求使用 POST JSON，按文档在 URL 添加时间戳以避免上游按相同 URL 复用缓存；不在 URL 中传凭据，不跟随重定向。备用匹配和音频 CDN 请求不附带账号 Cookie。


### 1. 歌曲搜索与清洗 (`cloudsearch`)
调用所选来源的搜索接口获取网易云音乐曲库资源，支持分页与关键词匹配，清洗出标准格式：
- `id`：歌曲唯一数字 ID
- `name`：歌曲名称
- `artists`：歌手信息组合字符串
- `album`：专辑名称
- `cover`：高清封面图像直链
- `duration`：时长（秒）；上游未提供时为 0，播放时可从音频元数据补齐。

### 2. 动态码率解析与解灰降级匹配
1. **主直链解析**：调用 `song_url` 传入房间配置的码率（320000 / 128000 / 999000 / 1999000），提取高品质音频地址。
2. **智能解灰降级**：
   当歌曲由于版权保护、VIP 专属导致直链为空或失效时，若配置项 `enableUnblockMatch` 开启，系统自动调用 `song_url_match` 在全网备用音源中检索等价音频，保证所有加入歌单的歌曲皆能正常出声。

### 3. HTTP 206 Partial Content 分段流代理 (`/api/stream`)
网易云音乐外链在部分浏览器中存在 `Referer` 防盗链拦截或 `CORS` 跨域限制，且 HTML5 Audio 拖拽进度条依赖 HTTP `Range` 分段请求。
服务端在 [routes/apiRoutes.js](file:///d:/Downloads/工具/一起听/routes/apiRoutes.js) 实现了反向流代理：
- 客户端请求 `/api/stream?id=1330348068`；
- 服务端解析直链后作为中继代理，透传客户端传入的 `Range: bytes=start-end` 头；
- 返回 `HTTP 206 Partial Content` 及 `Content-Range`、`Accept-Ranges: bytes`；
- 彻底解决跨域报错，并支持音频拖拽寻道快速加载。

### 4. 歌单 / 专辑 / 单曲导入 (`/api/import/preview`)
房间歌单标签页提供三个入口：

| 入口 | 输入 | 交互 |
| --- | --- | --- |
| 📥 导入歌单 | 歌单 ID 或链接 | 展示封面、标题与全部曲目，勾选部分或全选后批量加入 |
| 💿 导入专辑 | 专辑 ID 或链接 | 同上，专辑曲目一次列出 |
| 🎵 按 ID 加歌 | 歌曲 ID 或链接 | 先展示该 ID 对应的歌曲信息（封面、歌名、歌手、专辑、时长），用户确认后再加入 |

- **链接解析只在服务端完成**（[services/musicLink.js](file:///d:/Downloads/工具/一起听/services/musicLink.js)）：只接受 `music.163.com` / `y.music.163.com` 的 `http(s)` 链接与纯数字 ID，不跟随短链或任何跳转；不合法输入返回 400，且不会向上游发起请求。
- **链接类型优先于按钮选项**：`/album?id=…`、`/song?id=…`、`/playlist?id=…`（含 `#/…` 与 `/discover/toplist`）各自判定为专辑、单曲、歌单；纯数字 ID 才需要按按钮先选类型。分享文案中夹带的链接也可直接粘贴。
- **上游选择**：歌单走「搜索服务」所选来源；**ChKSz 没有专辑和单曲详情接口，导入专辑与按 ID 加歌固定由 EnhancedAPI 解析**（无需在后台单独配置）。EnhancedAPI 的歌单详情若只返回部分曲目，会用 `/playlist/track/all` 分页补全。
- **批量入队不逐首解析直链**（`add_songs_to_playlist` 事件，全体成员可用）：导入时只写入歌曲元数据，队列中的 `url` 为 `null`，切到该曲时再由 `resolveSongAndAdvance` 解析，避免一次导入几十首触发串行上游请求与限流。空歌单导入后会自动以第一首开播并解析直链。
- **单曲添加**走既有的 `add_to_playlist`：确认后立即解析直链，解析失败会当场提示，不会把无法播放的歌曲写进歌单。
- **容量上限**：仍受 `room.maxPlaylistLength` 约束。超出部分会被跳过并通过回调返回 `{ success, added, skipped }`，前端提示实际添加数量；单次批量请求最多 500 首。

```text
GET /api/import/preview?kind=playlist&input=24381616
GET /api/import/preview?kind=album&input=https%3A%2F%2Fmusic.163.com%2Falbum%3Fid%3D32311
GET /api/import/preview?kind=song&input=186016
→ { success, kind, id, name, cover, creator|artist, trackCount, tracks: [{ id, name, artists, album, cover, duration, fee }] }
```

前端调用（[public/js/importPlaylist.js](file:///d:/Downloads/工具/一起听/public/js/importPlaylist.js)）：`state.socket.emit('add_songs_to_playlist', { roomId, songs }, callback)`，`songs` 只需要 `{ id, name, artists, album, cover, duration }`；服务端按连接身份校验房间成员资格，不接受载荷中的角色或昵称。

---

## 十二、部署者管理后台与隐蔽入口安全机制

### 1. 隐蔽入口机制 (`/admin/:secretPath`)
为了防止管理后台暴露给普通访客，系统采用二级隐蔽动态路由设计，前台界面**不设置任何指向管理页面的可见链接**：
- **默认访问入口**：`/admin/admin`（前缀固定为 `/admin/`，第二段取自配置项 `adminPath`，默认值为 `admin`）；
- **动态自定义修改**：部署者可在管理后台将 `adminPath` 修改为任意私密字符串（例如修改为 `my_secret_2026`，则访问地址变为 `/admin/my_secret_2026`）；
- **严格 404 隐藏防护**：
  - 访问 `/admin`（缺少密钥段）直接返回 404 Not Found；
  - 访问 `/admin/wrong_secret`（密钥段不匹配）直接返回 404 Not Found；
  - 只有密钥段与配置匹配时，服务端才返回页面资源并进入管理员鉴权登录界面，杜绝网络扫描与探测；
- **纯正路径支持**：完全摒弃旧版 `/#` 锚点路由，采用标准 HTTP 路径解析与前端路由协同。

### 2. 配置文件说明 (`config.json` 与 `config.example.json`)
`config.json` 是本机运行配置，**已加入 `.gitignore`，不纳入版本控制**：仓库里只保留 [config.example.json](file:///d:/Downloads/工具/一起听/config.example.json)。首次启动时若 `config.json` 不存在，服务会按内置默认值自动生成并落盘，因此新克隆的仓库无需手工创建也能直接运行；需要定制时复制模版再改：

```bash
cp config.example.json config.json
```

模版内容：
```json
{
  "_comment": "一起听 (Listen Together) 示例配置文件。部署时可复制为 config.json 并根据需要修改。",
  "adminPassword": "admin",
  "adminPasswordHash": null,
  "adminPath": "admin",
  "api": {
    "searchProvider": "enhanced",
    "downloadProvider": "enhanced",
    "preferBitrate": 320000,
    "enableUnblockMatch": true,
    "customApiUrl": ""
  },
  "room": {
    "defaultRoomName": "🎵 默认音乐大厅",
    "maxPlaylistLength": 100,
    "syncIntervalMs": 15000,
    "driftToleranceSec": 1.8,
    "maxInactiveDays": 7
  }
}
```
**配置参数详解**：
- `adminPassword`：初始管理员密码（首次启动后系统会自动计算 SHA-256 哈希存入 `adminPasswordHash`，并自动抹除明文项以保障安全）。
- `adminPath`：自定义隐蔽管理后台入口后缀（默认 `admin`，即完整访问路径为 `/admin/admin`；修改为 `xxx` 后即变为 `/admin/xxx`）。
- `api.preferBitrate`：解析歌曲直链时的首选音质（`128000` 标准 / `320000` 极高 / `999000` 无损 / `1999000` Hi-Res）。
- `api.enableUnblockMatch`：是否开启 VIP / 灰色无版权歌曲的全网智能解灰匹配。
- 网易云 Cookie：在后台单独设置；管理接口只返回 `api.hasCookie`。凭据单独保存在配置文件旁的 `.cookie` 文件（默认 `config.json.cookie`）中，不是加密存储。限制服务器文件与备份的读取权限，不要提交或公开该文件。
- `api.customApiUrl`：受信任的自建网易云 API 根地址（可选，留空使用内置模块）；如已有 Cookie，切换到不同来源的上游时须重新提供或明确清除凭据。
- `room.defaultRoomName`：新建房间默认占位名。
- `room.maxPlaylistLength`：每个房间待播歌单容量上限。
- `room.syncIntervalMs`：服务端低频时基校准广播间隔（默认 15000ms）。
- `room.driftToleranceSec`：客户端播放时差自动校准容差窗口（默认 1.8s）。
- `room.maxInactiveDays`：长期房间无人加入自动清理超时天数（默认 7 天）。

### 3. 管理员鉴权与 Token 机制 (`services/configService.js`)
- 登录必须提交管理员密码（支持 SHA-256 哈希匹配）；
- 密码验证成功后生成随机 64 位十六进制 Bearer Token，持久化记录 24 小时有效；
- 所有管理接口（`/api/admin/*`）强制经过 `authMiddleware` 校验；
- 支持在线动态修改管理员密码，修改后旧 Token 立即失效。

### 4. 动态配置持久化与热加载
管理后台通过 `POST /api/admin/config` 保存后实时生效，无需重启。普通设置写入 `config.json`，账号 Cookie 单独保存，不在读取或保存配置的响应中回显。

---

## 十三、WebSocket 实时事件交互协议全集

### 1. 客户端发送事件 (Client -> Server)
| 事件名 | 传参对象 | 鉴权要求 | 说明 |
| :--- | :--- | :--- | :--- |
| `recover_room` | `{ roomId, recoveryCode }` | 已设置昵称、有效恢复码 | 转移长期房间所有权并轮换恢复码 |
| `create_room` | `{ roomName, isTemporary, isVisible, bitrate, password }` | 已设置昵称 | 创建新音乐房间 |
| `join_room` | `{ roomId, password }` | 密码哈希核验 | 加入指定房间 |
| `leave_room` | `{}` | 房间成员 | 主动退出房间 |
| `delete_room` | `{ roomId }` | **仅房主** | 彻底销毁房间并从数据库清除 |
| `set_admin` | `{ roomId, targetSocketId }` | **仅房主** | 任命指定成员为管理员 |
| `revoke_admin` | `{ roomId, targetSocketId }` | **仅房主** | 撤销指定成员管理员权限 |
| `update_room_settings` | `{ roomId, settings: { name, bitrate, isVisible } }` | **仅房主** | 更新房间名称、音质与可见性 |
| `toggle_playback` | `{ roomId, isPlaying }` | 房主/管理员 | 切换播放与暂停（触发事件驱动同步） |
| `seek_playback` | `{ roomId, seconds }` | 房主/管理员 | 调整播放进度条位置（触发事件驱动同步） |
| `skip_song` | `{ roomId, direction: 1/-1 }` | 房主/管理员 | 上一首 / 下一首切歌（竞态版本守护） |
| `play_song_at` | `{ roomId, index }` | 房主/管理员 | 点播歌单内指定索引的歌曲 |
| `reorder_playlist` | `{ roomId, fromIndex, toIndex }` | 房主/管理员 | 拖拽或调整歌单排序 |
| `remove_song` | `{ roomId, songUid }` | 房主/管理员 | 从歌单中移除指定歌曲 |
| `add_to_playlist` | `{ roomId, song }` | 全体成员 | 搜索后添加歌曲到歌单末尾 |
| `add_songs_to_playlist` | `{ roomId, songs }` | 房间成员 | 批量导入歌单/专辑（回调 `{ success, added, skipped }`）；单曲仍用 `add_to_playlist` |
| `refresh_song_url` | `{ roomId, songUid }` | 房间成员 | 直链失效上报，服务端重新解析后向全房广播新直链（回调 `{ success, refreshed }`） |
| `search_music` | `{ keywords, limit, page }` | 全体成员 | 请求服务端搜索网易云曲库 |

### 2. 服务端推送事件 (Server -> Client)
| 事件名 | 下发数据 | 说明 |
| :--- | :--- | :--- |
| `guest_updated` | `{ username }` | 向同会话标签页同步当前昵称 |
| `recovery_success` | `{ roomId, recoveryCode }` | 私下交付新恢复码 |
| `created_room_success` | `{ roomId, recoveryCode? }` | 房主创建房间成功通知 |
| `joined_room_success` | `{ roomId }` | 成员加入房间成功通知 |
| `room_state` | `RoomState` 完整对象 (含 `anchorSeconds`, `version`) | 下发全量房间状态与歌单数据 |
| `playback_sync` | `{ anchorSeconds, anchorTimestamp, isPlaying, version }` | 事件驱动或15s低频校准时基信号 |
| `song_url_refreshed` | `{ songUid, songId, url, streamUrl }` | 直链刷新结果，房间内所有客户端换源并从锚点续播 |
| `song_url_prefetched` | `{ songUid, songId, url, streamUrl }` | 下一首直链预取结果，客户端据此预缓冲 |
| `song_changed` | `{ currentIndex, currentSong, version }` | 切歌广播通知 (携带递增版本号) |
| `password_required` | `{ roomId, code, message }` | 房间需密码（`NEED_PASSWORD` / `WRONG_PASSWORD`） |
| `room_deleted` | `{ roomId, message }` | 房主删除房间通知（移出房间） |
| `room_dissolved` | `{ message }` | 临时房间由于全员离线自动解散通知 |
| `rooms_updated` | `Array<RoomSummary>` | 广播给大厅的活跃房间列表更新 |
| `system_notice` | `{ message }` | 房间内的操作通知（如谁加入了房间、谁被设为管理员） |
| `error_message` | `{ message, code, roomId }` | 操作失败通知（如 `ROOM_DELETED`、`ROOM_NOT_FOUND`） |

---

## 十四、REST API 接口规范与参数说明

### 1. 前台公开接口
- **`GET /api/rooms`**
  - 获取当前大厅可见的活跃房间列表。
  - 响应：`{ success: true, rooms: [...] }`
- **`GET /api/rooms/random`**
  - 随机获取一个公开且免密的房间，优先返回当前有在线用户的房间。
  - 响应：`{ success: true, room: { id, name, memberCount, ... } }` 或 `{ success: false, message: '暂无免密的公开房间' }`
- **`GET /api/room/:id`**
  - 只返回 `state: { id, name, hasPassword, isTemporary }`，不返回成员、歌单或身份信息。
  - 若房间已删除返回 404：`{ success: false, code: 'ROOM_DELETED', message: '该房间已删除' }`
  - 若房间不存在返回 404：`{ success: false, code: 'ROOM_NOT_FOUND', message: '找不到该房间' }`
- **`GET /api/search?keywords=...&limit=20`**
  - 搜索网易云音乐单曲。
- **`GET /api/lyric?id=...`**：使用搜索服务获取 `lyrics`（原文、翻译、罗马音及逐字字段）。
- **`GET /api/playlist/detail?id=...`**：使用搜索服务获取 `playlist` 和标准化 `tracks`。
- **`GET /api/import/preview?kind=playlist|album|song&input=<ID或链接>`**：解析歌单/专辑/单曲并返回封面与曲目，供前端勾选或核对后入队。输入非法返回 400，上游失败返回 502。
- **`GET /api/download?id=...&br=320000`**：使用直链服务取得 `{ success, url, ... }`。`GET /api/song/url` 是同一接口的兼容路径。
- **`GET /api/stream?id=...&bitrate=320000`**
  - HTTP Range 206 分段音频反向流代理（支持断点续传与直链降级容灾）。

### 2. 管理后台接口 (需 Authorization: Bearer <token>)
- **`POST /api/admin/login`**：提交 `{ password }`，成功返回 `{ success: true, token }`。
- **`GET /api/admin/check-auth`**：检查当前 Token 是否合法未过期。
- **`POST /api/admin/verify-path`**：验证当前 Hash 是否为有效管理入口。
- **`GET /api/admin/config`**：获取系统可配置参数（排除敏感凭据）。
- **`POST /api/admin/config`**：热保存系统参数配置。
- **`POST /api/admin/change-password`**：修改管理员登录密码（以 SHA-256 存盘）。
- **`GET /api/admin/rooms`**：获取全量房间运行状态与在线人数。
- **`DELETE /api/admin/rooms/:id`**：管理端强制删除房间。
- **`POST /api/admin/rooms/:id/clear`**：管理端清空房间歌单。
- **`GET /api/admin/status`**：获取 Node.js 内存占用、在线成员总数、运行时间等系统监控。

---

## 十五、自动化测试套件说明

运行 `npm test` 或 `npm run test:all` 执行隔离的离线回归测试。`tests/test_guest_rooms.js` 使用独立服务进程和临时 SQLite 库，验证会话、跨房改名、角色和恢复码轮换。`tests/test_playlist_import.js` 在音乐服务边界打桩，覆盖链接解析、导入预览、单曲确认、批量入队、非成员拒绝、歌单上限截断与直链失效上报/全房刷新（含 5 秒合并）；`tests/test_song_cache.js` 验证跨房间共享同一首歌、歌单只落库 ID、重启后按 ID 水合、刷新覆盖全局缓存、预取与切歌复用预取结果；`tests/test_music_providers.js` 用固定上游响应验证 EnhancedAPI / ChKSz 两种来源的搜索、直链、歌词、歌单与专辑映射，包括 `track/all` 补全。`npm run test:live` 是独立的外部音乐 API 冒烟测试，需要网络。

---

## 十六、Docker 部署与多架构镜像构建 (GHCR)

项目已提供轻量化且自带完整 `node:sqlite` 原生支持的 Dockerfile，并通过 GitHub Actions 实现了全架构（`linux/amd64`, `linux/arm64`, `linux/arm/v7`）多架构镜像自动构建与发布至 GitHub Packages (GHCR)。

### 1. 快速启动容器

运行以下命令即可启动服务，数据（SQLite 数据库与动态配置文件）统一持久化于宿主机的 `./data` 目录下：

```bash
docker run -d \
  --name listen-together \
  -p 3000:3000 \
  -v $(pwd)/data:/app/data \
  -e TZ=Asia/Shanghai \
  --restart unless-stopped \
  ghcr.io/kyuphoenix/listen-together:latest
```

### 2. 使用 Docker Compose

在项目根目录下或服务器任意工作目录创建 `docker-compose.yml`：

```yaml
services:
  listen-together:
    image: ghcr.io/kyuphoenix/listen-together:latest
    container_name: listen-together
    restart: unless-stopped
    ports:
      - "3000:3000"
    volumes:
      - ./data:/app/data
    environment:
      - TZ=Asia/Shanghai
      - PORT=3000
      # 可选：首次启动时自动指定管理员密码与后台路径（也可进入管理后台直接配置）
      # - ADMIN_PASSWORD=your_admin_password
      # - ADMIN_PATH=admin
```

启动命令：
```bash
docker compose up -d
```

### 3. GitHub Actions 手动打包与发布全架构镜像

仓库内置了手动调度的 CI/CD 工作流：`.github/workflows/docker-publish.yml`。

- **触发方式**：在 GitHub 仓库主页，点击 **Actions** 选项卡 -> 选中 **Build and Push Multi-Arch Docker Image** -> 点击右侧 **Run workflow** 按钮。
- **构建参数**：
  - `tag`：镜像 Tag（默认 `latest`，也可输入具体版本号如 `v1.0.0`）。
  - `platforms`：目标构建架构（默认 `linux/amd64,linux/arm64,linux/arm/v7`）。
- **产物分发**：构建成功后镜像将自动推送到 `ghcr.io/kyuphoenix/listen-together`。
