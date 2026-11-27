class ConfigValidationError extends Error {}

// Empty selects the in-process SDK. Never include input in errors (URL userinfo may be a secret).
function normalizeUpstreamUrl(value) {
  const invalid = () => new ConfigValidationError('上游地址须为 HTTPS（本机回环可用 HTTP），且不能包含账号密码、查询参数或片段。');
  if (typeof value !== 'string') throw invalid();
  const text = value.trim();
  if (!text) return '';
  const authority = /^https?:\/\/([^/?#]+)/i.exec(text)?.[1];
  if (!authority || authority.includes('@') || /[\s\\?#\x00-\x1f\x7f]/.test(text)) throw invalid();
  let url;
  try { url = new URL(text); } catch { throw invalid(); }
  const loopback = url.hostname === 'localhost' || url.hostname === '[::1]' || /^127(?:\.\d+){3}$/.test(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) throw invalid();
  return url.href;
}

module.exports = { normalizeUpstreamUrl, ConfigValidationError };
