// Puts screen and camera into one picture, 25 times a second. It runs in a worker, because the browser slows down
// everything in a tab that is not visible, and the teacher's tab is hidden while he shows his slides.
// It also repeats the last picture when a slide does not move: without that, the stream would stand still.
const WIDTH = 1280;
const HEIGHT = 720;
type Source = 'screen' | 'camera';
type Message = { source: Source; stream: ReadableStream<VideoFrame> | null } | { out: WritableStream<VideoFrame> };

const canvas = new OffscreenCanvas(WIDTH, HEIGHT);
const ctx = canvas.getContext('2d', { alpha: false })!;
const latest: Record<Source, VideoFrame | null> = { screen: null, camera: null };
const version: Record<Source, number> = { screen: 0, camera: 0 };

async function read(source: Source, stream: ReadableStream<VideoFrame> | null) {
  const mine = ++version[source];
  latest[source]?.close();
  latest[source] = null;
  if (!stream) return;
  const reader = stream.getReader();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    if (version[source] !== mine) { value.close(); void reader.cancel(); return; }
    latest[source]?.close();
    latest[source] = value;
  }
  if (version[source] === mine) { latest[source]?.close(); latest[source] = null; }
}

// The whole picture, with black bars if needed
function whole(frame: VideoFrame) {
  const scale = Math.min(WIDTH / frame.displayWidth, HEIGHT / frame.displayHeight);
  const w = frame.displayWidth * scale;
  const h = frame.displayHeight * scale;
  ctx.drawImage(frame, (WIDTH - w) / 2, (HEIGHT - h) / 2, w, h);
}
// The camera in the corner, cut to 4:3
function corner(frame: VideoFrame) {
  const w = 256;
  const h = 192;
  const scale = Math.max(w / frame.displayWidth, h / frame.displayHeight);
  const sw = w / scale;
  const sh = h / scale;
  const x = WIDTH - w - 20;
  const y = HEIGHT - h - 20;
  ctx.fillStyle = '#fff';
  ctx.fillRect(x - 2, y - 2, w + 4, h + 4);
  ctx.drawImage(frame, (frame.displayWidth - sw) / 2, (frame.displayHeight - sh) / 2, sw, sh, x, y, w, h);
}

self.onmessage = ({ data }: MessageEvent<Message>) => {
  if ('source' in data) { void read(data.source, data.stream).catch(() => {}); return; }
  const writer = data.out.getWriter();
  let busy = false;
  setInterval(() => {
    if (busy) return;                          // a slow computer: rather leave out a picture than fall behind
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, WIDTH, HEIGHT);
    if (latest.screen) { whole(latest.screen); if (latest.camera) corner(latest.camera); } else if (latest.camera) whole(latest.camera);
    const frame = new VideoFrame(canvas, { timestamp: Math.round(performance.now() * 1000) });
    busy = true;
    writer.write(frame).catch(() => {}).finally(() => { frame.close(); busy = false; });
  }, 40);
};
