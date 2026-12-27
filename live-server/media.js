// ffmpeg settings and playlists for live classes.
//
// A class is made of TAKES. A take is one unbroken stream from the teacher. When the internet drops or the
// teacher reloads the page, the next take begins, and the students' player simply goes on.
//   work/<class>/720p/t1.m3u8, t1_0.ts, t1_1.ts ...   work/<class>/720p/t2.m3u8 ...
import fs from 'node:fs/promises';
import path from 'node:path';

export const SEGMENT_SECONDS = 2;
const WINDOW = 150;                      // the last 5 minutes stay in the playlist, so students can go back a little

// Low bitrates on purpose: slides and a face need little, and every student costs this much traffic.
export const QUALITIES = [
  { name: '720p', width: 1280, height: 720, bitrate: 1200, audio: 96, codecs: 'avc1.4d401f,mp4a.40.2' },
  { name: '360p', width: 640, height: 360, bitrate: 400, audio: 64, codecs: 'avc1.4d401e,mp4a.40.2' },
];

export function ffmpegArgs(input, dir, take) {
  const fit = (q) => `scale=${q.width}:${q.height}:force_original_aspect_ratio=decrease:flags=fast_bilinear,pad=${q.width}:${q.height}:(ow-iw)/2:(oh-ih)/2,setsar=1`;
  // Always the same size: all takes must fit together in one recording
  const args = ['-hide_banner', '-loglevel', 'error', '-analyzeduration', '2M', '-probesize', '2M', ...input,
    '-filter_complex', `[0:v]fps=30,split=${QUALITIES.length}${QUALITIES.map((_, i) => `[a${i}]`).join('')};${QUALITIES.map((q, i) => `[a${i}]${fit(q)}[v${i}]`).join(';')}`];
  QUALITIES.forEach((_, i) => args.push('-map', `[v${i}]`, '-map', '0:a:0'));
  args.push('-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'zerolatency', '-profile:v', 'main', '-pix_fmt', 'yuv420p',
    '-g', '60', '-keyint_min', '60', '-sc_threshold', '0', '-c:a', 'aac', '-ac', '2', '-ar', '44100', '-af', 'aresample=async=1000');
  QUALITIES.forEach((q, i) => args.push(`-b:v:${i}`, `${q.bitrate}k`, `-maxrate:v:${i}`, `${q.bitrate * 1.25}k`, `-bufsize:v:${i}`, `${q.bitrate * 2}k`, `-b:a:${i}`, `${q.audio}k`));
  args.push('-f', 'hls', '-hls_time', String(SEGMENT_SECONDS), '-hls_list_size', '0', '-hls_flags', 'independent_segments+temp_file',
    '-hls_segment_filename', `${dir}/%v/t${take}_%d.ts`,
    '-var_stream_map', QUALITIES.map((q, i) => `v:${i},a:${i},name:${q.name}`).join(' '), `${dir}/%v/t${take}.m3u8`);
  return args;
}

// ---------- What is on the disk ----------
const takeOf = (file) => Number(/^t(\d+)\.m3u8$/.exec(file)?.[1] ?? 0);
export async function takesIn(dir, quality) {
  const files = await fs.readdir(path.join(dir, quality)).catch(() => []);
  return files.map(takeOf).filter(Boolean).sort((a, b) => a - b);
}

// → [{ take, name, seconds }], oldest first
export async function segmentsOf(dir, quality) {
  const all = [];
  for (const take of await takesIn(dir, quality)) {
    const text = await fs.readFile(path.join(dir, quality, `t${take}.m3u8`), 'utf8').catch(() => '');
    for (const m of text.matchAll(/#EXTINF:([\d.]+),[^\n]*\n([^#\n]+)/g)) all.push({ take, seconds: Number(m[1]), name: path.basename(m[2].trim()) });
  }
  return all;
}

export function livePlaylist(segments) {
  const from = Math.max(0, segments.length - WINDOW);
  // How many jumps between takes have already left the window
  const gone = segments.slice(1, from + 1).filter((s, i) => s.take !== segments[i].take).length;
  const shown = segments.slice(from);
  const lines = ['#EXTM3U', '#EXT-X-VERSION:3', `#EXT-X-TARGETDURATION:${Math.ceil(Math.max(SEGMENT_SECONDS, ...shown.map((s) => s.seconds)))}`,
    `#EXT-X-MEDIA-SEQUENCE:${from}`, `#EXT-X-DISCONTINUITY-SEQUENCE:${gone}`];
  shown.forEach((s, i) => {
    if (i > 0 && s.take !== shown[i - 1].take) lines.push('#EXT-X-DISCONTINUITY');
    lines.push(`#EXTINF:${s.seconds.toFixed(3)},`, s.name);
  });
  return `${lines.join('\n')}\n`;
}

export const masterPlaylist = () => `${['#EXTM3U', '#EXT-X-VERSION:3', ...QUALITIES.flatMap((q) => [
  `#EXT-X-STREAM-INF:BANDWIDTH=${(q.bitrate * 1.25 + q.audio) * 1100},RESOLUTION=${q.width}x${q.height},CODECS="${q.codecs}"`, `${q.name}/index.m3u8`])].join('\n')}\n`;
