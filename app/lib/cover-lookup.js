'use strict';

/**
 * Lumen · 专辑封面匹配
 * 通过公开检索接口按「歌名 + 歌手 + 专辑」匹配封面，并在主进程内转成 data URL，
 * 渲染层无需面对跨域、防盗链或图片失效问题。
 */

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const SEARCH_TIMEOUT_MS = 6500;
const IMAGE_TIMEOUT_MS = 8000;
const MAX_IMAGE_BYTES = 12 * 1024 * 1024;
const MAX_DOWNLOAD_TRIES = 3;

function clean(value) {
  return String(value == null ? '' : value)
    .replace(/[\u0000-\u001f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeRaw(value) {
  return clean(value)
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[’'`´"]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeBase(value) {
  return normalizeRaw(
    clean(value)
      .replace(/\([^)]*\)|（[^）]*）|\[[^\]]*\]|【[^】]*】/g, ' ')
      .replace(/\b(feat\.?|ft\.?|featuring)\b[\s\S]*$/i, ' ')
      .replace(/\s+-\s+(single|ep)$/i, ' ')
  );
}

function tokenList(value) {
  return normalizeRaw(value)
    .split(' ')
    .filter((token) => token && token.length >= 2 && !['the', 'and', 'feat', 'ft'].includes(token));
}

function textScore(target, candidate) {
  const rawTarget = normalizeRaw(target);
  const rawCandidate = normalizeRaw(candidate);
  if (!rawTarget || !rawCandidate) return 0;
  if (rawTarget === rawCandidate) return 1;

  const baseTarget = normalizeBase(target);
  const baseCandidate = normalizeBase(candidate);
  if (baseTarget && baseTarget === baseCandidate) return 0.88;

  if (rawTarget.length >= 3 && rawCandidate.length >= 3) {
    if (rawCandidate.includes(rawTarget) || rawTarget.includes(rawCandidate)) return 0.72;
  }
  if (baseTarget.length >= 3 && baseCandidate.length >= 3) {
    if (baseCandidate.includes(baseTarget) || baseTarget.includes(baseCandidate)) return 0.64;
  }

  const a = new Set(tokenList(target));
  const b = new Set(tokenList(candidate));
  if (a.size && b.size) {
    let overlap = 0;
    for (const token of a) if (b.has(token)) overlap += 1;
    const ratio = overlap / Math.min(a.size, b.size);
    if (ratio >= 0.75) return 0.55 + 0.15 * ratio;
  }
  return 0;
}

function artistScore(targetArtist, candidateArtists) {
  const target = clean(targetArtist);
  if (!target) return 0.5;

  const candidates = Array.isArray(candidateArtists)
    ? candidateArtists.map(clean).filter(Boolean)
    : [clean(candidateArtists)].filter(Boolean);
  if (!candidates.length) return 0;

  const targetRaw = normalizeRaw(target);
  const targetBase = normalizeBase(target);
  const targetTokens = tokenList(target);
  let best = 0;

  for (const rawCandidate of candidates) {
    // Some providers join multiple singers in one string.
    const parts = rawCandidate.split(/\s*(?:,|，|、|;|；|\/|&|＆|\bfeat\.?\b|\bft\.?\b|\bx\b)\s*/i);
    for (const part of [rawCandidate, ...parts]) {
      const cand = clean(part);
      if (!cand) continue;
      const candRaw = normalizeRaw(cand);
      const candBase = normalizeBase(cand);
      if (!candRaw) continue;
      if (candRaw === targetRaw || (candBase && candBase === targetBase)) {
        best = Math.max(best, 1);
        continue;
      }
      if (
        (candRaw.length >= 2 && targetRaw.includes(candRaw)) ||
        (targetRaw.length >= 2 && candRaw.includes(targetRaw))
      ) {
        best = Math.max(best, 0.9);
        continue;
      }
      const candTokens = tokenList(cand);
      if (targetTokens.length && candTokens.length) {
        let overlap = 0;
        for (const token of targetTokens) if (candTokens.includes(token)) overlap += 1;
        const ratio = overlap / Math.min(targetTokens.length, candTokens.length);
        if (ratio >= 0.5) best = Math.max(best, 0.62 + 0.24 * ratio);
        else if (overlap > 0) best = Math.max(best, 0.55);
      }
    }
  }
  return best;
}

function rankCandidate(track, candidate) {
  const title = textScore(track.title, candidate.title);
  const artist = artistScore(track.artist, candidate.artists);
  const album = track.album && candidate.album ? textScore(track.album, candidate.album) : 0;

  const qualified =
    title >= 0.64 &&
    (clean(track.artist) ? artist >= 0.75 : title >= 0.72);

  if (!qualified) return null;

  const score = title * 0.56 + artist * 0.34 + album * 0.1;
  return {
    ...candidate,
    score: Number(score.toFixed(4)),
    titleScore: Number(title.toFixed(4)),
    artistScore: Number(artist.toFixed(4)),
    albumScore: Number(album.toFixed(4)),
  };
}

function rankCandidates(track, candidates) {
  const settings = { qq: 0.03, itunes: 0.02, netease: 0.01 };
  return candidates
    .map((candidate) => rankCandidate(track, candidate))
    .filter(Boolean)
    .sort((a, b) => {
      const delta = b.score - a.score;
      if (Math.abs(delta) > 0.0005) return delta;
      return (settings[b.provider] || 0) - (settings[a.provider] || 0);
    });
}

async function fetchText(url, headers) {
  const response = await fetch(url, {
    headers: {
      'User-Agent': USER_AGENT,
      Accept: 'application/json,text/plain,*/*',
      ...headers,
    },
    signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error('HTTP ' + response.status);
  return response.text();
}

async function fetchJson(url, headers) {
  const text = await fetchText(url, headers);
  return JSON.parse(text);
}

function searchQuery(track) {
  return clean([track.title, track.artist].filter(Boolean).join(' '));
}

async function searchQQ(track) {
  const url =
    'https://c.y.qq.com/soso/fcgi-bin/client_search_cp?w=' +
    encodeURIComponent(searchQuery(track)) +
    '&format=json&n=8&p=1';
  const json = await fetchJson(url, { Referer: 'https://y.qq.com/' });
  const list = json && json.data && json.data.song && json.data.song.list;
  if (!Array.isArray(list)) return [];
  return list
    .map((song) => {
      const albumMid = clean(song.albummid);
      if (!albumMid) return null;
      const singers = Array.isArray(song.singer) ? song.singer.map((singer) => clean(singer && singer.name)) : [];
      return {
        provider: 'qq',
        title: clean(song.songname),
        artists: singers.filter(Boolean),
        album: clean(song.albumname),
        url: 'https://y.gtimg.cn/music/photo_new/T002R500x500M000' + albumMid + '.jpg',
        referer: 'https://y.qq.com/',
      };
    })
    .filter(Boolean);
}

async function searchItunes(track) {
  const url =
    'https://itunes.apple.com/search?term=' +
    encodeURIComponent(searchQuery(track)) +
    '&media=music&entity=song&limit=8';
  const json = await fetchJson(url, {});
  const list = json && json.results;
  if (!Array.isArray(list)) return [];
  return list
    .map((item) => {
      const art = clean(item.artworkUrl100 || item.artworkUrl60 || item.artworkUrl30);
      if (!art) return null;
      return {
        provider: 'itunes',
        title: clean(item.trackName),
        artists: [clean(item.artistName)].filter(Boolean),
        album: clean(item.collectionName),
        url: art.replace(/\/\d+x\d+(bb)?\.(jpg|png)$/i, '/600x600$1.$2').replace('/100x100bb.', '/600x600bb.'),
      };
    })
    .filter(Boolean);
}

async function searchNetease(track) {
  const url =
    'https://music.163.com/api/search/get?s=' +
    encodeURIComponent(searchQuery(track)) +
    '&type=1&limit=6';
  const json = await fetchJson(url, { Referer: 'https://music.163.com/' });
  const list = json && json.result && json.result.songs;
  if (!Array.isArray(list)) return [];

  const prelim = list
    .map((song) => {
      const artists = Array.isArray(song.artists) ? song.artists.map((a) => clean(a && a.name)) : [];
      return {
        provider: 'netease',
        id: song.id,
        title: clean(song.name),
        artists: artists.filter(Boolean),
        album: clean(song.album && song.album.name),
        url: null,
      };
    })
    .map((song) => rankCandidate(track, song))
    .filter(Boolean)
    .slice(0, 2);

  const enriched = await Promise.all(
    prelim.map(async (song) => {
      try {
        const detailUrl =
          'https://music.163.com/api/song/detail/?id=' +
          encodeURIComponent(song.id) +
          '&ids=' +
          encodeURIComponent('[' + song.id + ']');
        const detail = await fetchJson(detailUrl, { Referer: 'https://music.163.com/' });
        const pic = clean(detail && detail.songs && detail.songs[0] && detail.songs[0].album && detail.songs[0].album.picUrl);
        if (!pic) return null;
        return { ...song, url: pic + (pic.includes('?') ? '&' : '?') + 'param=600y600', referer: 'https://music.163.com/' };
      } catch (error) {
        return null;
      }
    })
  );
  return enriched.filter(Boolean);
}

function sniffImageMime(buffer, fallback) {
  if (!buffer || buffer.length < 8) return null;
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg';
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) return 'image/png';
  if (buffer.slice(0, 4).toString('ascii') === 'RIFF' && buffer.slice(8, 12).toString('ascii') === 'WEBP') {
    return 'image/webp';
  }
  if (buffer.slice(0, 6).toString('ascii').startsWith('GIF8')) return 'image/gif';
  const type = String(fallback || '').split(';')[0].trim().toLowerCase();
  return type.startsWith('image/') ? type : null;
}

async function downloadCover(candidate) {
  const response = await fetch(candidate.url, {
    headers: {
      'User-Agent': USER_AGENT,
      Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
      ...(candidate.referer ? { Referer: candidate.referer } : {}),
    },
    signal: AbortSignal.timeout(IMAGE_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error('HTTP ' + response.status);
  const buffer = Buffer.from(await response.arrayBuffer());
  if (!buffer.length || buffer.length > MAX_IMAGE_BYTES) throw new Error('invalid image size');
  const mime = sniffImageMime(buffer, response.headers.get('content-type'));
  if (!mime) throw new Error('not an image');
  return {
    dataUrl: 'data:' + mime + ';base64,' + buffer.toString('base64'),
    bytes: buffer.length,
  };
}

async function tryDownloadCandidates(candidates, log) {
  for (const candidate of candidates.slice(0, MAX_DOWNLOAD_TRIES)) {
    try {
      const download = await downloadCover(candidate);
      if (log) {
        log(
          'cover hit: ' +
            candidate.provider +
            ' / ' +
            candidate.title +
            ' — ' +
            candidate.artists.join(', ') +
            ' (' +
            download.bytes +
            ' bytes)'
        );
      }
      return {
        dataUrl: download.dataUrl,
        provider: candidate.provider,
        title: candidate.title,
        artist: candidate.artists.join(', '),
        album: candidate.album || '',
        score: candidate.score,
      };
    } catch (error) {
      if (log) log('cover download failed: ' + candidate.provider + ' — ' + error.message);
    }
  }
  return null;
}

/**
 * @param {{title?: string, artist?: string, album?: string}} track
 * @param {(message: string) => void} [log]
 * @returns {Promise<null | {dataUrl: string, provider: string, title: string, artist: string, album: string, score: number}>}
 */
async function lookupCover(track, log) {
  const safeTrack = {
    title: clean(track && track.title),
    artist: clean(track && track.artist),
    album: clean(track && track.album),
  };
  if (!safeTrack.title) return null;

  const errors = [];
  const primary = await Promise.allSettled([searchQQ(safeTrack), searchItunes(safeTrack)]);
  const primaryCandidates = [];
  primary.forEach((result) => {
    if (result.status === 'fulfilled') primaryCandidates.push(...result.value);
    else errors.push(result.reason && result.reason.message ? result.reason.message : String(result.reason));
  });

  const rankedPrimary = rankCandidates(safeTrack, primaryCandidates);
  const fromPrimary = await tryDownloadCandidates(rankedPrimary, log);
  if (fromPrimary) return fromPrimary;

  // 网易云作为补充：对中文/华语曲目的命中率更高，需要二次请求详情才能拿到封面地址。
  try {
    const netease = await searchNetease(safeTrack);
    const fromNetease = await tryDownloadCandidates(rankCandidates(safeTrack, netease), log);
    if (fromNetease) return fromNetease;
  } catch (error) {
    errors.push(error && error.message ? error.message : String(error));
  }

  if (log && errors.length) log('cover lookup miss: ' + safeTrack.title + ' — ' + errors.slice(0, 2).join(' | '));
  return null;
}

module.exports = {
  lookupCover,
  rankCandidates,
  rankCandidate,
  textScore,
  artistScore,
  normalizeBase,
  normalizeRaw,
};
