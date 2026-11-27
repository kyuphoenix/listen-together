/**
 * 音频播放与同步控制模块
 * 核心设计：
 * 1. 锚点时间驱动客户端本地平滑推进，避免整秒跳跃与高频推送开销
 * 2. 缓冲就绪即起播自动对齐，解决不同客户端网络与缓冲差异导致的起播脱节
 * 3. 异步竞态版本号过滤 (Version Check)，防止乱序覆盖
 * 4. 直链防盗链/跨域/失效自动无缝回退至 Partial Content 分段代理通道
 */

import { state, elements } from './state.js';
import { formatTime, showToast } from './utils.js';

export function reportMissingDuration() {
  const room = state.roomState, song = room?.currentSong, audio = elements.audioPlayer;
  if (!song || song.duration || audio.dataset.uid !== song.uid || audio.readyState < 1 ||
      !Number.isFinite(audio.duration) || audio.duration <= 0) return;
  const controllers = room.members.filter(m => m.role === 'owner' || m.role === 'admin');
  const eligible = controllers.length ? controllers : room.members.slice(0, 1);
  if (eligible.some(m => m.socketId === state.socket.id)) {
    state.socket.emit('report_duration', { songUid: song.uid, duration: audio.duration });
  }
}

// 直链失效上报：每个失效直链只报一次；同一首歌最多自动刷新 3 次，
// 若上游持续返回不可用地址就留在代理通道，不再无限重试。
const MAX_URL_REFRESH_PER_SONG = 3;

function reportBrokenUrl(song, failedUrl) {
  if (!song || !failedUrl || !state.socket || !state.currentRoomId) return;
  const key = `${song.uid}|${failedUrl}`;
  if (state.failedUrls.has(key)) return;
  state.failedUrls.add(key);
  const attempts = state.refreshAttempts.get(song.uid) || 0;
  if (attempts >= MAX_URL_REFRESH_PER_SONG) return;
  state.refreshAttempts.set(song.uid, attempts + 1);
  state.socket.emit('refresh_song_url', { roomId: state.currentRoomId, songUid: song.uid });
}

// 预缓冲下一首：服务端提前解析好直链后，这里用隐藏的 Audio 预先下载。
// 真正切歌时仍由主播放器重新加载，但浏览器可从已建立的连接/缓存中更快起播。
export function preloadNextSong() {
  const room = state.roomState;
  if (!room || !Array.isArray(room.playlist) || room.playlist.length < 2) return;
  // 已切到该曲：上一轮为它建立的预缓冲已完成使命，释放掉先。
  if (state.prefetch && state.prefetch.uid === room.currentSong?.uid) stopPrefetch();
  const nextIndex = (Math.max(0, room.currentIndex) + 1) % room.playlist.length;
  const next = room.playlist[nextIndex];
  // 下一首暂时拿不到直链（还没预取到）或已切到该曲：释放过期预缓冲，避免一直占着上一条连接。
  if (!next || !next.url || next.uid === room.currentSong?.uid) {
    stopPrefetch();
    return;
  }
  if (state.prefetch?.uid === next.uid) return;
  stopPrefetch();
  const audio = new Audio();
  audio.preload = 'auto';
  audio.src = next.url;
  audio.load();
  state.prefetch = { uid: next.uid, audio };
}

export function stopPrefetch() {
  if (!state.prefetch) return;
  try {
    state.prefetch.audio.removeAttribute('src');
    state.prefetch.audio.load();
  } catch { /* ignore */ }
  state.prefetch = null;
}

// 服务端预取结果：更新歌单内该曲地址，并按需触发预加载。
export function applyPrefetchedSongUrl({ songUid, url } = {}) {
  const room = state.roomState;
  if (!room || !Array.isArray(room.playlist) || typeof url !== 'string' || !url) return;
  const song = room.playlist.find(item => item.uid === songUid);
  if (!song) return;
  song.url = url;
  preloadNextSong();
}

// 服务端重新解析后的直链：换源并从房间锚点继续播放。
export function applyRefreshedSongUrl({ songUid, url } = {}) {
  const room = state.roomState;
  const song = room?.currentSong;
  if (!song || song.uid !== songUid || typeof url !== 'string' || !url) return;
  const previous = song.url;
  song.url = url;
  // 同一失效直链或本地已失败过这个地址：继续用代理通道，不来回重试。
  if (state.failedUrls.has(`${song.uid}|${url}`) || (url === previous && !state.usingStreamProxy)) return;

  const audio = elements.audioPlayer;
  state.usingStreamProxy = false;
  audio.src = url;
  audio.load();
  if (room.isPlaying) {
    audio.play().catch(() => elements.autoplayBanner.classList.remove('hidden'));
  }
  showToast(`《${song.name}》播放链接已刷新`, 'info');
}

export const VOLUME_STORAGE_KEY = 'listen_together_volume';

export function getSavedVolume() {
  try {
    const saved = localStorage.getItem(VOLUME_STORAGE_KEY);
    if (saved !== null) {
      const parsed = parseFloat(saved);
      if (!isNaN(parsed) && parsed >= 0 && parsed <= 1) {
        return parsed;
      }
    }
  } catch {}
  return 0.8;
}

export function updateVolumeIcon(vol) {
  if (!elements.volumeIcon) return;
  if (vol === 0) {
    elements.volumeIcon.textContent = '🔇';
  } else if (vol < 0.5) {
    elements.volumeIcon.textContent = '🔉';
  } else {
    elements.volumeIcon.textContent = '🔊';
  }
}

export function setVolume(vol, save = true) {
  const clamped = Math.max(0, Math.min(1, isNaN(vol) ? 0.8 : vol));
  if (elements.audioPlayer) {
    elements.audioPlayer.volume = clamped;
  }
  if (elements.volumeSlider) {
    elements.volumeSlider.value = String(clamped);
  }
  updateVolumeIcon(clamped);
  if (save) {
    try {
      localStorage.setItem(VOLUME_STORAGE_KEY, String(clamped));
    } catch {}
  }
}

export function restoreSavedVolume() {
  const vol = getSavedVolume();
  setVolume(vol, false);
}

export function setupAudioPlayer() {
  const audio = elements.audioPlayer;
  restoreSavedVolume();

  // 1. 本地平滑推进进度（依赖原生 timeupdate，无需依赖每秒 WebSocket 全量推送）
  audio.addEventListener('timeupdate', () => {
    if (!state.isSeekingLocally && state.roomState && state.roomState.currentSong) {
      updateProgressBar(audio.currentTime, state.roomState.currentSong.duration);
    }
  });

  // 2. 音频加载缓冲就绪：自动按房间锚点时间对齐起播位置（解决客户端加载耗时差异）
  const onMetadataLoaded = () => {
    reportMissingDuration();
    if (state.roomState && state.roomState.isPlaying) {
      const elapsed = Math.max(0, (Date.now() - (state.anchorTimestamp || Date.now())) / 1000);
      const targetSeconds = (state.anchorSeconds || 0) + elapsed;
      const songDuration = state.roomState.currentSong?.duration || audio.duration || Infinity;
      const boundedTarget = Math.min(targetSeconds, songDuration);

      if (boundedTarget > 0.3 && Math.abs(audio.currentTime - boundedTarget) > 0.3) {
        console.log(`[Audio] Buffer ready, aligning to room anchor playhead: ${boundedTarget.toFixed(2)}s`);
        try {
          audio.currentTime = boundedTarget;
        } catch (e) {
          console.warn('[Audio] Failed to set currentTime on buffer ready:', e);
        }
      }
    } else if (state.pendingSeekTime > 0) {
      try {
        audio.currentTime = state.pendingSeekTime;
      } catch (e) {}
      state.pendingSeekTime = 0;
    }
  };
  audio.addEventListener('loadedmetadata', onMetadataLoaded);
  audio.addEventListener('canplay', onMetadataLoaded);

  // 3. 直链防盗链/跨域/时效失效容灾降级：自动回退至后端 Partial Content 代理流，
  //    同时把失效直链上报给服务端，由服务端重新解析后下发给房间内全体成员。
  audio.addEventListener('error', (e) => {
    console.warn('[Audio] Playback error encountered on src:', audio.src, audio.error);
    const currentSong = state.roomState?.currentSong;
    if (!currentSong) return;
    const failedSrc = audio.currentSrc || audio.src || '';
    const failedDirectUrl = !state.usingStreamProxy && currentSong.url && failedSrc === currentSong.url
      ? currentSong.url : '';
    if (failedDirectUrl) reportBrokenUrl(currentSong, failedDirectUrl);

    if (!state.usingStreamProxy) {
      console.log('[Audio] Direct stream failed or blocked, falling back to backend stream proxy for:', currentSong.name);
      state.usingStreamProxy = true;
      const proxyUrl = currentSong.streamUrl || `/api/stream?id=${currentSong.id}&bitrate=${state.roomState?.bitrate || 320000}`;
      audio.src = proxyUrl;
      audio.load();
      if (state.roomState.isPlaying) {
        audio.play().catch(() => elements.autoplayBanner.classList.remove('hidden'));
      }
      showToast('直链加载异常，已自动无缝切换至高可用代理通道', 'info');
    } else {
      showToast(`《${currentSong.name}》直链与代理通道均不可用，建议切歌`, 'error');
    }
  });

  // 4. 进度条拖动与点击（鉴权：仅房主与管理员可拖拽进度条）
  elements.progressBarBg.addEventListener('click', (e) => {
    if (!state.roomState || !state.roomState.currentSong) return;

    if (state.myRole !== 'owner' && state.myRole !== 'admin') {
      return showToast('权限不足：仅房主和管理员可以调整播放进度', 'info');
    }

    const rect = elements.progressBarBg.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const targetSeconds = Math.round(ratio * (state.roomState.currentSong.duration || 0));

    state.isSeekingLocally = true;
    state.lastSeekTimestamp = Date.now();
    state.anchorSeconds = targetSeconds;
    state.anchorTimestamp = Date.now();
    elements.audioPlayer.currentTime = targetSeconds;

    state.socket.emit('seek_playback', {
      roomId: state.currentRoomId,
      seconds: targetSeconds
    });

    setTimeout(() => {
      state.isSeekingLocally = false;
    }, 600);
  });

  // 音量滑动调节与记忆保存
  elements.volumeSlider?.addEventListener('input', (e) => {
    const val = parseFloat(e.target.value);
    setVolume(val, true);
  });
  elements.volumeSlider?.addEventListener('change', (e) => {
    const val = parseFloat(e.target.value);
    setVolume(val, true);
  });

  // 点击喇叭图标静音/恢复音量
  let lastNonZeroVolume = getSavedVolume() || 0.8;
  elements.volumeIcon?.addEventListener('click', () => {
    const current = elements.audioPlayer?.volume ?? 0.8;
    if (current > 0) {
      lastNonZeroVolume = current;
      setVolume(0, true);
    } else {
      setVolume(lastNonZeroVolume || 0.8, true);
    }
  });

  // 自动播放横幅开启声音按钮
  elements.enableAudioBtn.addEventListener('click', () => {
    unlockAudio();
    if (state.roomState && state.roomState.isPlaying) {
      elements.audioPlayer.play().then(() => {
        elements.autoplayBanner.classList.add('hidden');
      }).catch(err => console.warn('User gesture play failed:', err));
    }
  });
}

export function unlockAudio() {
  if (!state.audioUnlocked) {
    state.audioUnlocked = true;
    const audio = elements.audioPlayer;
    if (audio.src && state.roomState && state.roomState.isPlaying && audio.paused) {
      audio.play().then(() => {
        elements.autoplayBanner.classList.add('hidden');
      }).catch(() => {});
    }
  }
}

export function updateProgressBar(currentSec, totalSec) {
  const cur = Math.max(0, Math.floor(currentSec || 0));
  const tot = Math.max(0, Math.floor(totalSec || 0));
  elements.currentTimeLabel.textContent = formatTime(cur);
  elements.totalTimeLabel.textContent = formatTime(tot);

  const percent = tot > 0 ? Math.min(100, (cur / tot) * 100) : 0;
  elements.progressBarFill.style.width = `${percent}%`;
  elements.progressBarThumb.style.left = `${percent}%`;
}

export function updateVinylAnimation(isPlaying) {
  if (isPlaying) {
    elements.vinylDisc.classList.add('playing');
  } else {
    elements.vinylDisc.classList.remove('playing');
  }
}

/**
 * 接收低频校准与事件驱动的播放时钟同步信号
 */
export function handlePlaybackSync(syncData) {
  if (!state.roomState?.currentSong || syncData.songUid !== state.roomState.currentSong.uid ||
      (syncData.roomId && syncData.roomId !== state.currentRoomId)) return;

  const { songUid, currentSeconds, anchorSeconds, anchorTimestamp, duration, isPlaying, version } = syncData;

  // 异步竞态防御：版本号比当前本地已处理版本旧则丢弃
  if (version !== undefined && state.roomVersion !== undefined && version < state.roomVersion) {
    console.log(`[Audio] Stale playback_sync ignored: packet version ${version} < local ${state.roomVersion}`);
    return;
  }
  if (version !== undefined) {
    state.roomVersion = version;
  }

  state.roomState.isPlaying = isPlaying;
  state.anchorSeconds = anchorSeconds !== undefined ? anchorSeconds : (currentSeconds || 0);
  state.anchorTimestamp = anchorTimestamp || syncData.timestamp || Date.now();

  const audio = elements.audioPlayer;
  const currentSong = state.roomState.currentSong;

  if (currentSong && currentSong.uid === songUid) {
    const isReady = audio.readyState >= 2;
    const isNotSeeking = !audio.seeking && !state.isSeekingLocally;
    const seekCooldown = Date.now() - state.lastSeekTimestamp > 2500;

    // 计算当前服务端理论锚点播放进度
    const nowServerSec = isPlaying
      ? state.anchorSeconds + Math.max(0, (Date.now() - state.anchorTimestamp) / 1000)
      : state.anchorSeconds;

    if (isReady && isNotSeeking && seekCooldown) {
      const localTime = audio.currentTime;
      const drift = Math.abs(localTime - nowServerSec);

      // 容差窗口设为 1.8 秒：在容差内本地音频自然平滑推进，超出才对齐
      if (drift > 1.8) {
        console.log(`[Audio] Correcting drift: local=${localTime.toFixed(2)}s, anchorTarget=${nowServerSec.toFixed(2)}s, drift=${drift.toFixed(2)}s`);
        audio.currentTime = Math.min(nowServerSec, audio.duration || nowServerSec);
      }
    }

    // 播放/暂停状态对齐
    if (isPlaying && audio.paused && state.audioUnlocked) {
      audio.play().catch(err => {
        console.warn('[Audio] Autoplay blocked:', err);
        elements.autoplayBanner.classList.remove('hidden');
      });
    } else if (!isPlaying && !audio.paused) {
      audio.pause();
    }

    elements.playPauseBtn.textContent = isPlaying ? '⏸' : '▶';
    updateVinylAnimation(isPlaying);

    if (!state.isSeekingLocally) {
      const displayTime = audio.currentTime > 0 ? audio.currentTime : nowServerSec;
      updateProgressBar(displayTime, duration || currentSong.duration);
    }
  }
}
