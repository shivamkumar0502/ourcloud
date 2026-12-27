// Everything that talks to the Gateway lives here.

export type Role = 'admin' | 'upload' | 'read';
export type VideoStatus = 'UPLOADING' | 'UPLOADED' | 'PROCESSING' | 'READY' | 'FAILED';

export type Session = { token: string; cloudName: string; expiresAt: string };
export type Visibility = 'public' | 'private';
export type Me = { cloudName: string; email: string; role: 'owner' | 'admin' | 'editor'; emailVerified: boolean; plan: { id: 'free' | 'starter' | 'pro' | 'business'; name: string }; storage: Meter & { maxUpload: number }; streaming: Meter & { extra: number }; videos: { ready: number; inProgress: number; failed: number } };
export type Meter = { used: number; limit: number };
export type ApiKeyRow = { apiKey: string; role: Role; status: 'active' | 'revoked'; lastUsedAt?: string; createdAt: string };
export type NewKey = { apiKey: string; apiSecret: string; role: Role; warning: string };
export type VideoRow = {
  publicId: string;
  title?: string;
  visibility: Visibility;
  folderId?: string;
  playToken?: string;          // private videos only: lets the owner watch
  status: VideoStatus;
  size?: number;
  duration?: number;
  qualities: string[];
  error?: string;
  createdAt: string;
};

export type VideoPage = { videos: VideoRow[]; next: string | null };
export type Folder = { id: string; name: string; videos: number };

// What the Gateway answers when an upload starts
export type StartedUpload = { cloudName: string; publicId: string; uploadToken: string; chunkSize: number; totalChunks: number };

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

// ---------- The login session, saved in the browser ----------
const SESSION_KEY = 'ourcloud.session';

export function loadSession(): Session | null {
  try {
    const session = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null') as Session | null;
    if (session && new Date(session.expiresAt) > new Date()) return session;   // still valid
  } catch {
    /* broken value: treat as logged out */
  }
  return null;
}

export function saveSession(session: Session | null) {
  if (session) localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  else localStorage.removeItem(SESSION_KEY);
}

// Called when the Gateway says 401 (token expired, or "logged out everywhere")
let onUnauthorized = () => {};
export function setUnauthorizedHandler(handler: () => void) {
  onUnauthorized = handler;
}

// ---------- One function for every request ----------
export async function api<T>(path: string, options: { method?: string; body?: unknown; text?: string } = {}): Promise<T> {
  const session = loadSession();
  const headers: Record<string, string> = {};
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (options.text !== undefined) headers['Content-Type'] = 'text/plain';
  if (session) headers.Authorization = `Bearer ${session.token}`;

  const res = await fetch(`/api${path}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : options.text,
  });
  const data = await res.json().catch(() => ({}));

  if (!res.ok) {
    if (res.status === 401 && session) onUnauthorized();   // our session is no longer valid
    throw new ApiError(res.status, data.error || (res.status >= 502 ? 'The server cannot be reached. Please try again in a moment' : `Request failed (${res.status})`));
  }
  return data as T;
}

// Playback URLs. A private video needs its token inside the path, so the player sends it with every request.
export type Playable = { cloud: string; publicId: string; playToken?: string };
export const playUrl = (v: Playable, file: string) =>
  `/api/play/${v.cloud}/${v.publicId}/${v.playToken ? `s/${v.playToken}/` : ''}${file}`;

// The full URL to give to a player on any website
export const shareLink = (v: Playable) => `${window.location.origin}${playUrl(v, 'master.m3u8')}`;

// The page with our player, for <iframe>
export const embedUrl = (cloud: string, publicId: string) => `${window.location.origin}/embed/${cloud}/${publicId}`;
