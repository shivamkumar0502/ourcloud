import { lazy, Suspense, useState } from 'react';
import { useParams } from 'react-router';
import { playUrl } from '../api';

const LiveRoom = lazy(() => import('../live/LiveRoom'));
const Player = lazy(() => import('../components/Player'));

// The name inside the token: <expires>.<key>.<signature>.<name in base64url>. The Gateway checks the signature.
function viewerOf(token: string) {
  const name = token.split('.')[3];
  if (!name) return undefined;
  try {
    const bytes = Uint8Array.from(atob(name.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  } catch {
    return undefined;
  }
}

// The page inside <iframe>, on our customers' websites. No login, no menu: only the video.
export function Embed() {
  const { publicId = '' } = useParams();
  // A live class and its recording have the same link
  return publicId.startsWith('live_') ? <Suspense fallback={null}><LiveRoom viewerOf={viewerOf} recording={<EmbedVideo />} /></Suspense> : <EmbedVideo />;
}

function EmbedVideo() {
  const { cloud = '', publicId = '' } = useParams();
  const [token] = useState(() => window.location.hash.slice(1));
  const video = { cloud, publicId, playToken: token || undefined };
  const viewer = viewerOf(token);
  return (
    <main className="h-dvh w-full bg-black">
      <title>Video</title>
      <Suspense fallback={null}>
        <Player
          fill
          src={playUrl(video, 'master.m3u8')}
          poster={playUrl(video, 'thumb.jpg')}
          resumeKey={`${cloud}/${publicId}`}
          watermark={viewer}
          captions={playUrl(video, 'subtitles')}
          reportTo={playUrl(video, 'events')}
        />
      </Suspense>
    </main>
  );
}
