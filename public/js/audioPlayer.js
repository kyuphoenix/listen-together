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
import { syncLyricsTime, startLyricsRaf, stopLyricsRaf } from './lyrics.js';
import { initEqualizerAudioChain, resumeEqualizerContext, setupEqualizerUI } from './equalizer.js';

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
  if (!song || !state.socket || !state.currentRoomId) return;
  const targetUrl = failedUrl || song.url || '';
  const key = `${song.uid}|${targetUrl}`;
  if (targetUrl && state.failedUrls.has(key)) return;
  if (targetUrl) state.failedUrls.add(key);
  const attempts = state.refreshAttempts.get(song.uid) || 0;
  if (attempts >= MAX_URL_REFRESH_PER_SONG) return;
  state.refreshAttempts.set(song.uid, attempts + 1);
  state.socket.emit('refresh_song_url', { roomId: state.currentRoomId, songUid: song.uid }, (res) => {
    if (res && res.success && res.url) {
      applyRefreshedSongUrl({ songUid: song.uid, url: res.url });
    }
  });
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
  let targetUrl = next.url;
  if (typeof window !== 'undefined' && window.location?.protocol === 'https:' && typeof targetUrl === 'string' && targetUrl.startsWith('http://')) {
    targetUrl = targetUrl.replace(/^http:\/\//i, 'https://');
  }
  audio.src = targetUrl;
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

// 服务端重新解析后的直链：换源并从当前客户端时钟锚点平滑继续播放。
export function applyRefreshedSongUrl({ songUid, url } = {}) {
  const room = state.roomState;
  const song = room?.currentSong;
  if (!song || song.uid !== songUid || typeof url !== 'string' || !url) return;
  const previous = song.url;
  song.url = url;
  // 若新直链已在失败黑名单中且已经在用代理通道，则不来回重试
  if (state.failedUrls.has(`${song.uid}|${url}`) && state.usingStreamProxy) return;

  const audio = elements.audioPlayer;
  state.usingStreamProxy = false;

  // 根据当前客户端时钟精确计算目标起播秒数（若本曲尚未出声且处于第0秒起播锁定，则依然从0秒开始）
  if (state.startedFromZeroLock && audio.currentTime < 0.5) {
    state.pendingSeekTime = 0;
  } else {
    const now = getEstimatedServerTime();
    const anchor = state.anchorTimestamp || now;
    const elapsed = Math.max(0, (now - anchor) / 1000);
    const targetSeconds = (state.anchorSeconds || 0) + elapsed;
    const songDuration = song.duration || Infinity;
    const boundedTarget = Math.min(targetSeconds, songDuration);
    state.pendingSeekTime = boundedTarget;
  }

  audio.src = url;
  audio.load();
  if (room.isPlaying) {
    audio.play().catch(() => {});
  }
  // 静默向服务器交换与换源，不弹窗打扰用户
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
  setupEqualizerUI(audio);

  // 默认进入房间尝试自动播放，并全局监听任意首次用户操作无感解锁音频
  state.audioUnlocked = true;
  const autoUnlock = () => {
    unlockAudio();
  };
  window.addEventListener('pointerdown', autoUnlock, { once: true, passive: true });
  window.addEventListener('keydown', autoUnlock, { once: true, passive: true });

  // 1. 本地平滑推进进度（依赖原生 timeupdate，无需依赖每秒 WebSocket 全量推送）
  audio.addEventListener('timeupdate', () => {
    if (!state.isSeekingLocally && !state.isDraggingProgress && state.roomState && state.roomState.currentSong) {
      updateProgressBar(audio.currentTime, state.roomState.currentSong.duration);
    }
  });

  audio.addEventListener('play', () => {
    resumeEqualizerContext();
    startContinuousClock();
    startLyricsRaf();
  });
  audio.addEventListener('pause', () => {
    if (!state.roomState?.isPlaying) {
      stopContinuousClock();
      stopLyricsRaf();
    }
  });

  // 客户端音频缓冲就绪握手上报（方案2：彻底消除 Hi-Res 大文件缓冲延迟导致跳过前奏的缺陷）
  const checkAndReportBufferReady = () => {
    const room = state.roomState;
    const currentSong = room?.currentSong;
    if (!room || !room.isPlaying || !currentSong || !audio || audio.dataset.uid !== currentSong.uid) return;
    if (audio.readyState < 2) return;
    if (state.bufferedReadySongUid === currentSong.uid) return;

    state.bufferedReadySongUid = currentSong.uid;
    if (state.socket && state.currentRoomId) {
      state.socket.emit('media_buffer_ready', {
        roomId: state.currentRoomId,
        songUid: currentSong.uid
      });
    }
  };

  // 2. 音频加载缓冲就绪：自动按房间锚点时间对齐起播位置（解决客户端加载耗时差异）
  const onMetadataLoaded = () => {
    reportMissingDuration();
    checkAndReportBufferReady();
    if (state.pendingSeekTime > 0) {
      try {
        audio.currentTime = state.pendingSeekTime;
      } catch (e) {}
      state.pendingSeekTime = 0;
    }
    if (state.roomState && state.roomState.isPlaying) {
      const now = getEstimatedServerTime();
      const anchor = state.anchorTimestamp || now;
      if (now < anchor) {
        // 仍处于切歌未来锚点缓冲等待期，保持在 0 秒等待起播，避免跳过前几秒
        try {
          audio.currentTime = 0;
        } catch (e) {}
        updateProgressBar(0, state.roomState.currentSong?.duration || audio.duration);
        return;
      }
      const elapsed = Math.max(0, (now - anchor) / 1000);
      const targetSeconds = (state.anchorSeconds || 0) + elapsed;
      const songDuration = state.roomState.currentSong?.duration || audio.duration || Infinity;
      const boundedTarget = Math.min(targetSeconds, songDuration);

      // 除了首次加入房间或管理员手动拉进度条之外，所有切歌/自动连播都必须严格从第 0 秒开始播放
      const effectiveTarget = state.startedFromZeroLock ? 0 : boundedTarget;

      if (effectiveTarget > 0.3 && Math.abs(audio.currentTime - effectiveTarget) > 0.3) {
        console.log(`[Audio] Buffer ready, aligning to room anchor playhead: ${effectiveTarget.toFixed(2)}s`);
        try {
          audio.currentTime = effectiveTarget;
        } catch (e) {
          console.warn('[Audio] Failed to set currentTime on buffer ready:', e);
        }
      }

      // 缓冲就绪且锚点等待已到达时，若音频仍处于暂停状态，确保自动触发起播
      if (audio.paused && state.audioUnlocked) {
        audio.play().then(() => {
          updateVinylAnimation(true);
        }).catch(err => {
          console.warn('[Audio] Buffer ready playback blocked:', err);
        });
      }
    }
  };
  audio.addEventListener('loadedmetadata', onMetadataLoaded);
  audio.addEventListener('canplay', onMetadataLoaded);
  audio.addEventListener('canplaythrough', checkAndReportBufferReady);

  // 3. 直链防盗链/跨域/时效失效容灾降级：静默向服务端请求交换新直链，
  //    同时客户端时钟保持持续推进，并可回退至代理流无缝过渡
  audio.addEventListener('error', (e) => {
    console.warn('[Audio] Playback error encountered on src:', audio.src, audio.error);
    const currentSong = state.roomState?.currentSong;
    if (!currentSong) return;
    const failedSrc = audio.currentSrc || audio.src || '';
    
    // 静默向服务端请求交换新直链
    reportBrokenUrl(currentSong, failedSrc || currentSong.url);

    if (!state.usingStreamProxy) {
      console.log('[Audio] Direct stream failed or blocked, falling back to backend stream proxy for:', currentSong.name);
      state.usingStreamProxy = true;
      const level = state.roomState?.level || (state.roomState?.bitrate >= 1999000 ? 'hires' : (state.roomState?.bitrate > 320000 ? 'lossless' : (state.roomState?.bitrate > 128000 ? 'exhigh' : 'standard')));
      const proxyUrl = currentSong.streamUrl || `/api/stream?id=${currentSong.id}&level=${level}&br=${state.roomState?.bitrate || 320000}`;
      
      if (state.startedFromZeroLock && audio.currentTime < 0.5) {
        state.pendingSeekTime = 0;
      } else {
        const now = getEstimatedServerTime();
        const elapsed = Math.max(0, (now - (state.anchorTimestamp || now)) / 1000);
        const targetSeconds = Math.min((state.anchorSeconds || 0) + elapsed, currentSong.duration || Infinity);
        state.pendingSeekTime = targetSeconds;
      }

      audio.src = proxyUrl;
      audio.load();
      if (state.roomState.isPlaying) {
        audio.play().catch(() => {});
      }
      // 静默切换，不使用 showToast 扰民
    }
  });

  // 4. 进度条前端平滑拖动与松开通知（鉴权：仅房主与管理员可调整播放进度）
  let isDraggingProgress = false;
  let dragTargetSeconds = 0;

  function calculateProgressSeconds(e) {
    if (!elements.progressBarBg || !state.roomState?.currentSong) return 0;
    const rect = elements.progressBarBg.getBoundingClientRect();
    if (rect.width <= 0) return 0;
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const duration = state.roomState.currentSong.duration || 0;
    return Math.round(ratio * duration);
  }

  function handleProgressPointerDown(e) {
    if (!state.roomState || !state.roomState.currentSong) return;

    if (state.myRole !== 'owner' && state.myRole !== 'admin') {
      return showToast('权限不足：仅房主和管理员可以调整播放进度', 'info');
    }

    if (e.button !== undefined && e.button !== 0) return;

    isDraggingProgress = true;
    state.isDraggingProgress = true;
    state.isSeekingLocally = true;
    elements.progressBarBg.classList.add('seeking');

    try {
      elements.progressBarBg.setPointerCapture(e.pointerId);
    } catch {}

    dragTargetSeconds = calculateProgressSeconds(e);
    const duration = state.roomState.currentSong.duration || 0;
    updateProgressBar(dragTargetSeconds, duration);
  }

  function handleProgressPointerMove(e) {
    if (!isDraggingProgress || !state.roomState?.currentSong) return;

    dragTargetSeconds = calculateProgressSeconds(e);
    const duration = state.roomState.currentSong.duration || 0;
    // 拖动过程中仅在前端实时更新进度条与时间文本，绝不向后端发送通知，避免重复上报中间位置
    updateProgressBar(dragTargetSeconds, duration);
  }

  function handleProgressPointerUp(e) {
    if (!isDraggingProgress) return;
    isDraggingProgress = false;
    state.isDraggingProgress = false;
    elements.progressBarBg.classList.remove('seeking');

    try {
      if (elements.progressBarBg.hasPointerCapture(e.pointerId)) {
        elements.progressBarBg.releasePointerCapture(e.pointerId);
      }
    } catch {}

    if (!state.roomState || !state.roomState.currentSong) {
      state.isSeekingLocally = false;
      return;
    }

    if (state.myRole !== 'owner' && state.myRole !== 'admin') {
      state.isSeekingLocally = false;
      return;
    }

    // 只有在鼠标松开之后，才计算最终目标位置并向后端发送 seek_playback 广播通知
    const duration = state.roomState.currentSong.duration || 0;
    const finalSeconds = Math.max(0, Math.min(dragTargetSeconds, duration));

    state.lastSeekTimestamp = Date.now();
    state.anchorSeconds = finalSeconds;
    state.anchorTimestamp = Date.now();

    if (elements.audioPlayer) {
      try {
        elements.audioPlayer.currentTime = finalSeconds;
      } catch {}
    }

    state.socket.emit('seek_playback', {
      roomId: state.currentRoomId,
      seconds: finalSeconds
    });

    setTimeout(() => {
      state.isSeekingLocally = false;
    }, 800);
  }

  function handleProgressPointerCancel(e) {
    if (!isDraggingProgress) return;
    isDraggingProgress = false;
    state.isDraggingProgress = false;
    elements.progressBarBg.classList.remove('seeking');

    try {
      if (elements.progressBarBg.hasPointerCapture(e.pointerId)) {
        elements.progressBarBg.releasePointerCapture(e.pointerId);
      }
    } catch {}

    state.isSeekingLocally = false;
  }

  elements.progressBarBg.addEventListener('pointerdown', handleProgressPointerDown);
  elements.progressBarBg.addEventListener('pointermove', handleProgressPointerMove);
  elements.progressBarBg.addEventListener('pointerup', handleProgressPointerUp);
  elements.progressBarBg.addEventListener('pointercancel', handleProgressPointerCancel);

  // 阻止 click 事件造成重复触发
  elements.progressBarBg.addEventListener('click', (e) => {
    e.preventDefault();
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

  elements.enableAudioBtn?.addEventListener('click', () => {
    unlockAudio();
    if (state.roomState && state.roomState.isPlaying) {
      elements.audioPlayer.play().catch(() => {});
    }
  });
}

export function getEstimatedServerTime() {
  return Date.now() - (state.serverTimeOffset || 0);
}

/**
 * 调度未来起播或立即起播音频（支持切歌预留缓冲期未来锚点倒计时）
 */
export function schedulePlaybackStart(targetTimestamp, expectedSongUid) {
  if (state.scheduledPlayTimer) {
    clearTimeout(state.scheduledPlayTimer);
    state.scheduledPlayTimer = null;
  }

  const audio = elements.audioPlayer;
  const now = getEstimatedServerTime();
  const waitMs = targetTimestamp ? (targetTimestamp - now) : 0;

  const triggerPlay = () => {
    const room = state.roomState;
    if (room && room.isPlaying && (!expectedSongUid || room.currentSong?.uid === expectedSongUid)) {
      if (state.audioUnlocked) {
        audio.play().then(() => {
          updateVinylAnimation(true);
        }).catch(err => {
          console.warn('[Audio] Scheduled playback blocked by browser policy:', err);
          // 浏览器策略拦截保护：全局监听下一次用户交互立即解冻音频
          const unblockOnGesture = () => {
            if (state.roomState?.isPlaying && audio.paused) {
              audio.play().then(() => updateVinylAnimation(true)).catch(() => {});
            }
          };
          window.addEventListener('pointerdown', unblockOnGesture, { once: true, capture: true });
          window.addEventListener('keydown', unblockOnGesture, { once: true, capture: true });
        });
      }
    }
  };

  if (waitMs > 50) {
    // 处于未来锚点缓冲等待窗口：立即暂停音频并保持 currentTime=0，彻底避免缓冲期漏出前奏声音！
    try {
      audio.pause();
      audio.currentTime = 0;
    } catch (e) {}
    updateVinylAnimation(false);

    state.scheduledPlayTimer = setTimeout(() => {
      state.scheduledPlayTimer = null;
      triggerPlay();
    }, waitMs);
  } else {
    // 锚点时间已到达：立即起播
    triggerPlay();
  }
}

export function unlockAudio() {
  state.audioUnlocked = true;
  resumeEqualizerContext();
  const audio = elements.audioPlayer;
  if (audio && audio.src && state.roomState && state.roomState.isPlaying && audio.paused) {
    const now = getEstimatedServerTime();
    if (now >= (state.anchorTimestamp || now)) {
      audio.play().then(() => {
        updateVinylAnimation(true);
      }).catch(() => {});
    } else {
      schedulePlaybackStart(state.anchorTimestamp, state.roomState.currentSong?.uid);
    }
  }
}

/**
 * 客户端持续时钟推进器（确保在直链失效换源、网络缓冲、后台静音等各种状态下，时钟永不停歇）
 */
let continuousClockTimer = null;

export function startContinuousClock() {
  if (continuousClockTimer) return;
  const tick = () => {
    if (state.roomState && state.roomState.isPlaying && state.roomState.currentSong) {
      if (!state.isSeekingLocally && !state.isDraggingProgress) {
        const now = getEstimatedServerTime();
        const isLeadIn = now < (state.anchorTimestamp || now);
        if (!isLeadIn) {
          const nowServerSec = state.anchorSeconds + Math.max(0, (now - state.anchorTimestamp) / 1000);
          const duration = state.roomState.currentSong.duration || elements.audioPlayer?.duration || 0;
          const bounded = duration > 0 ? Math.min(nowServerSec, duration) : nowServerSec;

          const audio = elements.audioPlayer;
          // 若原生 audio 正常播放且未暂停未缓冲，采用 audio.currentTime 避免视觉抖动；
          // 若正在换源缓冲、网络加载或暂停，客户端时钟继续平滑推进，绝不停止！
          const isAudioPlayingNormally = audio && !audio.paused && !audio.seeking && audio.readyState >= 2;
          const displaySec = isAudioPlayingNormally && Math.abs(audio.currentTime - bounded) < 1.5
            ? audio.currentTime
            : bounded;

          updateProgressBar(displaySec, duration);
        }
      }
    }
    continuousClockTimer = requestAnimationFrame(tick);
  };
  continuousClockTimer = requestAnimationFrame(tick);
}

export function stopContinuousClock() {
  if (continuousClockTimer) {
    cancelAnimationFrame(continuousClockTimer);
    continuousClockTimer = null;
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
  syncLyricsTime(currentSec);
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
  const sTime = syncData.serverTime || syncData.timestamp;
  if (sTime) {
    state.serverTimeOffset = Date.now() - sTime;
  }

  const audio = elements.audioPlayer;
  const currentSong = state.roomState.currentSong;

  if (currentSong && currentSong.uid === songUid) {
    const isReady = audio.readyState >= 2;
    const isNotSeeking = !audio.seeking && !state.isSeekingLocally;
    const seekCooldown = Date.now() - state.lastSeekTimestamp > 2500;

    const now = getEstimatedServerTime();
    const isLeadIn = isPlaying && now < state.anchorTimestamp;

    if (isLeadIn) {
      // 处于未来锚点缓冲等待窗口（含切歌/单曲循环）：保持 currentTime=0，等待倒计时触发起播
      if (anchorSeconds === 0) {
        state.startedFromZeroLock = true;
        state.pendingSeekTime = 0;
      }
      updateProgressBar(0, duration || currentSong.duration);
      updateVinylAnimation(false);
      elements.playPauseBtn.textContent = '⏸';
      // 若当前已有针对本曲的起播定时器，避免重复 pause() 打断已建立的加载流程
      if (!state.scheduledPlayTimer) {
        try {
          audio.pause();
          audio.currentTime = 0;
        } catch (e) {}
        schedulePlaybackStart(state.anchorTimestamp, currentSong.uid);
      }
      return;
    }

    // 管理员手动拉进度条：解除第 0 秒起播锁定，立即对齐到目标位置
    if (syncData.isSeek) {
      state.startedFromZeroLock = false;
    }

    // 计算当前服务端理论锚点播放进度
    const nowServerSec = isPlaying
      ? state.anchorSeconds + Math.max(0, (now - state.anchorTimestamp) / 1000)
      : state.anchorSeconds;

    if (isReady && isNotSeeking && (syncData.isSeek || (seekCooldown && !state.startedFromZeroLock))) {
      const localTime = audio.currentTime;
      const drift = Math.abs(localTime - nowServerSec);

      // 容差窗口设为 1.8 秒：在容差内本地音频自然平滑推进，超出才对齐（仅首次进房或管理员 Seek 触发）
      if (syncData.isSeek || drift > 1.8) {
        console.log(`[Audio] Correcting drift: local=${localTime.toFixed(2)}s, anchorTarget=${nowServerSec.toFixed(2)}s, drift=${drift.toFixed(2)}s`);
        audio.currentTime = Math.min(nowServerSec, audio.duration || nowServerSec);
      }
    }

    // 播放/暂停状态对齐
    if (isPlaying) {
      startContinuousClock();
      if (audio.paused && state.audioUnlocked) {
        audio.play().catch(err => {
          console.warn('[Audio] Autoplay blocked:', err);
        });
      }
    } else {
      stopContinuousClock();
      if (!audio.paused) {
        audio.pause();
      }
    }

    elements.playPauseBtn.textContent = isPlaying ? '⏸' : '▶';
    updateVinylAnimation(isPlaying);

    if (!state.isSeekingLocally && !state.isDraggingProgress) {
      const displayTime = audio.currentTime > 0 ? audio.currentTime : nowServerSec;
      updateProgressBar(displayTime, duration || currentSong.duration);
    }
  }
}
