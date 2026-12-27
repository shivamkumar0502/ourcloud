import fs from 'node:fs/promises';
import path from 'node:path';
import { Blob, Subtitle, Usage, Video } from './db.js';
import { run } from './ffmpeg.js';
import { cluster } from './cluster.js';
import { createReader } from '../shared/read.js';
import { writeVtt } from '../shared/vtt.js';

// Any service with the OpenAI audio API works: Groq (default), OpenAI, or a Whisper server of your own
const URL_BASE = () => process.env.TRANSCRIBE_URL || 'https://api.groq.com/openai/v1';
const MODEL = () => process.env.TRANSCRIBE_MODEL || 'whisper-large-v3';    // "turbo" cannot translate
export const subtitlesEnabled = () => Boolean(process.env.TRANSCRIBE_KEY);

const PIECE_SECONDS = 20 * 60;                                             // about 7 MB of audio, the limit is 25
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ---------- 1. The sound, from the stored segments of the smallest quality (the original is long gone) ----------
async function fetchSound(video, dir, requestCheck) {
  const { readSegment } = createReader({ cluster, requestCheck });
  const quality = [...video.renditions].sort((a, b) => a.height - b.height)[0].name;
  const all = path.join(dir, 'all.ts');
  for (let part = 0; ; part++) {
    const blob = await Blob.findOne({ key: `${video.cloudName}/${video.publicId}/hls/${quality}/part_${part}` }).lean();
    if (!blob) { if (part === 0) throw new Error('No segments found'); break; }
    for (const seg of blob.segments) await fs.appendFile(all, await readSegment(blob, seg));
  }
  return splitSound(all, dir);
}

export async function splitSound(all, dir) {
  await run('ffmpeg', ['-y', '-i', all, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'libmp3lame', '-b:a', '48k',
    '-f', 'segment', '-segment_time', String(PIECE_SECONDS), '-reset_timestamps', '1', path.join(dir, 'sound%03d.mp3')]);
  await fs.rm(all);
  return (await fs.readdir(dir)).filter((f) => f.startsWith('sound')).sort().map((f) => path.join(dir, f));
}

// ---------- 2. The words ----------
async function ask(file, { translate, spoken }) {
  for (let attempt = 1; ; attempt++) {
    const form = new FormData();
    form.set('file', new File([await fs.readFile(file)], 'sound.mp3', { type: 'audio/mpeg' }));
    form.set('model', MODEL());
    form.set('response_format', 'verbose_json');
    form.set('temperature', '0');
    if (!translate) form.set('language', spoken);
    const response = await fetch(`${URL_BASE()}/audio/${translate ? 'translations' : 'transcriptions'}`, {
      method: 'POST', body: form, headers: { Authorization: `Bearer ${process.env.TRANSCRIBE_KEY}` }, signal: AbortSignal.timeout(10 * 60_000),
    }).catch((error) => ({ ok: false, status: 0, text: async () => error.message }));
    if (response.ok) return (await response.json()).segments ?? [];

    const text = (await response.text()).slice(0, 300);
    const again = response.status === 0 || response.status === 429 || response.status >= 500;
    if (!again || attempt >= 6) throw new Error(`Transcription ${response.status}: ${text}`);
    const seconds = Number(response.headers?.get('retry-after')) || 5 * 2 ** attempt;     // 10 s ... 160 s
    await wait(Math.min(seconds, 300) * 1000);
  }
}

// Whisper invents sentences in silence. It marks them itself: "probably no speech" and "not sure".
export const isSpeech = (s) => s.text?.trim() && !(s.no_speech_prob > 0.6 && s.avg_logprob < -0.7);

export async function lengthOf(file) {
  return Number((await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file])).trim());
}

// ---------- The whole job ----------
export async function writeSubtitles({ id }, { workDir, log, requestCheck, queueEvent, isStopping }) {
  const job = await Subtitle.findOneAndUpdate({ _id: id, source: 'ai', status: { $in: ['QUEUED', 'WORKING'] } }, { status: 'WORKING' }, { returnDocument: 'after' }).lean();
  if (!job) return;
  const { cloudName, publicId, lang, spoken } = job;
  const dir = path.join(workDir, `subtitles-${id}`);
  try {
    const video = await Video.findOne({ cloudName, publicId, status: 'READY' }).lean();
    if (!video) throw new Error('The video is gone');
    await fs.rm(dir, { recursive: true, force: true });
    await fs.mkdir(dir, { recursive: true });
    const cues = [];
    let offset = 0;
    for (const file of await fetchSound(video, dir, requestCheck)) {
      for (const s of await ask(file, { translate: lang === 'en' && spoken !== 'en', spoken })) {
        if (isSpeech(s) && s.end > s.start) cues.push({ start: offset + s.start, end: offset + s.end, text: s.text.trim() });
      }
      offset += await lengthOf(file);
    }
    if (!cues.length) throw Object.assign(new Error('nothing heard'), { shown: 'No speech was found in this video' });
    // Only if nobody deleted or replaced them meanwhile
    const result = await Subtitle.updateOne({ _id: id, source: 'ai', status: 'WORKING' }, { status: 'READY', vtt: writeVtt(cues) });
    if (!result.modifiedCount) return;
    log(`${publicId}: ${lang} subtitles ready (${cues.length} lines)`);
    await queueEvent(cloudName, 'subtitles.ready', { publicId, title: video.title, language: lang });
  } catch (error) {
    if (isStopping()) throw error;                       // Ctrl+C: the next worker does it again
    log(`${publicId}: ${lang} subtitles FAILED: ${error.message}`);
    const result = await Subtitle.updateOne({ _id: id, source: 'ai', status: 'WORKING' }, { status: 'FAILED', error: error.shown ?? 'The subtitles could not be written. Please try again later' });
    if (result.modifiedCount) await Usage.updateOne({ cloudName, month: job.month }, { $inc: { subtitleMinutes: -job.minutes } });
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}
