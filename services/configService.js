const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const CONFIG_FILE = path.join(__dirname, '..', 'config.json');
const TOKENS_FILE = path.join(__dirname, '..', 'data', 'admin_tokens.json');

const DEFAULT_CONFIG = {
  adminPassword: process.env.ADMIN_PASSWORD || 'admin',
  adminPasswordHash: null,
  adminPath: process.env.ADMIN_PATH || 'admin', // 部署者可自定义管理后台访问路径，默认访问 /admin/admin
  api: {
    preferBitrate: 320000, // 320kbps
    enableUnblockMatch: true, // 是否开启解灰歌曲智能匹配
    cookie: '', // 网易云音乐 Cookie（VIP等认证）
    customApiUrl: '' // 可选的自建外部网易云音乐 API 地址
  },
  room: {
    defaultRoomName: '🎵 默认音乐大厅',
    maxPlaylistLength: 100, // 歌单最大歌曲数
    syncIntervalMs: 15000, // 低频校准广播间隔(ms)
    driftToleranceSec: 1.8, // 客户端时间漂移容差(秒)
    maxInactiveDays: 7 // 长期房间无人加入自动清理天数 (n天)
  }
};

class ConfigService {
  constructor() {
    this.config = { ...DEFAULT_CONFIG };
    this.tokens = new Map(); // token -> { createdAt, expiresAt }
    this.load();
    this.loadTokens();
  }

  hashPassword(pwd) {
    if (!pwd || typeof pwd !== 'string') return null;
    return crypto.createHash('sha256').update(pwd.trim()).digest('hex');
  }

  normalizePath(p) {
    if (!p || typeof p !== 'string') return '';
    let clean = p.trim().replace(/^[#/]+/, '').replace(/[#/]+$/, '').toLowerCase();
    // 支持直接传入 /admin/:secretPath，提取出第二段 secretPath
    if (clean.startsWith('admin/')) {
      clean = clean.slice(6).replace(/^[#/]+/, '').replace(/[#/]+$/, '');
    }
    return clean;
  }

  load() {
    try {
      if (fs.existsSync(CONFIG_FILE)) {
        const raw = fs.readFileSync(CONFIG_FILE, 'utf-8');
        const parsed = JSON.parse(raw);
        this.config = {
          ...DEFAULT_CONFIG,
          ...parsed,
          adminPath: this.normalizePath(parsed.adminPath) || DEFAULT_CONFIG.adminPath,
          api: { ...DEFAULT_CONFIG.api, ...(parsed.api || {}) },
          room: { ...DEFAULT_CONFIG.room, ...(parsed.room || {}) }
        };

        // 密码安全加固：若配置中有明文 adminPassword，自动计算哈希并清除明文储存
        if (this.config.adminPassword && !this.config.adminPasswordHash) {
          this.config.adminPasswordHash = this.hashPassword(this.config.adminPassword);
          delete this.config.adminPassword;
          this.save();
        }

        console.log(`[ConfigService] Loaded configuration from config.json (adminPath: /admin/${this.config.adminPath})`);
      } else {
        if (this.config.adminPassword && !this.config.adminPasswordHash) {
          this.config.adminPasswordHash = this.hashPassword(this.config.adminPassword);
          delete this.config.adminPassword;
        }
        this.save();
      }
    } catch (e) {
      console.warn('[ConfigService] Load config error, using default:', e.message);
    }
  }

  loadTokens() {
    try {
      if (fs.existsSync(TOKENS_FILE)) {
        const raw = fs.readFileSync(TOKENS_FILE, 'utf-8');
        const list = JSON.parse(raw);
        const now = Date.now();
        if (Array.isArray(list)) {
          for (const item of list) {
            if (item.token && item.expiresAt > now) {
              this.tokens.set(item.token, { createdAt: item.createdAt, expiresAt: item.expiresAt });
            }
          }
        }
      }
    } catch (e) {
      // ignore
    }
  }

  saveTokens() {
    try {
      const dataDir = path.dirname(TOKENS_FILE);
      if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
      const list = [];
      const now = Date.now();
      for (const [token, data] of this.tokens.entries()) {
        if (data.expiresAt > now) {
          list.push({ token, ...data });
        }
      }
      fs.writeFileSync(TOKENS_FILE, JSON.stringify(list, null, 2), 'utf-8');
    } catch (e) {
      // ignore
    }
  }

  save() {
    try {
      // 保证写入 config.json 时绝对不包含明文密码
      const toSave = { ...this.config };
      delete toSave.adminPassword;
      fs.writeFileSync(CONFIG_FILE, JSON.stringify(toSave, null, 2), 'utf-8');
    } catch (e) {
      console.error('[ConfigService] Save config failed:', e.message);
    }
  }

  getPublicConfig() {
    // 排除敏感字段
    const { adminPassword, adminPasswordHash, ...safeConfig } = this.config;
    return safeConfig;
  }

  getRawConfig() {
    return this.config;
  }

  updateConfig(updates) {
    if (updates.adminPath && typeof updates.adminPath === 'string') {
      const cleanPath = this.normalizePath(updates.adminPath);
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
    const cleanCandidate = this.normalizePath(candidatePath);
    const cleanConfigured = this.normalizePath(this.config.adminPath || 'admin');
    return cleanCandidate !== '' && cleanCandidate === cleanConfigured;
  }

  verifyPassword(password) {
    if (!password) return false;
    const inputHash = this.hashPassword(password);
    if (this.config.adminPasswordHash) {
      return this.config.adminPasswordHash === inputHash;
    }
    // 兼容历史明文
    return this.config.adminPassword === password;
  }

  changePassword(oldPassword, newPassword) {
    if (!this.verifyPassword(oldPassword)) {
      return { success: false, message: '原密码错误' };
    }
    if (!newPassword || newPassword.length < 4) {
      return { success: false, message: '新密码长度至少需要4个字符' };
    }
    this.config.adminPasswordHash = this.hashPassword(newPassword);
    delete this.config.adminPassword;
    this.save();
    this.tokens.clear();
    this.saveTokens();
    return { success: true, message: '密码修改成功，请重新登录' };
  }

  createToken() {
    const token = crypto.randomBytes(32).toString('hex');
    const expiresAt = Date.now() + 24 * 60 * 60 * 1000;
    this.tokens.set(token, { createdAt: Date.now(), expiresAt });
    this.saveTokens();
    return { token, expiresAt };
  }

  validateToken(token) {
    if (!token) return false;
    const session = this.tokens.get(token);
    if (!session) return false;
    if (Date.now() > session.expiresAt) {
      this.tokens.delete(token);
      this.saveTokens();
      return false;
    }
    return true;
  }

  revokeToken(token) {
    if (token) {
      this.tokens.delete(token);
      this.saveTokens();
    }
  }
}

module.exports = new ConfigService();
