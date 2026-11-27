# 自建音乐 API 与服务端 Cookie Implementation Plan

**Goal:** 允许部署者配置受信任的上游服务和一个共享的网易云会话，不要求听众登录。

**Architecture:** `services/neteaseApi.js` 按当前配置选择 SDK 或固定的远程 POST 端点；`services/configService.js` 对管理端隐藏原文。前端不向上游直连。

**Tech Stack:** Express、原生 fetch、Node.js 测试、原生浏览器模块。

- [x] 管理配置区分保留、更新、清除；写后只返回 `api.hasCookie`，不把新凭据写进被 Git 跟踪的配置。
- [x] 远程按文档传 JSON body 和防缓存时间戳，不跟随重定向，限制超时；不向不需要凭据的备用匹配端点发送 Cookie。
- [x] 后台写明凭据来源、格式、配置状态、适用范围、上游信任和过期处理；验证配置响应与本地假上游实收内容，运行离线回归。
