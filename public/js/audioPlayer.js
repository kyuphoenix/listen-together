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

export function setupAudioPlayer() {
  const audio = elements.audioPlayer;
  audio.volume = parseFloat(elements.volumeSlider.value);

  // 1. 本地平滑推进进度（依赖原生 timeupdate，无需依赖每秒 WebSocket 全量推送）
  audio.addEventListener('timeupdate', () => {
    if (!state.isSeekingLocally && state.roomState && state.roomState.currentSong) {
      updateProgressBar(audio.currentTime, state.roomState.currentSong.duration);
    }
  });

  // 2. 音频加载缓冲就绪：自动按房间锚点时间对齐起播位置（解决客户端加载耗时差异）
  const onMetadataLoaded = () => {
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

  // 3. 直链防盗链/跨域/时效失效容灾降级：自动回退至后端 Partial Content 代理流
  audio.addEventListener('error', (e) => {
    console.warn('[Audio] Playback error encountered on src:', audio.src, audio.error);
    const currentSong = state.roomState?.currentSong;
    if (currentSong && !state.usingStreamProxy) {
      console.log('[Audio] Direct stream failed or blocked, falling back to backend stream proxy for:', currentSong.name);
      state.usingStreamProxy = true;
      const proxyUrl = currentSong.streamUrl || `/api/stream?id=${currentSong.id}&bitrate=${state.roomState?.bitrate || 320000}`;
      audio.src = proxyUrl;
      audio.load();
      if (state.roomState.isPlaying) {
        audio.play().catch(() => elements.autoplayBanner.classList.remove('hidden'));
      }
      showToast('直链加载异常，已自动无缝切换至高可用代理通道', 'info');
    } else if (currentSong && state.usingStreamProxy) {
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
      seconds: targetSeconds,
      username: state.username
    });

    setTimeout(() => {
      state.isSeekingLocally = false;
    }, 600);
  });

  // 音量滑动调节
  elements.volumeSlider.addEventListener('input', (e) => {
    const val = parseFloat(e.target.value);
    elements.audioPlayer.volume = val;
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
  if (!state.roomState) return;

  const { songUid, songId, currentSeconds, anchorSeconds, anchorTimestamp, duration, isPlaying, version } = syncData;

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
