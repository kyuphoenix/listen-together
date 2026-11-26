# 一起听 (Listen Together) 🎵 架构与全代码逻辑开发文档

> 本文档深入全面地剖析「一起听 (Listen Together)」项目的全套内部代码逻辑、系统架构、通信协议、时钟同步算法、权限安全模型、异步竞态控制与状态持久化设计。

---

## 目录
1. [系统整体架构与模块职责划分](#一系统整体架构与模块职责划分)
2. [浏览器设备指纹与用户标识逻辑](#二浏览器设备指纹与用户标识逻辑)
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

---

## 一、系统整体架构与模块职责划分

系统基于 **Node.js (Express)**、**Socket.IO** 与客户端纯原生 ES6 模块构建，前后端代码严格按照单一职责原则进行分层拆分。

```
├── server.js                          # 应用启动入口、Socket.IO 初始化与路由装配
├── config.json                        # 系统持久化配置文件（API、房间、管理员哈希等参数）
│
├── data/                              # 运行时持久化关键状态数据目录
│   └── listen.db                      # SQLite 数据库文件 (长期房间元数据、歌单、锚点播放状态、管理员活跃 Token)
│
├── services/                          # 核心业务服务层
│   ├── db.js                          # SQLite 数据库服务层 (基于 Node 原生 node:sqlite，WAL 高性能模式)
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
        ├── fingerprint.js             # 客户端浏览器硬件/环境稳定指纹生成器（UX 重连标识）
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

## 二、浏览器设备指纹与用户标识逻辑

### 1. 指纹生成原理 (`public/js/fingerprint.js`)
为了保证不同用户具有独立标识，且同一用户使用同一浏览器访问时保持同一套身份信息，系统不依赖第三方 Cookie，而是利用浏览器固有的**硬件环境与渲染特征**计算稳定哈希：
1. **Canvas 绘制指纹**：利用 HTML5 Canvas 绘制隐藏的几何图形与特定字体文本，提取 `toDataURL` 校验码（不同 GPU、操作系统字渲染抗锯齿会产生不同的像素指纹）。
2. **WebGL 硬件特征**：读取显卡底层供应商（`UNMASKED_VENDOR_WEBGL`）和渲染器型号（`UNMASKED_RENDERER_WEBGL`）。
3. **音频上下文渲染特征**：创建无声 `OfflineAudioContext`，分析音频信号处理后的频域切片特征。
4. **硬件与环境常数**：`screen.width/height`、`devicePixelRatio`、`navigator.hardwareConcurrency`（CPU核心数）、`navigator.language`、`Intl.DateTimeFormat` 时区。

通过 32 位 MurmurHash / FNV-1a 算法将上述组合特征生成固定长度哈希（例如 `fp_a1b2c3d4e5f6...`），并计算出 6 位的短识别码（如 `FP-A1B2C3`）用于默认昵称（`听友_1234`）和前端展示。

### 2. 服务端零用户隐私存储原则
- 服务端**默认不持久化存储任何普通用户信息**。
- 服务端仅在内存映射中绑定 `socket.id -> userId (指纹)`。
- 用户断开重新连接或刷新页面时，服务端根据相同的浏览器指纹重新匹配并认领之前在房间中的身份（例如房主或管理员身份不会因页面刷新而丢失）。
- **安全边界声明**：设备指纹明确**仅用于提升用户体验层面的无感重连认领**，绝不可作为对抗攻击者的密码学安全凭据。敏感系统管理操作必须依赖强密码与加密 Bearer Token。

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
  ownerUserId: "fp_...",              // 房主浏览器指纹 ID（跨连接不变）
  adminUserIds: Set<string>,          // 管理员指纹 ID 集合
  members: Map<socketId, Member>,     // 在线成员字典
  playlist: Array<Song>,              // 房间待播歌单
  currentIndex: 0,                    // 当前播放歌曲索引
  anchorSeconds: 45,                  // 锚点基准播放秒数
  anchorTimestamp: 1774000045000,     // 记录锚点秒数时的服务端时间戳
  isPlaying: true,                    // 当前是否处于播放状态
  version: 12,                        // 状态递增版本号 (用于并发切歌与 Seek 竞态控制)
  isTemporary: false,                 // 是否为临时房间 (true/false)
  isVisible: true,                    // 大厅是否可见 (true/false)
  bitrate: 320000,                    // 房间播放音质 (128000 / 320000 / 999000)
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
   - 首先检查 `listen_my_created_rooms`，若发现该房间由当前用户创建，则中止写入（防止多标签页冲突）；
   - 否则写入 `listen_my_joined_rooms`。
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
直链外链直连能够极大节约服务器中转带宽，但网易云音乐直链存在时效限制与部分网络环境下的防盗链拦截：
1. **优先直连播放**：首次加载直接将 `audio.src` 指向 CDN 直链；
2. **错误捕获降级**：监听 HTML5 Audio `error` 事件（捕获 403 Forbidden、CORS Blocked 或链接过期）：
   ```javascript
   audio.addEventListener('error', () => {
     if (!state.usingStreamProxy) {
       state.usingStreamProxy = true;
       // 无缝切换为服务端 HTTP Range 206 分段反向代理
       audio.src = `/api/stream?id=${currentSong.id}&bitrate=${state.roomState.bitrate}`;
       audio.load();
       audio.play();
       showToast('直链访问受阻，已无缝切换至高可用代理通道', 'info');
     }
   });
   ```
保证直链失效或被拦截时用户无感续播。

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
- **重要冷数据与配置**：房间元数据（ID、名称、属性、音质、密码哈希、房主指纹、歌单、当前索引、离线秒数），仅在状态发生实质变更时通过事务安全写入 SQLite 数据库。

### 2. SQLite 数据库持久化存储设计 (`data/listen.db`)
系统已全面淘汰传统 `data/*.json` 文件存储，基于 Node.js 原生内置的高性能同步引擎 `node:sqlite`（`DatabaseSync`）构建底层数据库服务（[services/db.js](file:///d:/Downloads/工具/一起听/services/db.js)），运行于 **WAL (Write-Ahead Logging)** 模式，具备无并发锁死、原子性写入与崩溃恢复安全保障：
- **核心数据表结构**：
  1. **`rooms` 长期房间表**：
     - `id TEXT PRIMARY KEY`：6 位大写房间唯一编号；
     - `name TEXT NOT NULL`：房间名称；
     - `created_at INTEGER` / `last_joined_at INTEGER`：创建时间戳与最后加入时间戳（用于超时清理）；
     - `owner_user_id TEXT`：房主浏览器指纹 ID；
     - `admin_user_ids TEXT`：管理员用户 ID 列表（JSON 序列化存储）；
     - `playlist TEXT`：房间播放列表（歌曲对象数组序列化存储）；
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
  2. **`admin_tokens` 管理员认证会话表**：
     - `token TEXT PRIMARY KEY`：32 字节高强度随机十六进制令牌；
     - `created_at INTEGER`：生成时间戳；
     - `expires_at INTEGER`：过期时间戳（默认 24 小时）。
- **临时房间排他原则**：临时房间（`isTemporary: true`）严格恪守阅后即焚原则，仅保留在 Node.js 内存 Map 中，绝不写入 SQLite 数据库；
- **平滑自动迁移机制**：服务初次启动或升级时，[services/db.js](file:///d:/Downloads/工具/一起听/services/db.js) 会自动检测 `data/` 目录下遗留的旧版 `rooms_storage.json` 与 `admin_tokens.json`，若存在则一次性导入 SQLite 数据库，并自动清除废弃的 JSON 文件。

### 3. 服务端重启无感恢复
当 Node.js 进程重启（更新升级或崩溃自愈）：
1. 服务启动时调用 `roomManager.loadPersistentRooms()` 从 SQLite `rooms` 表查询全部长期房间；
2. 恢复房间歌单与配置，初始化 `isPlaying = false`，等待成员进入；
3. 客户端由于断线自动重连，使用浏览器指纹认领之前房间并进入；
4. 房间激活并自动从上次留存的位置无缝续播。

---

## 十、身份与凭据安全加固 (SHA-256 与公网安全部署)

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

底层依托 `@neteasecloudmusicapienhanced/api` 模块（详见 [services/neteaseApi.js](file:///d:/Downloads/工具/一起听/services/neteaseApi.js)）。

### 1. 歌曲搜索与清洗 (`cloudsearch`)
调用 `cloudsearch` 接口获取网易云音乐曲库资源，支持分页与关键词匹配，清洗出标准格式：
- `id`：歌曲唯一数字 ID
- `name`：歌曲名称
- `artists`：歌手信息组合字符串
- `album`：专辑名称
- `cover`：高清封面图像直链
- `duration`：精确时长（秒）

### 2. 动态码率解析与解灰降级匹配
1. **主直链解析**：调用 `song_url` 传入房间配置的码率（320000 / 128000 / 999000），提取高品质音频地址。
2. **智能解灰降级**：
   当歌曲由于版权保护、VIP 专属导致直链为空或失效时，若配置项 `enableUnblockMatch` 开启，系统自动调用 `song_url_match` 在全网备用音源中检索等价音频，保证所有加入歌单的歌曲皆能正常出声。

### 3. HTTP 206 Partial Content 分段流代理 (`/api/stream`)
网易云音乐外链在部分浏览器中存在 `Referer` 防盗链拦截或 `CORS` 跨域限制，且 HTML5 Audio 拖拽进度条依赖 HTTP `Range` 分段请求。
服务端在 [routes/apiRoutes.js](file:///d:/Downloads/工具/一起听/routes/apiRoutes.js) 实现了反向流代理：
- 客户端请求 `/api/stream?id=1330348068`；
- 服务端解析直链后作为中继代理，透传客户端传入的 `Range: bytes=start-end` 头；
- 返回 `HTTP 206 Partial Content` 及 `Content-Range`、`Accept-Ranges: bytes`；
- 彻底解决跨域报错，并支持音频拖拽寻道快速加载。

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
项目根目录提供一份带有规范默认值的配置模版 [config.example.json](file:///d:/Downloads/工具/一起听/config.example.json)：
```json
{
  "_comment": "一起听 (Listen Together) 示例配置文件。部署时可复制为 config.json 并根据需要修改。",
  "adminPassword": "admin",
  "adminPasswordHash": null,
  "adminPath": "admin",
  "api": {
    "preferBitrate": 320000,
    "enableUnblockMatch": true,
    "cookie": "",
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
- `api.preferBitrate`：解析歌曲直链时的首选音质（`128000` 标准 / `320000` 极高 / `999000` 无损）。
- `api.enableUnblockMatch`：是否开启 VIP / 灰色无版权歌曲的全网智能解灰匹配。
- `api.cookie`：网易云账号认证凭据（可选，支持填入 VIP 账号 Cookie 解锁高品质音源）。
- `api.customApiUrl`：第三方自建网易云 API 镜像服务地址（可选，留空则使用内置模块）。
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
管理后台修改的 API 码率、解灰开关、网易云 Cookie、自定义 API 地址、长期房间不活跃清理天数 $n$ 等参数，调用 `POST /api/admin/config` 即时写入 [config.json](file:///d:/Downloads/工具/一起听/config.json) 并实时生效，无需重启 Node.js 进程。

---

## 十三、WebSocket 实时事件交互协议全集

### 1. 客户端发送事件 (Client -> Server)
| 事件名 | 传参对象 | 鉴权要求 | 说明 |
| :--- | :--- | :--- | :--- |
| `create_room` | `{ roomName, username, userId, isTemporary, isVisible, bitrate, password }` | 无 | 创建新音乐房间 |
| `join_room` | `{ roomId, username, userId, password }` | 密码哈希核验 | 加入指定房间 |
| `leave_room` | `{ roomId, username, userId }` | 房间成员 | 主动退出房间 |
| `delete_room` | `{ roomId }` | **仅房主** | 彻底销毁房间并从数据库清除 |
| `set_admin` | `{ roomId, targetSocketId }` | **仅房主** | 任命指定成员为管理员 |
| `revoke_admin` | `{ roomId, targetSocketId }` | **仅房主** | 撤销指定成员管理员权限 |
| `update_room_settings` | `{ roomId, settings: { name, bitrate, isVisible } }` | **仅房主** | 更新房间名称、音质与可见性 |
| `toggle_playback` | `{ roomId, isPlaying, username }` | 房主/管理员 | 切换播放与暂停（触发事件驱动同步） |
| `seek_playback` | `{ roomId, seconds, username }` | 房主/管理员 | 调整播放进度条位置（触发事件驱动同步） |
| `skip_song` | `{ roomId, direction: 1/-1, username }` | 房主/管理员 | 上一首 / 下一首切歌（竞态版本守护） |
| `play_song_at` | `{ roomId, index, username }` | 房主/管理员 | 点播歌单内指定索引的歌曲 |
| `reorder_playlist` | `{ roomId, fromIndex, toIndex, username }` | 房主/管理员 | 拖拽或调整歌单排序 |
| `remove_song` | `{ roomId, songUid, username }` | 房主/管理员 | 从歌单中移除指定歌曲 |
| `add_to_playlist` | `{ roomId, song, username }` | 全体成员 | 搜索后添加歌曲到歌单末尾 |
| `search_music` | `{ keywords, limit, page }` | 全体成员 | 请求服务端搜索网易云曲库 |

### 2. 服务端推送事件 (Server -> Client)
| 事件名 | 下发数据 | 说明 |
| :--- | :--- | :--- |
| `created_room_success` | `{ roomId }` | 房主创建房间成功通知 |
| `joined_room_success` | `{ roomId }` | 成员加入房间成功通知 |
| `room_state` | `RoomState` 完整对象 (含 `anchorSeconds`, `version`) | 下发全量房间状态与歌单数据 |
| `playback_sync` | `{ anchorSeconds, anchorTimestamp, isPlaying, version }` | 事件驱动或15s低频校准时基信号 |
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
- **`GET /api/room/:id`**
  - 查询房间状态。
  - 若房间已删除返回 404：`{ success: false, code: 'ROOM_DELETED', message: '该房间已删除' }`
  - 若房间不存在返回 404：`{ success: false, code: 'ROOM_NOT_FOUND', message: '找不到该房间' }`
- **`GET /api/search?keywords=...&limit=20`**
  - 搜索网易云音乐单曲。
- **`GET /api/song/url?id=...&bitrate=320000`**
  - 解析指定歌曲直链。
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

项目配备了 8 套自动化测试脚本，全面覆盖从单元逻辑、SQLite 底层持久化到并发网络竞态的全链路验证：

```bash
# 1. 验证 SQLite 数据库持久化：长期房间写入、临时房间排他、歌单与状态落盘、重启恢复、删除清理、Token 鉴权生命周期与旧 JSON 自动平滑迁移
node tests/test_sqlite_storage.js

# 2. 验证 5 大架构增强：锚点时钟、缓冲起播对齐、竞态版本号、SQLite 持久化落盘与密码哈希加固
node tests/test_architectural_enhancements.js

# 3. 验证管理后台专属入口 (/admin/:secretPath) 解析、默认路径 (/admin/admin)、鉴权防护与动态路径热生效
node tests/test_admin_route.js

# 4. 验证房间密码机制、房主删除、错误类型精准区分、超时清理等全部逻辑 (12项全通)
node tests/test_passwords_and_deletion.js

# 5. 验证浏览器指纹计算、恒定不变性与断线重连身份认领
node tests/test_fingerprint.js

# 6. 验证本地存储分流与服务端零普通用户信息存储
node tests/test_local_rooms_and_server_storage.js

# 7. 验证三级角色权限、普通成员按钮隐藏与房间挂起恢复
node tests/test_roles_and_rooms.js

# 8. 验证管理后台隐蔽入口、Token 鉴权与配置热生效
node tests/test_admin.js
```
