/**
 * 浏览器指纹生成模块 (Browser Fingerprinting)
 * 采集 Canvas、WebGL、屏幕分辨率、硬件核心数、系统平台、时区与语言等稳定特征，
 * 并通过 128-bit MurmurHash3 算法生成全局唯一且同一浏览器恒定不变的用户标识 (userId)。
 */

/**
 * 32-bit MurmurHash3 算法
 */
function murmurHash3(key, seed = 0) {
  let remainder = key.length & 3;
  let bytes = key.length - remainder;
  let h1 = seed;
  const c1 = 0xcc9e2d51;
  const c2 = 0x1b873593;
  let i = 0;

  while (i < bytes) {
    let k1 =
      (key.charCodeAt(i) & 0xff) |
      ((key.charCodeAt(++i) & 0xff) << 8) |
      ((key.charCodeAt(++i) & 0xff) << 16) |
      ((key.charCodeAt(++i) & 0xff) << 24);
    ++i;

    k1 = Math.imul(k1, c1);
    k1 = (k1 << 15) | (k1 >>> 17);
    k1 = Math.imul(k1, c2);

    h1 ^= k1;
    h1 = (h1 << 13) | (h1 >>> 19);
    h1 = Math.imul(h1, 5) + 0xe6546b64;
  }

  let k1 = 0;
  switch (remainder) {
    case 3:
      k1 ^= (key.charCodeAt(i + 2) & 0xff) << 16;
    case 2:
      k1 ^= (key.charCodeAt(i + 1) & 0xff) << 8;
    case 1:
      k1 ^= key.charCodeAt(i) & 0xff;
      k1 = Math.imul(k1, c1);
      k1 = (k1 << 15) | (k1 >>> 17);
      k1 = Math.imul(k1, c2);
      h1 ^= k1;
  }

  h1 ^= key.length;
  h1 ^= h1 >>> 16;
  h1 = Math.imul(h1, 0x85ebca6b);
  h1 ^= h1 >>> 13;
  h1 = Math.imul(h1, 0xc2b2ae35);
  h1 ^= h1 >>> 16;

  return h1 >>> 0;
}

/**
 * 生成 128-bit (32 字符十六进制) 高抗碰撞哈希值
 */
export function hash128(str) {
  const h1 = murmurHash3(str, 0).toString(16).padStart(8, '0');
  const h2 = murmurHash3(str, 0x12345678).toString(16).padStart(8, '0');
  const h3 = murmurHash3(str, 0x9abcdef0).toString(16).padStart(8, '0');
  const h4 = murmurHash3(str, 0xdeadbeef).toString(16).padStart(8, '0');
  return h1 + h2 + h3 + h4;
}

/**
 * 1. 采集 Canvas 像素级渲染特征
 * 依赖底层 GPU 渲染管线、抗锯齿算法、系统字体平滑渲染，具有极高的唯一性与同一浏览器恒定性
 */
function getCanvasFingerprint() {
  if (typeof document === 'undefined') return 'node_canvas_n/a';
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 280;
    canvas.height = 60;
    const ctx = canvas.getContext('2d');
    if (!ctx) return 'no_2d_context';

    // 绘制复杂渐变与几何图形
    const gradient = ctx.createLinearGradient(0, 0, canvas.width, 0);
    gradient.addColorStop(0, '#f97316');
    gradient.addColorStop(0.5, '#3b82f6');
    gradient.addColorStop(1, '#8b5cf6');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    // 绘制几何曲线与阴影
    ctx.shadowBlur = 4;
    ctx.shadowColor = 'rgba(0, 0, 0, 0.4)';
    ctx.beginPath();
    ctx.arc(30, 30, 20, 0, Math.PI * 2, true);
    ctx.closePath();
    ctx.fillStyle = 'rgba(255, 255, 255, 0.7)';
    ctx.fill();

    // 绘制带表情符号与多语言字符的字体混合流
    ctx.font = '14pt "Arial", "PingFang SC", "Microsoft YaHei", "Noto Sans", sans-serif';
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#ffffff';
    ctx.fillText('🎧 一起听 ListenTogether 🎶 123', 55, 10);

    ctx.fillStyle = 'rgba(254, 240, 138, 0.85)';
    ctx.fillText('Fingerprint·\uD83D\uDE00·Canvas\uD83C\uDF08', 55, 32);

    return canvas.toDataURL();
  } catch (e) {
    return `canvas_err_${e.message}`;
  }
}

/**
 * 2. 采集 WebGL 硬件与驱动特征
 * 提取未被屏蔽的底层真实显卡供应商与芯片型号 (UNMASKED_RENDERER_WEBGL)
 */
function getWebGLFingerprint() {
  if (typeof document === 'undefined') return 'node_webgl_n/a';
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl') || canvas.getContext('experimental-webgl');
    if (!gl) return 'no_webgl';

    const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
    let vendor = '';
    let renderer = '';
    if (debugInfo) {
      vendor = gl.getParameter(debugInfo.UNMASKED_VENDOR_WEBGL) || '';
      renderer = gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL) || '';
    }

    const maxTextureSize = gl.getParameter(gl.MAX_TEXTURE_SIZE) || 0;
    const maxViewportDims = gl.getParameter(gl.MAX_VIEWPORT_DIMS) || [0, 0];
    const shadingLanguageVersion = gl.getParameter(gl.SHADING_LANGUAGE_VERSION) || '';

    return `${vendor}|${renderer}|${maxTextureSize}|${maxViewportDims[0]}x${maxViewportDims[1]}|${shadingLanguageVersion}`;
  } catch (e) {
    return `webgl_err_${e.message}`;
  }
}

/**
 * 3. 采集屏幕分辨率、物理与逻辑像素比
 */
function getScreenFingerprint() {
  if (typeof window === 'undefined' || typeof screen === 'undefined') {
    return 'node_screen_n/a';
  }
  return [
    screen.width || 0,
    screen.height || 0,
    screen.availWidth || 0,
    screen.availHeight || 0,
    screen.colorDepth || 0,
    screen.pixelDepth || 0,
    window.devicePixelRatio || 1
  ].join('x');
}

/**
 * 4. 采集系统平台、CPU核心数、时区与语言等环境信息
 */
function getEnvironmentFingerprint() {
  if (typeof navigator === 'undefined') return 'node_env_n/a';

  let timeZone = '';
  try {
    timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  } catch (e) {}

  const timeZoneOffset = new Date().getTimezoneOffset();
  const userAgent = navigator.userAgent || '';
  const language = navigator.language || '';
  const languages = Array.isArray(navigator.languages) ? navigator.languages.join(',') : '';
  const hardwareConcurrency = navigator.hardwareConcurrency || 0;
  const deviceMemory = navigator.deviceMemory || 0;
  const platform = navigator.platform || '';
  const maxTouchPoints = navigator.maxTouchPoints || 0;

  return [
    userAgent,
    platform,
    language,
    languages,
    hardwareConcurrency,
    deviceMemory,
    maxTouchPoints,
    timeZone,
    timeZoneOffset
  ].join(';;');
}

/**
 * 获取浏览器完整指纹
 * @returns {{ id: string, hash: string, shortId: string, defaultUsername: string, components: object }}
 */
export function getBrowserFingerprint() {
  const canvas = getCanvasFingerprint();
  const webgl = getWebGLFingerprint();
  const screen = getScreenFingerprint();
  const env = getEnvironmentFingerprint();

  const combinedString = [
    `ENV:${env}`,
    `SCREEN:${screen}`,
    `CANVAS:${canvas}`,
    `WEBGL:${webgl}`
  ].join('###');

  const hash = hash128(combinedString);
  const id = `fp_${hash}`;
  const shortId = hash.slice(0, 8);

  // 基于指纹哈希的确定性默认昵称（保证同一浏览器在未设定个性昵称时恒定显示同一默认听友名）
  const numSeed = (parseInt(shortId, 16) % 9000) + 1000;
  const defaultUsername = `听友_${numSeed}`;

  // 将指纹持久化进本地缓存（作为灾备加速索引）
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('listen_fingerprint_id', id);
      localStorage.setItem('listen_fingerprint_hash', hash);
    }
  } catch (e) {}

  return {
    id,
    hash,
    shortId,
    defaultUsername,
    components: {
      screen,
      webgl: webgl.split('|').slice(0, 2).join(' / '),
      cores: typeof navigator !== 'undefined' ? navigator.hardwareConcurrency : 'N/A'
    }
  };
}

/**
 * 便捷导出：获取确定性用户唯一标识
 */
export function getFingerprintUserId() {
  return getBrowserFingerprint().id;
}

/**
 * 便捷导出：获取确定性默认昵称
 */
export function getFingerprintNickname(hash) {
  const targetHash = hash || getBrowserFingerprint().hash;
  const numSeed = (parseInt(targetHash.slice(0, 8), 16) % 9000) + 1000;
  return `听友_${numSeed}`;
}
