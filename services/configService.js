const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const db = require('./db');

const { normalizeUpstreamUrl, ConfigValidationError } = require('./upstreamUrl');
const CONFIG_FILE = process.env.CONFIG_PATH || path.join(__dirname, '..', 'config.json');
const COOKIE_FILE = `${CONFIG_FILE}.cookie`;
const CHKSZ_KEY_FILE = `${CONFIG_FILE}.chksz-key`;
const { CHKSZ_BASE_URL } = require('./musicProviderConstants');

function atomicWrite(file, contents) {
  const tmp = `${file}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, contents, { flag: 'wx', mode: 0o600 });
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

function normalizeCookie(value) {
  const invalid = () => new ConfigValidationError('Cookie 格式不正确，请输入 name=value 格式的键值对，多个键值对用分号分隔。');
  if (typeof value !== 'string' || /[\x00-\x1f\x7f]/.test(value)) throw invalid();
  if (!value.trim()) return '';
  const pairs = value.trim().replace(/;$/, '').split(';').map(part => part.trim());
  // RFC 6265 cookie-octets. Values can include '=' (e.g. padded tokens).
  if (!pairs.every(pair => /^[!#$%&'*+.^_`|~A-Za-z0-9-]+=[\x21\x23-\x2b\x2d-\x3a\x3c-\x5b\x5d-\x7e]*$/.test(pair))) throw invalid();
  return pairs.join('; ');
}

function upstreamOrigin(value) {
  const url = normalizeUpstreamUrl(value);
  return url && new URL(url).origin; // empty string identifies the SDK, never a remote origin
}

function writeCookie(api) {
  if (api.cookie) atomicWrite(COOKIE_FILE, JSON.stringify({ origin: upstreamOrigin(api.customApiUrl), cookie: api.cookie }));
  else fs.rmSync(COOKIE_FILE, { force: true });
}

function normalizeChkszKey(value) {
  // Reject controls before trimming, including CR/LF around an otherwise valid key.
  if (typeof value !== 'string' || /[^\x20-\x7e]/.test(value) || value.trim().includes(' ')) {
    throw new ConfigValidationError('Chksz API Key 必须为不含空白或控制字符的可打印 ASCII 字符。');
  }
  return value.trim();
}

function writeChkszKey(api) {
  if (api.chkszApiKey) atomicWrite(CHKSZ_KEY_FILE, api.chkszApiKey);
  else fs.rmSync(CHKSZ_KEY_FILE, { force: true });
}

function validateProviders(api) {
  for (const provider of [api.searchProvider, api.downloadProvider]) {
    if (provider !== 'enhanced' && provider !== 'chksz') throw new ConfigValidationError('不支持的音乐服务来源。');
    if (provider === 'chksz' && !api.chkszApiKey) throw new ConfigValidationError('使用 Chksz 来源前请先设置 API Key。');
  }
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

const DEFAULT_CONFIG = {
  port: 3000,
  adminPassword: process.env.ADMIN_PASSWORD || 'admin',
  adminPasswordHash: null,
  adminPath: process.env.ADMIN_PATH || 'admin', // 部署者可自定义管理后台访问路径，默认访问 /admin/admin
  api: {
    searchProvider: 'enhanced',
    downloadProvider: 'enhanced',
    chkszBaseUrl: CHKSZ_BASE_URL,
    chkszApiKey: '',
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
    this.config = { ...DEFAULT_CONFIG, api: { ...DEFAULT_CONFIG.api }, room: { ...DEFAULT_CONFIG.room } };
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
      const exists = fs.existsSync(CONFIG_FILE);
      const parsed = exists ? JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')) : {};
      const rawPort = parseInt(parsed.port, 10);
      const port = Number.isInteger(rawPort) && rawPort >= 1 && rawPort <= 65535 ? rawPort : DEFAULT_CONFIG.port;
      const next = {
        ...DEFAULT_CONFIG, ...parsed,
        port,
        adminPath: this.normalizePath(parsed.adminPath) || DEFAULT_CONFIG.adminPath,
        api: { ...DEFAULT_CONFIG.api, ...parsed.api, cookie: '', chkszApiKey: '', chkszBaseUrl: CHKSZ_BASE_URL },
        room: { ...DEFAULT_CONFIG.room, ...parsed.room }
      };
      const needsSave = !exists || !next.adminPasswordHash || Object.hasOwn(parsed, 'adminPassword') ||
        !Object.hasOwn(parsed, 'port') ||
        ['cookie', 'chkszApiKey', 'chkszBaseUrl', 'hasChkszApiKey', 'clearChkszApiKey'].some(key => Object.hasOwn(parsed.api || {}, key));
      if (!next.adminPasswordHash) next.adminPasswordHash = this.hashPassword(next.adminPassword);
      delete next.adminPassword;
      delete next.api.hasCookie;
      delete next.api.clearCookie;
      delete next.api.hasChkszApiKey;
      delete next.api.clearChkszApiKey;

      if (fs.existsSync(CHKSZ_KEY_FILE)) {
        if (exists) next.api.chkszApiKey = normalizeChkszKey(fs.readFileSync(CHKSZ_KEY_FILE, 'utf8'));
        else fs.rmSync(CHKSZ_KEY_FILE); // never adopt an orphan secret in a fresh config
      }
      validateProviders(next.api);

      if (fs.existsSync(COOKIE_FILE)) {
        const stored = JSON.parse(fs.readFileSync(COOKIE_FILE, 'utf8'));
        // A manually edited config or an interrupted two-file save must not retarget a credential.
        if (exists && stored.origin === upstreamOrigin(next.api.customApiUrl)) next.api.cookie = normalizeCookie(stored.cookie);
        else fs.rmSync(COOKIE_FILE);
      } else if (parsed.api?.cookie) {
        next.api.cookie = normalizeCookie(parsed.api.cookie);
        writeCookie(next.api); // migrate before removing the legacy field
      }
      if (needsSave) this.save(next);
      this.config = next;
    } catch {
      // JSON and filesystem errors may contain fragments of the input. Fail closed.
      throw new Error('无法加载配置，请检查配置文件、凭据文件及目录权限。');
    }
  }

  loadTokens() {
    try {
      this.tokens = db.loadTokens();
    } catch (e) {
      // ignore
    }
  }

  saveTokens() {
    try {
      db.syncTokens(this.tokens);
    } catch (e) {
      // ignore
    }
  }

  save(config = this.config) {
    const { adminPassword, api: { cookie, chkszApiKey, chkszBaseUrl, ...api }, ...rest } = config;
    try {
      atomicWrite(CONFIG_FILE, JSON.stringify({ ...rest, api }, null, 2));
    } catch {
      throw new Error('配置保存失败，请检查配置目录权限和磁盘空间。');
    }
  }

  getPublicConfig() {
    // 排除敏感字段
    const { adminPassword, adminPasswordHash, api: { cookie, chkszApiKey, ...api }, room, ...safeConfig } = this.config;
    // Do not echo userinfo or query strings from a legacy, manually edited URL.
    try { normalizeUpstreamUrl(api.customApiUrl); } catch { api.customApiUrl = ''; }
    return { ...safeConfig, port: this.config.port || 3000, room: { ...room }, api: { ...api, hasCookie: Boolean(cookie), chkszBaseUrl: CHKSZ_BASE_URL, hasChkszApiKey: Boolean(chkszApiKey) } };
  }

  getRawConfig() {
    return this.config;
  }

  updateConfig(updates) {
    if (!isObject(updates) || ('api' in updates && !isObject(updates.api)) ||
        ('room' in updates && !isObject(updates.room))) throw new ConfigValidationError('请提交有效的配置对象。');
    if ('port' in updates) {
      const p = parseInt(updates.port, 10);
      if (!Number.isInteger(p) || p < 1 || p > 65535) {
        throw new ConfigValidationError('运行端口必须是 1 到 65535 之间的整数。');
      }
    }
    const current = this.config;
    const patch = updates.api || {};
    const { cookie: input = '', clearCookie = false, hasCookie,
      chkszApiKey: keyInput = '', clearChkszApiKey = false, hasChkszApiKey, chkszBaseUrl, ...apiPatch } = patch;
    const newKey = normalizeChkszKey(keyInput);
    if (typeof clearChkszApiKey !== 'boolean') throw new ConfigValidationError('clearChkszApiKey 必须是布尔值。');
    if (clearChkszApiKey && newKey) throw new ConfigValidationError('不能同时清除和设置 Chksz API Key。');
    const replacement = normalizeCookie(input); // omitted or blank means preserve
    if (typeof clearCookie !== 'boolean') throw new ConfigValidationError('clearCookie 必须是布尔值。');
    if (clearCookie && replacement) throw new ConfigValidationError('不能同时清除和设置 Cookie，请选择一种操作。');
    const api = { ...current.api, ...apiPatch, chkszBaseUrl: CHKSZ_BASE_URL,
      chkszApiKey: clearChkszApiKey ? '' : newKey || current.api.chkszApiKey };
    validateProviders(api);
    api.customApiUrl = normalizeUpstreamUrl(api.customApiUrl);
    if (current.api.cookie && !clearCookie && !replacement &&
        upstreamOrigin(current.api.customApiUrl) !== upstreamOrigin(api.customApiUrl)) {
      throw new ConfigValidationError('切换上游来源前，请在本次保存中清除 Cookie 或重新输入 Cookie。');
    }
    api.cookie = clearCookie ? '' : replacement || current.api.cookie;
    const port = 'port' in updates ? parseInt(updates.port, 10) : (current.port || DEFAULT_CONFIG.port);
    const next = { ...current, port, api, room: { ...current.room, ...updates.room },
      adminPath: this.normalizePath(updates.adminPath) || current.adminPath };

    const written = [];
    try {
      if (replacement || clearCookie) {
        writeCookie(api);
        written.push(writeCookie);
      }
      if (newKey || clearChkszApiKey) {
        writeChkszKey(api);
        written.push(writeChkszKey);
      }
      this.save(next);
    } catch {
      // Restore each committed sidecar even if restoring another one fails.
      let restored = true;
      for (const write of written.reverse()) {
        try { write(current.api); } catch { restored = false; }
      }
      if (!restored) throw new Error('配置保存失败且凭据未能完全恢复，请检查配置目录权限。');
      throw new Error('配置保存失败，请检查配置目录权限和磁盘空间。');
    }
    this.config = next;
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
    const next = { ...this.config, adminPasswordHash: this.hashPassword(newPassword) };
    delete next.adminPassword;
    try { this.save(next); } catch {
      return { success: false, message: '密码未保存，请检查配置目录权限和磁盘空间。' };
    }
    this.config = next;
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
module.exports.validateUpstreamUrl = normalizeUpstreamUrl;
