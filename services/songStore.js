// 全局歌曲缓存：所有房间共享同一首歌的元数据、封面与按码率缓存的音频直链。
// 采用乐观缓存：命中就直接下发，不主动校验时效；客户端发现直链失效后上报，
// 由服务端强制重新解析并覆盖缓存（见 RoomManager.refreshSongUrl）。
const db = require('./db');

const MAX_MEMORY_ENTRIES = 5000;

function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function safeId(value) {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value > 0 ? String(value) : '';
  return typeof value === 'string' && /^[1-9]\d*$/.test(value) ? value : '';
}

function trimMap(map, limit = MAX_MEMORY_ENTRIES) {
  while (map.size > limit) map.delete(map.keys().next().value);
}

class SongStore {
  constructor() {
    this.songs = new Map(); // id -> 元数据
    this.urls = new Map(); // `${id}|${br}` -> { payload, resolvedAt }
  }

  _key(id, br) {
    return `${id}|${Number(br)}`;
  }

  _remember(entry) {
    const map = entry.song ? this.songs : this.urls;
    const key = entry.song ? entry.song.id : this._key(entry.id, entry.br);
    // 重新插入以维持近似 LRU 顺序
    map.delete(key);
    map.set(key, entry.song ? entry.song : { payload: entry.payload, resolvedAt: entry.resolvedAt });
    trimMap(map);
  }

  /** 写入/更新歌曲元数据；空字段不会覆盖已知值。 */
  upsert(input) {
    const id = safeId(input?.id);
    if (!id) return null;
    const prev = this.songs.get(id) || db.getSong(id);
    const next = {
      id,
      name: text(input.name) || prev?.name || '',
      artists: text(input.artists) || prev?.artists || '',
      album: text(input.album) || prev?.album || '',
      cover: text(input.cover) || prev?.cover || '',
      duration: Math.max(0, Math.round(Number(input.duration) || prev?.duration || 0)),
      ...(Number.isFinite(Number(input.fee)) ? { fee: Number(input.fee) } : (prev && prev.fee !== undefined ? { fee: prev.fee } : {}))
    };
    const unchanged = prev && ['name', 'artists', 'album', 'cover'].every(field => prev[field] === next[field]) &&
      (prev.duration || 0) === next.duration && prev.fee === next.fee;
    if (!unchanged) db.saveSong(next);
    this._remember({ song: next });
    return next;
  }

  upsertMany(list) {
    if (!Array.isArray(list)) return;
    for (const item of list) this.upsert(item);
  }

  getSong(id) {
    const key = safeId(id);
    if (!key) return null;
    const hit = this.songs.get(key);
    if (hit) {
      this._remember({ song: hit });
      return hit;
    }
    const row = db.getSong(key);
    if (row) this._remember({ song: row });
    return row;
  }

  /** 批量水合；只查询内存里没有的歌曲。 */
  hydrate(ids) {
    const missing = ids.map(String).filter(id => safeId(id) && !this.songs.has(id));
    if (missing.length) {
      const rows = db.getSongs(missing);
      for (const row of rows.values()) this._remember({ song: row });
    }
    const result = new Map();
    for (const id of ids) {
      const song = this.songs.get(String(id));
      if (song) result.set(String(id), song);
    }
    return result;
  }

  /** 乐观读取音频直链：命中即返回，不校验是否过期。 */
  getAudio(id, br) {
    const key = safeId(id);
    if (!key) return null;
    const cacheKey = this._key(key, br);
    const hit = this.urls.get(cacheKey);
    if (hit) {
      this._remember({ id: key, br, payload: hit.payload, resolvedAt: hit.resolvedAt });
      return hit.payload;
    }
    const row = db.getSongAudio(key, br);
    if (!row) return null;
    this._remember({ id: key, br, payload: row.payload, resolvedAt: row.resolvedAt });
    return row.payload;
  }

  putAudio(id, br, payload) {
    const key = safeId(id);
    if (!key || !payload || typeof payload.url !== 'string' || !payload.url) return null;
    const resolvedAt = Date.now();
    this._remember({ id: key, br, payload, resolvedAt });
    db.saveSongAudio(key, br, payload, resolvedAt);
    return payload;
  }

  deleteAudio(id, br) {
    const key = safeId(id);
    if (!key) return;
    if (br !== undefined && br !== null) {
      this.urls.delete(this._key(key, br));
      db.deleteSongAudio(key, br);
    } else {
      for (const mapKey of Array.from(this.urls.keys())) {
        if (mapKey.startsWith(`${key}|`)) {
          this.urls.delete(mapKey);
        }
      }
      db.clearSongAudios(key);
    }
  }

  /** 定期清理过旧直链，避免长期累积。 */
  prune(maxAgeMs = 7 * 24 * 3600 * 1000) {
    const before = Date.now() - maxAgeMs;
    for (const [key, value] of this.urls) {
      if (value.resolvedAt < before) this.urls.delete(key);
    }
    return db.pruneSongAudios(before);
  }

  /** 仅清空进程内缓存，保留 SQLite 中的持久数据（测试与维护用）。 */
  clearMemory() {
    this.songs.clear();
    this.urls.clear();
  }

  clear() {
    this.songs.clear();
    this.urls.clear();
    db.clearSongs();
  }

  stats() {
    return { songs: this.songs.size, urls: this.urls.size };
  }
}

module.exports = new SongStore();
