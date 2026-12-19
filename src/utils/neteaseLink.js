/**
 * 识别搜索框里输入的网易云 ID / 分享链接。
 *
 * 支持：
 * - 纯数字：478686600（视为歌曲 ID）
 * - https://music.163.com/song?id=478686600
 * - https://music.163.com/#/song?id=478686600&userid=1
 * - https://y.music.163.com/m/song?id=478686600
 * - https://music.163.com/song/478686600/
 * - 带有其他文字的分享文本，例如「分享xxx的单曲《yyy》: https://...song?id=...」
 * - 歌单 / 专辑 / 歌手 / MV 链接
 *
 * @param {string} input
 * @returns {{ type: 'song'|'playlist'|'album'|'artist'|'mv', id: number, fromLink: boolean } | null}
 */
export function parseNeteaseInput(input) {
  const text = String(input ?? '').trim();
  if (!text) return null;

  if (/^\d{1,15}$/.test(text)) {
    return { type: 'song', id: Number(text), fromLink: false };
  }

  if (!/163\.com|163cn\.tv/i.test(text)) return null;

  const match = text.match(
    /\/(song|playlist|album|artist|mv)(?:\?(?:[^\s#]*?&)?id=|\/)(\d+)/i
  );
  if (!match) return null;
  return {
    type: match[1].toLowerCase(),
    id: Number(match[2]),
    fromLink: true,
  };
}

/** 搜索关键字是否是纯数字（可能是歌曲 ID） */
export function isPossibleSongId(keywords) {
  return /^\d{1,15}$/.test(String(keywords ?? '').trim());
}
