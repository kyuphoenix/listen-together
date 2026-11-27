// 解析用户粘贴的网易云歌单/专辑 ID 或分享链接。
// 只接受网易云网页版主机和纯数字 ID；短链、第三方跳转一律不跟随。
const NET_EASE_HOSTS = new Set(['music.163.com', 'y.music.163.com']);

class ImportInputError extends Error {}

function reject(message) {
  throw new ImportInputError(message);
}

function validId(value) {
  if (typeof value !== 'string' || !/^[1-9]\d{0,17}$/.test(value)) return '';
  return Number.isSafeInteger(Number(value)) ? value : '';
}

// 分享文案里的路径片段：/album?id=…、/#/song?id=…、/#/playlist?id=…、/discover/toplist?id=…
function kindFromPath(pathname) {
  if (/album/i.test(pathname)) return 'album';
  if (/\/song/i.test(pathname) || /^song/i.test(pathname)) return 'song';
  if (/playlist|toplist|love/i.test(pathname)) return 'playlist';
  return '';
}

const kinds = ['playlist', 'album', 'song'];

function parseImportInput(input, kind) {
  if (typeof input !== 'string') reject('请输入歌单、专辑或歌曲的 ID 或链接');
  const text = input.trim();
  if (!text) reject('请输入歌单、专辑或歌曲的 ID 或链接');
  if (text.length > 500) reject('输入内容过长，请只粘贴网易云链接');

  const bare = validId(text);
  if (bare) {
    if (!kinds.includes(kind)) reject('请先选择导入方式');
    return { kind, id: bare };
  }

  // 网易云 App 的分享文案把链接夹在说明文字里。
  const matched = text.match(/https?:\/\/[^\s"'<>，。、）)]+/i);
  if (!matched) reject('没有识别到链接，请粘贴网易云网页版的歌单、专辑或歌曲链接');

  let url;
  try { url = new URL(matched[0]); } catch { reject('链接格式不正确'); }
  if (!['http:', 'https:'].includes(url.protocol)) reject('只支持 http/https 链接');
  if (url.username || url.password) reject('链接格式不正确');
  if (!NET_EASE_HOSTS.has(url.hostname.toLowerCase().replace(/\.$/, ''))) {
    reject('只支持 music.163.com 的歌单、专辑或歌曲链接（暂不支持短链）');
  }

  const hash = url.hash.startsWith('#') ? url.hash.slice(1) : '';
  const split = hash.indexOf('?');
  const hashPath = split >= 0 ? hash.slice(0, split) : hash;
  const hashQuery = split >= 0 ? hash.slice(split + 1) : '';
  const fromQuery = [new URLSearchParams(url.search), new URLSearchParams(hashQuery)]
    .map(params => validId(params.get('id') || ''))
    .find(Boolean);
  if (!fromQuery) reject('链接里没有有效的歌单、专辑或歌曲 ID');

  const detected = kindFromPath(hashPath) || kindFromPath(url.pathname);
  if (!detected && !kinds.includes(kind)) {
    reject('无法判断这是歌单、专辑还是歌曲，请先选择导入方式');
  }
  return { kind: detected || kind, id: fromQuery };
}

module.exports = { parseImportInput, ImportInputError };
