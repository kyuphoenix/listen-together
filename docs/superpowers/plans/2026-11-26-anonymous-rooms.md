# 匿名房间身份与统一昵称 Implementation Plan

> **For agentic workers:** 按以下可独立验证的任务实施。

**Goal:** 不引入注册、密码或设备指纹；用浏览器会话统一昵称及房间角色。

**Architecture:** HTTP 引导随机 Cookie；Socket 握手读取服务端身份，房间操作不使用客户端昵称/用户 ID。长期房使用独立、可轮换的房主恢复码。

**Tech Stack:** Node.js、Express、Socket.IO、node:sqlite、浏览器原生模块。

## Global Constraints
不动生产数据库和本地配置；匿名访客不是站点管理员。昵称非唯一，跨设备不自动合并身份。

- [x] `services/guestService.js`、`server.js`：GET `/api/guest` 初始化会话；PUT `/api/guest` 保存 1–12 字昵称。SQLite 存令牌摘要、独立用户 ID 和昵称；Socket 鉴权使用同一 cookie。
- [x] `sockets/roomSocketHandler.js`、`services/roomManager.js`、`services/db.js`：只用握手身份与服务端昵称；成员鉴权；长期房单次恢复码恢复并轮换，临时房不签发。不依据旧指纹迁移权限。
- [x] `public/index.html`、`public/js/`：移除指纹加载和分房间昵称；顶部编辑全局昵称，邀请后可继续加入，房主可保管及使用恢复码。
- [x] `tests/`：在临时 SQLite 验证独立会话、昵称跨房/改名、私有恢复码、旧码失效和重启保留；更新旧协议测试。核对 README 的升级说明。
