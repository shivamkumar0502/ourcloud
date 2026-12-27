type Signed = {
  /** The name of your cloud, as shown in the dashboard */
  cloudName: string;
  apiKey: string;
  /** Only on your server. Never send it to a browser or an app. */
  apiSecret: string;
  publicId: string;
  expiresInSeconds?: number;
};

/** A link that lets a browser START one upload. Needs an "upload" or "admin" key. Valid for 1 hour by default. */
export function createUploadUrl(options: Signed & { gatewayUrl: string; maxBytes: number; visibility?: 'public' | 'private' }): string;

/** An HLS link to a private video. Needs a "read" or "admin" key. Valid for 6 hours by default. */
export function createPlayUrl(options: Signed & { gatewayUrl: string; viewer?: string }): string;

/** The address of the ready-made player, for an iframe. `viewer` is the watermark, at most 60 characters. */
export function createEmbedUrl(options: Signed & { appUrl: string; viewer?: string }): string;

/** A new random id, like "vid_3f9a1c2b7d4e" */
export function newPublicId(prefix?: string): string;

export type WebhookEvent = {
  /** The same id again means the same message again: handle it only once */
  id: string;
  event: 'video.ready' | 'video.failed' | 'video.deleted' | 'subtitles.ready' | 'live.started' | 'live.ended' | 'test';
  createdAt: string;
  data: {
    publicId?: string; title?: string; duration?: number; qualities?: string[]; error?: string; language?: string; message?: string;
  };
};

/** Returns the event if it really comes from ourcloud, otherwise throws. Pass the RAW body, not a parsed object. */
export function verifyWebhook(rawBody: string | Uint8Array, header: string | string[] | undefined, secret: string, options?: { toleranceSeconds?: number }): WebhookEvent;

/** Low level: used by ourcloud itself */
export function createSignature(params: Record<string, string | number>, apiSecret: string): string;
export function createPlayToken(options: { cloud: string; publicId: string; signer: string; expires: number; viewer?: string; secret: string }): string;
export function signWebhook(body: string, secret: string, now?: number): string;
