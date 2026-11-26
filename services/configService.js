const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const CONFIG_FILE = path.join(__dirname, '..', 'config.json');

const DEFAULT_CONFIG = {
  adminPassword: process.env.ADMIN_PASSWORD || 'admin',
  adminPath: process.env.ADMIN_PATH || 'admin', // 部署者可自定义管理后台访问路径，默认 /#/admin
  api: {
    preferBitrate: 320000, // 320kbps
    enableUnblockMatch: true, // 是否开启解灰歌曲智能匹配
    cookie: '', // 网易云音乐 Cookie（VIP等认证）
    customApiUrl: '' // 可选的自建外部网易云音乐 API 地址
  },
  room: {
    defaultRoomName: '🎵 默认音乐大厅',
    maxPlaylistLength: 100, // 歌单最大歌曲数
    syncIntervalMs: 1000, // 后端同步广播间隔(ms)
    driftToleranceSec: 2.5, // 客户端时间漂移容差(秒)
    maxInactiveDays: 7 // 长期房间无人加入自动清理天数 (n天)
  }
};

class ConfigService {
  constructor() {
    this.config = { ...DEFAULT_CONFIG };
    this.tokens = new Map(); // token -> { createdAt, expiresAt }
    this.load();
  }

  load() {
    try {
      if (fs.existsSync(CONFIG_FILE)) {
        const raw = fs.readFileSync(CONFIG_FILE, 'utf-8');
        const parsed = JSON.parse(raw);
        this.config = {
          ...DEFAULT_CONFIG,
          ...parsed,
          adminPath: parsed.adminPath || DEFAULT_CONFIG.adminPath,
          api: { ...DEFAULT_CONFIG.api, ...(parsed.api || {}) },
          room: { ...DEFAULT_CONFIG.room, ...(parsed.room || {}) }
        };
        console.log(`[ConfigService] Loaded configuration from config.json (adminPath: /#/${this.config.adminPath})`);
      } else {
        this.save();
      }
    } catch (e) {
      console.warn('[ConfigService] Load config error, using default:', e.message);
    }
  }

  save() {
    try {
      fs.writeFileSync(CONFIG_FILE, JSON.stringify(this.config, null, 2), 'utf-8');
    } catch (e) {
      console.error('[ConfigService] Save config failed:', e.message);
    }
  }

  getPublicConfig() {
    // 排除敏感字段（adminPassword）
    const { adminPassword, ...safeConfig } = this.config;
    return safeConfig;
  }

  getRawConfig() {
    return this.config;
  }

  updateConfig(updates) {
    if (updates.adminPath && typeof updates.adminPath === 'string') {
      const cleanPath = updates.adminPath.trim().replace(/^#?\/?/, '');
      if (cleanPath) {
        this.config.adminPath = cleanPath;
      }
    }
    if (updates.api) {
      this.config.api = { ...this.config.api, ...updates.api };
    }
    if (updates.room) {
      this.config.room = { ...this.config.room, ...updates.room };
    }
    this.save();
    return this.getPublicConfig();
  }

  verifyPath(candidatePath) {
    if (!candidatePath) return false;
    const clean = candidatePath.trim().replace(/^#?\/?/, '');
    return (this.config.adminPath || 'admin') === clean;
  }

  verifyPassword(password) {
    return this.config.adminPassword === password;
  }

  changePassword(oldPassword, newPassword) {
    if (!this.verifyPassword(oldPassword)) {
      return { success: false, message: '原密码错误' };
    }
    if (!newPassword || newPassword.length < 4) {
      return { success: false, message: '新密码长度至少需要4个字符' };
    }
    this.config.adminPassword = newPassword;
    this.save();
    this.tokens.clear();
    return { success: true, message: '密码修改成功，请重新登录' };
  }

  createToken() {
    const token = crypto.randomBytes(32).toString('hex');
    const expiresAt = Date.now() + 24 * 60 * 60 * 1000;
    this.tokens.set(token, { createdAt: Date.now(), expiresAt });
    return { token, expiresAt };
  }

  validateToken(token) {
    if (!token) return false;
    const session = this.tokens.get(token);
    if (!session) return false;
    if (Date.now() > session.expiresAt) {
      this.tokens.delete(token);
      return false;
    }
    return true;
  }

  revokeToken(token) {
    if (token) this.tokens.delete(token);
  }
}

module.exports = new ConfigService();
