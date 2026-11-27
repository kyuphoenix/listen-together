# 歌单 / 专辑导入 Implementation Plan

**Goal:** 房间歌单页支持「导入歌单」「导入专辑」「按 ID 加歌」：粘贴网易云 ID 或链接后解析封面与曲目，勾选部分或全选批量加入当前播放列表；单曲先展示信息供确认再添加。
**Architecture:** 链接解析与上游调用只在服务端（`services/musicLink.js`、`services/neteaseApi.js`）；浏览器只拿到标准化曲目，提交 `add_songs_to_playlist` 事件时由服务端按会话确认房间成员资格，批量入队不逐首解析直链。
**Tech Stack:** Node、Express、Socket.IO、原生浏览器模块。

- [x] 新增 `parseImportInput`：只接受 `music.163.com` / `y.music.163.com` 链接与纯数字 ID，不跟随短链/跳转；链接类型（album/song/playlist）优先于按钮选项。
- [x] EnhancedAPI 增加 `album`、`song/detail` 与 `playlist/track/all` 映射，`musicRecords.albumRecord` 统一清洗；歌单详情曲目不全时用 `track/all` 分页补全。ChKSz 无专辑/单曲接口，两者固定走 EnhancedAPI。
- [x] `GET /api/import/preview?kind=&input=` 返回 `{ success, kind, id, name, cover, creator|artist, trackCount, tracks }`；非法输入 400 且不请求上游，上游失败 502。
- [x] `RoomManager.addSongs` 批量追加，队列内 `url` 为 `null`（切歌时由 `resolveSongAndAdvance` 解析），空歌单自动以第一首开播；受 `room.maxPlaylistLength` 限制，超出部分返回 `skipped`。
- [x] 新增 Socket 事件 `add_songs_to_playlist`，回调 `{ success, added, skipped }`；非成员、非法曲目、超过 500 首均拒绝。
- [x] 前端播放列表工具条加入三个导入入口，弹窗内展示封面/标题/曲目勾选、全选与「添加所选 (N)」；单曲模式自动选中解析结果，按钮为「确认添加」，确认后走 `add_to_playlist` 立即解析直链。离开房间时关闭弹窗。
- [x] 直链过期自愈：客户端直链失败时保留代理兜底，同时按 `songUid|url` 只上报一次 `refresh_song_url`；服务端校验成员/歌曲、按歌曲 ID 重新解析（同曲 5 秒内合并），广播 `song_url_refreshed` 给房内所有成员，客户端换源并从锚点续播；同一失效地址不会反复重试。
- [x] 测试：`tests/test_music_providers.js` 覆盖两种来源的歌单/专辑/单曲映射、`track/all` 补全与非法输入；`tests/test_playlist_import.js` 覆盖预览、部分选择、单曲确认后添加、权限、上限截断、惰性直链解析与直链失效全房刷新；`npm test` 全量通过。

---

## 追加：全局歌曲缓存与预取（同日）

**Goal:** 网易云直链有时效且同一首歌会被多房间重复点播，因此把歌曲数据收拢为全局缓存；房间歌单只保存歌曲 ID；快播完时提前解析下一首直链供客户端预缓冲。

- [x] `services/songStore.js`：进程内 LRU（`songs`/`urls` 上限 5000）+ SQLite 两级缓存，`upsert`/`getSong`/`hydrate`/`getAudio`/`putAudio`/`prune`。
- [x] `services/db.js` 新增 `songs`、`song_urls` 两张表与对应语句；`song_urls` 以 `(id, br)` 为主键，每小时清理 7 天未更新记录。
- [x] 房间歌单只保存 `{ uid, id, addedBy, addedAt }`；`RoomManager.normalizePlaylist` / `hydrateSong` 按 ID 水合元数据与直链；旧版整对象数据加载时自动补录进 `songs`。
- [x] 乐观缓存：`neteaseService.getSongUrl(id, br, { force })` 命中即返回、不校验时效；`force: true` 用于直链失效后的强制重新解析，结果写回并从其他房间立即可见。
- [x] 预取：全局时钟在剩余 ≤15s 时调用 `prefetchNextSong`（优先缓存、并发合并），广播 `song_url_prefetched` 并记入 `room.prefetch`；`resolveSongAudio` 切歌时优先复用。
- [x] 客户端：`preloadNextSong()` 用隐藏 `Audio`（`preload='auto'`）预缓冲下一首，`applyPrefetchedSongUrl` 更新歌单地址，切歌时 `stopPrefetch()` 释放。
- [x] 测试：新增 `tests/test_song_cache.js`（跨房共享、落库只存 ID、重启水合、刷新覆盖缓存、预取与复用）；适配既有 `test_sqlite_storage` / `test_server` / `test_roles_and_rooms` / `test_music_providers` / `test_upstream_cookie`；`npm test` 13 个套件全绿。
- [x] 浏览器实测：导入两首短歌 → 服务端日志仅 2 次解析（当前 + 预取）→ 客户端请求了下一首直链 → 后续循环切歌全部命中缓存，上游零请求。
