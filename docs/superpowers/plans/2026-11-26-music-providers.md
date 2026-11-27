# 独立音乐来源 Implementation Plan

**Goal:** 搜索/资料与下载直链可独立选择 enhanced 或 chksz，默认均为 enhanced。
**Architecture:** 保持现有 REST、房间、代理共享的服务入口，按操作分派，服务端持有供应商自己的凭据。
**Tech Stack:** Node、Express、Socket.IO、原生浏览器模块。

- [x] 实现配置字段 `searchProvider/downloadProvider` 和独立密钥，后台按需显示输入项。
- [x] 在 `services` 中适配 CHKSZ 搜索、歌词、歌单和 JSON 音乐直链；使用网易云歌曲 ID 作为两组之间的接口。
- [x] 统一房间及流代理的直链解析，校验失败不跨来源使用凭据。
- [x] 假上游验证完整四组合、重载配置、密钥隔离、异常响应；运行现有离线测试。
