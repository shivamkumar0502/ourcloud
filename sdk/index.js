import crypto from 'node:crypto';

// The SAME function is used by Aman's server (to sign) and by our Gateway (to check).
export function createSignature(params, apiSecret) {
  const textToSign = Object.keys(params)
    .sort()
    .map((name) => `${name}=${params[name]}`)
    .join('&');
  return crypto.createHmac('sha256', apiSecret).update(textToSign).digest('hex');
}

// Creates a signed URL that lets a Browser START one upload. Runs on Aman's server only.
export function createUploadUrl({ gatewayUrl, cloudName, apiKey, apiSecret, publicId, maxBytes, expiresInSeconds = 3600, visibility }) {
  const params = {
    cloud: cloudName,
    public_id: publicId,
    api_key: apiKey,
    max_bytes: String(maxBytes),
    expires: String(Math.floor(Date.now() / 1000) + expiresInSeconds),
    ...(visibility && { visibility }),     // 'private': only links from createPlayUrl can play it
  };
  const signature = createSignature({ action: 'upload', ...params }, apiSecret);
  const query = new URLSearchParams({ ...params, signature });
  return `${gatewayUrl}/uploads/start?${query}`;   // ← Module 5: the URL now STARTS an upload
}

export function newPublicId(prefix = 'vid') {
  return `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
}

// Creates a link to watch a PRIVATE video. Runs on your server only, after YOU checked that this person may watch.
// Needs a "read" or "admin" key. Anyone who has the link can watch until it expires, so keep the time short.
export function createPlayUrl({ gatewayUrl, cloudName, apiKey, apiSecret, publicId, viewer, expiresInSeconds = 6 * 3600 }) {
  const expires = Math.floor(Date.now() / 1000) + expiresInSeconds;
  const token = createPlayToken({ cloud: cloudName, publicId, signer: apiKey, expires, viewer, secret: apiSecret });
  return `${gatewayUrl}/play/${cloudName}/${publicId}/s/${token}/master.m3u8`;
}

// The token is part of the PATH (not ?token=...), so the player's requests for playlists and segments carry it too
// viewer: the name or phone number that the ourcloud player shows moving over the video. It is signed too,
// so nobody can remove or change it in the link.
export function createPlayToken({ cloud, publicId, signer, expires, viewer, secret }) {
  const name = viewer ? Buffer.from(String(viewer).slice(0, 60)).toString('base64url') : '';
  const signature = createSignature({ action: 'play', cloud, public_id: publicId, signer, expires, ...(name && { viewer: name }) }, secret);
  return `${expires}.${signer}.${signature}${name && `.${name}`}`;
}

// The address of the ready-made player, for <iframe src="...">. Runs on your server only.
// Private videos need it. Public videos need it only for a watermark (viewer).
export function createEmbedUrl({ appUrl, cloudName, apiKey, apiSecret, publicId, viewer, expiresInSeconds = 6 * 3600 }) {
  const expires = Math.floor(Date.now() / 1000) + expiresInSeconds;
  const token = createPlayToken({ cloud: cloudName, publicId, signer: apiKey, expires, viewer, secret: apiSecret });
  return `${appUrl}/embed/${cloudName}/${publicId}#${token}`;
}
