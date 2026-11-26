# 一起听 (Listen Together) 🎵 架构与全代码逻辑开发文档

> 本文档深入全面地剖析「一起听 (Listen Together)」项目的全套内部代码逻辑、系统架构、通信协议、时钟同步算法、权限安全模型与存储设计。

---

## 目录
1. [系统整体架构与模块职责划分](#一系统整体架构与模块职责划分)
2. [浏览器设备指纹与用户标识逻辑](#二浏览器设备指纹与用户标识逻辑)
3. [房间全生命周期管理逻辑 (RoomManager)](#三房间全生命周期管理逻辑-roommanager)
4. [三级权限控制与前端视图隔离逻辑](#四三级权限控制与前端视图隔离逻辑)
5. [本地房间存储与分流逻辑 (LocalRooms)](#五本地房间存储与分流逻辑-localrooms)
6. [主时间源时钟同步与音频播放算法](#六主时间源时钟同步与音频播放算法)
7. [网易云音乐接口对接与高可用流媒体代理](#七网易云音乐接口对接与高可用流媒体代理)
8. [部署者管理后台与隐蔽入口安全机制](#八部署者管理后台与隐蔽入口安全机制)
9. [WebSocket 实时事件交互协议全集](#九websocket-实时事件交互协议全集)
10. [REST API 接口规范与参数说明](#十rest-api-接口规范与参数说明)
11. [自动化测试套件说明](#十一自动化测试套件说明)

---

## 一、系统整体架构与模块职责划分

系统基于 **Node.js (Express)**、**Socket.IO** 与客户端纯原生 ES6 模块构建，前后端代码严格按照单一职责原则进行分层拆分。

```
├── server.js                          # 应用启动入口、Socket.IO 初始化与路由装配
├── config.json                        # 系统持久化配置文件（API、房间、管理员等参数）
│
├── services/                          # 核心业务服务层
│   ├── configService.js               # 动态配置与 Token 鉴权服务
│   ├── neteaseApi.js                  # 网易云音乐 API 深度封装（搜索、直链、解灰代理）
│   └── roomManager.js                 # 房间内存模型、全局时钟、成员权限与生命周期调度
│
├── sockets/                           # 实时通信层
│   └── roomSocketHandler.js           # 房间 WebSocket 事件监听与业务分发
│
├── routes/                            # HTTP 路由层
│   ├── apiRoutes.js                   # 前台公共 API 接口（房间列表、搜索、音频流分段代理）
│   └── adminRoutes.js                 # 管理控制台受保护 API 接口
│
└── public/                            # 前端单页面应用 (SPA)
    ├── index.html                     # 主结构页面（大厅、房间内、管理后台及弹窗）
    ├── style.css                      # 完整视觉样式体系（玻璃拟态、响应式排版）
    └── js/                            # 模块化前端脚本
        ├── state.js                   # 全局响应式状态与 DOM 元素统一索引
        ├── fingerprint.js             # 客户端浏览器硬件/环境稳定指纹生成器
        ├── localRooms.js              # 纯本地浏览器存储管理器（创建与加入严格隔离）
        ├── audioPlayer.js             # HTML5 Audio 封装、自动播放解锁与时钟抖动平滑校准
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

---

## 三、房间全生命周期管理逻辑 (RoomManager)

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
  currentSeconds: 45,                 // 后端主时钟记录的播放秒数
  isPlaying: true,                    // 当前是否处于播放状态
  isTemporary: false,                 // 是否为临时房间 (true/false)
  isVisible: true,                    // 大厅是否可见 (true/false)
  bitrate: 320000,                    // 房间播放音质 (128000 / 320000 / 999000)
  password: "raw_password",           // 服务端保留校验的密码 (若无则为 null)
  hasPassword: true,                  // 公开属性：是否设有访问密码
  createdAt: 1774000000000,           // 房间创建时间戳
  lastJoinedAt: 1774000000000,        // 最后有成员加入的时间戳 (用于超时清理)
  savedState: null                    // 长期房间全员离线时保留的记忆数据
}
```

### 2. 临时房间 (Temporary Room) 销毁逻辑
- **判定标准**：创建时勾选 `isTemporary = true`。
- **自动销毁**：当最后一名成员离线（`room.members.size === 0`）时，系统立刻释放该房间所有内存数据，销毁房间码，歌单与播放进度彻底清空，大厅不再展示。

### 3. 普通/长期房间 (Persistent Room) 挂起与恢复逻辑
- **全员离线保存状态**：当普通房间成员全部离线时，系统**不会销毁房间**，而是执行：
  ```javascript
  room.savedState = {
    songId: currentSong.id,
    lastSeconds: room.currentSeconds,
    playlistLength: room.playlist.length,
    savedAt: Date.now()
  };
  ```
- **成员重返恢复**：当后续有任意成员重新输入房间号加入时：
  1. 系统识别到挂起状态 `room.savedState`；
  2. 触发 `neteaseService.getSongUrl(songId, room.bitrate)` 向网易云音乐接口换取**全新未过期的音频直链**；
  3. 将换取到的直链注入歌曲对象，并自动同步恢复到 `lastSeconds` 继续播放；
  4. 清除 `savedState`，下发全新播放状态给全房间。

### 4. 长期房间超时清理逻辑 (Inactive Auto-Deletion)
- **触发机制**：系统全局定时器每 30 秒执行一次 `checkInactiveRooms()`。
- **清理判定**：
  若满足 `!room.isTemporary && room.members.size === 0`，且当前时间距离 `room.lastJoinedAt`（最后有人加入时间）超过设定的天数阈值：
  $$\Delta t \ge n \times 24 \times 3600 \times 1000\text{ ms}$$
- **参数控制**：天数 $n$ 默认为 7 天，网站部署者可直接在后台控制台（`/#/admin`）修改并即时保存应用。
- **销毁动作**：自动彻底从服务端内存删除该房间。

### 5. 房间密码鉴权机制
- **创建带密码房间**：创建时勾选并输入密码，房间记录 `password` 与 `hasPassword: true`。
- **房主免密**：创建者或重新进入的房主（指纹匹配）无条件免密进入。
- **他人加入验证**：
  - 未传密码：后端抛出 `NEED_PASSWORD`，前端唤起输入密码弹窗；
  - 密码错误：后端抛出 `WRONG_PASSWORD`，前端提示密码错误；
  - 密码匹配：加入成功。
- **信息保护**：大厅列表 `listRooms()` 和房间状态 `getRoomState()` 中绝对过滤 `password` 字段，只暴露 `hasPassword` 布尔值，防止明文泄露。

### 6. 房主主动删除房间与错误类型精准区分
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

## 六、主时间源时钟同步与音频播放算法

### 1. 服务端主时钟 (Master Clock)
为了彻底解决多客户端因网络延时、设备时钟不一致造成的音画不同步问题，系统将**服务端设为房间的唯一时基**：
- 服务端每 1 秒全局递增正在播放房间的 `currentSeconds`；
- 每秒钟向房间全体成员广播 `playback_sync`：
  ```javascript
  {
    currentSeconds: room.currentSeconds,
    isPlaying: room.isPlaying,
    timestamp: Date.now()
  }
  ```
- **自动切歌**：服务端主时钟检测到 `currentSeconds >= currentSong.duration` 时，自动推进歌单索引 `currentIndex++`，异步解析下一首歌曲的直链，并向全房间下发 `song_changed`。

### 2. 客户端自适应防抖校准算法 (`public/js/audioPlayer.js`)
客户端接收到服务端的同步信号后，不盲目打断本地播放，而是通过**误差容差窗口 (Drift Tolerance Window)** 进行平滑滤波：
- 计算本地实际播放时间与服务端主时钟的差值：
  $$\Delta = |t_{\text{audio}} - t_{\text{server}}|$$
- **在容差范围内 ($\Delta \le 2.5\text{s}$)**：判定为正常网络抖动，不调整 `audio.currentTime`，避免音频频繁出现卡顿或杂音；
- **超出容差范围 ($\Delta > 2.5\text{s}$)**：判定客户端发生了较大漂移（例如用户暂停、切到后台、刚刚进入房间或拖动了进度条），客户端平滑将 `audio.currentTime` 强制对齐到 $t_{\text{server}}$；
- **播放状态对齐**：当服务端下发暂停或播放时，客户端严格调用 `audio.pause()` 或 `audio.play()` 保持状态一致。

### 3. 浏览器自动播放限制 (Autoplay Policy) 解决方案
现代浏览器禁止在无用户手势互动下自动播放带声音频。系统采用如下多重解锁机制：
1. 用户在点击“创建房间”、“加入房间”或大厅任意卡片时，同步调用 `unlockAudio()`，播放极短静音帧完成 AudioContext 解锁；
2. 若用户直接通过房间直链访问而无任何点击，前端检测到播放拦截错误时，在顶部滑出醒目提示条：
   `🔇 浏览器已静音自动播放，点击开启实时音频伴听 [开启声音 🔊]`；
3. 用户点击后立即恢复声音并对齐房间当前秒数。

---

## 七、网易云音乐接口对接与高可用流媒体代理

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

## 八、部署者管理后台与隐蔽入口安全机制

### 1. 隐蔽入口机制 (`adminPath`)
为了防止管理后台暴露给普通访客，前台界面**不设置任何指向管理页面的可见链接**：
- 默认访问入口为 Hash 路由：`/#/admin`；
- 部署者可在管理后台将其更改为任意私密路径，例如 `/#/my_secret_console_2026`；
- 前端路由监听器在检测到 Hash 变更时向 `/api/admin/verify-path` 发送验证请求，只有部署者配置的路径才会被渲染为管理视图，其余路径直接落入听歌大厅。

### 2. 管理员鉴权与 Token 机制 (`services/configService.js`)
- 登录必须提交管理员密码（默认密码：`admin`，配置文件中保存）；
- 密码验证成功后生成随机 64 位十六进制 Bearer Token，内存记录 24 小时过期；
- 所有管理接口（`/api/admin/*`）强制经过 `authMiddleware` 校验；
- 支持在线动态修改管理员密码，修改后旧 Token 立即失效。

### 3. 动态配置持久化与热加载
管理后台修改的 API 码率、解灰开关、网易云 Cookie、自定义 API 地址、长期房间不活跃清理天数 $n$ 等参数，调用 `POST /api/admin/config` 即时写入 [config.json](file:///d:/Downloads/工具/一起听/config.json) 并实时生效，无需重启 Node.js 进程。

---

## 九、WebSocket 实时事件交互协议全集

### 1. 客户端发送事件 (Client -> Server)
| 事件名 | 传参对象 | 鉴权要求 | 说明 |
| :--- | :--- | :--- | :--- |
| `create_room` | `{ roomName, username, userId, isTemporary, isVisible, bitrate, password }` | 无 | 创建新音乐房间 |
| `join_room` | `{ roomId, username, userId, password }` | 密码核验 | 加入指定房间 |
| `leave_room` | `{ roomId, username, userId }` | 房间成员 | 主动退出房间 |
| `delete_room` | `{ roomId }` | **仅房主** | 彻底销毁房间并从数据库清除 |
| `set_admin` | `{ roomId, targetSocketId }` | **仅房主** | 任命指定成员为管理员 |
| `revoke_admin` | `{ roomId, targetSocketId }` | **仅房主** | 撤销指定成员管理员权限 |
| `update_room_settings` | `{ roomId, settings: { name, bitrate, isVisible } }` | **仅房主** | 更新房间名称、音质与可见性 |
| `toggle_playback` | `{ roomId, isPlaying, username }` | 房主/管理员 | 切换播放与暂停 |
| `seek_playback` | `{ roomId, seconds, username }` | 房主/管理员 | 调整播放进度条位置 |
| `skip_song` | `{ roomId, direction: 1/-1, username }` | 房主/管理员 | 上一首 / 下一首切歌 |
| `play_index` | `{ roomId, index, username }` | 房主/管理员 | 点播歌单内指定索引的歌曲 |
| `reorder_playlist` | `{ roomId, fromIndex, toIndex, username }` | 房主/管理员 | 拖拽或调整歌单排序 |
| `remove_song` | `{ roomId, index, username }` | 房主/管理员 | 从歌单中移除指定歌曲 |
| `add_to_playlist` | `{ roomId, song, username }` | 全体成员 | 搜索后添加歌曲到歌单末尾 |
| `search_music` | `{ keywords, limit, page }` | 全体成员 | 请求服务端搜索网易云曲库 |

### 2. 服务端推送事件 (Server -> Client)
| 事件名 | 下发数据 | 说明 |
| :--- | :--- | :--- |
| `created_room_success` | `{ roomId }` | 房主创建房间成功通知 |
| `joined_room_success` | `{ roomId }` | 成员加入房间成功通知 |
| `room_state` | `RoomState` 完整对象 | 下发全量房间状态与歌单数据 |
| `playback_sync` | `{ currentSeconds, isPlaying, timestamp }` | 每秒广播的主时钟同步信号 |
| `song_changed` | `{ currentIndex, currentSong }` | 切歌广播通知 |
| `password_required` | `{ roomId, code, message }` | 房间需密码（`NEED_PASSWORD` / `WRONG_PASSWORD`） |
| `room_deleted` | `{ roomId, message }` | 房主删除房间通知（移出房间） |
| `room_dissolved` | `{ message }` | 房间由于全员离线自动解散通知 |
| `rooms_updated` | `Array<RoomSummary>` | 广播给大厅的活跃房间列表更新 |
| `system_notice` | `{ message }` | 房间内的操作通知（如谁加入了房间、谁被设为管理员） |
| `error_message` | `{ message, code, roomId }` | 操作失败通知（如 `ROOM_DELETED`、`ROOM_NOT_FOUND`） |

---

## 十、REST API 接口规范与参数说明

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
  - HTTP Range 206 分段音频反向流代理。

### 2. 管理后台接口 (需 Authorization: Bearer <token>)
- **`POST /api/admin/login`**：提交 `{ password }`，成功返回 `{ success: true, token }`。
- **`GET /api/admin/check-auth`**：检查当前 Token 是否合法未过期。
- **`POST /api/admin/verify-path`**：验证当前 Hash 是否为有效管理入口。
- **`GET /api/admin/config`**：获取系统可配置参数（排除明文密码）。
- **`POST /api/admin/config`**：热保存系统参数配置。
- **`POST /api/admin/change-password`**：修改管理员登录密码。
- **`GET /api/admin/rooms`**：获取全量房间运行状态与在线人数。
- **`DELETE /api/admin/rooms/:id`**：管理端强制删除房间。
- **`POST /api/admin/rooms/:id/clear`**：管理端清空房间歌单。
- **`GET /api/admin/status`**：获取 Node.js 内存占用、在线成员总数、运行时间等系统监控。

---

## 十一、自动化测试套件说明

项目配备了多套端到端 (E2E) 自动化测试脚本，用于检验不同业务场景的完整性与鲁棒性：

```bash
# 1. 验证房间密码机制、房主删除、错误类型精准区分、超时清理等全部逻辑 (12项全通)
node test_passwords_and_deletion.js

# 2. 验证浏览器指纹计算、恒定不变性与断线重连身份认领
node test_fingerprint.js

# 3. 验证本地存储分流与服务端零普通用户信息存储
node test_local_rooms_and_server_storage.js

# 4. 验证三级角色权限、普通成员按钮隐藏与房间挂起恢复
node test_roles_and_rooms.js

# 5. 验证管理后台隐蔽入口、Token 鉴权与配置热生效
node test_admin.js
```
