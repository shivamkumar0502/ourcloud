# ourcloud-sdk

Upload, play and embed videos with [ourcloud](https://github.com/shivamkumar0502/ourcloud). No dependencies. Node.js 18 or newer.

**For your server only.** The API secret must never reach a browser or an app.

```js
import { createUploadUrl, createEmbedUrl, newPublicId, verifyWebhook } from 'ourcloud-sdk';

const cloud = { cloudName: process.env.CLOUD_NAME, apiKey: process.env.API_KEY, apiSecret: process.env.API_SECRET };
```

## Let a browser upload one video

```js
const publicId = newPublicId();
const uploadUrl = createUploadUrl({ ...cloud, gatewayUrl: process.env.GATEWAY_URL, publicId, maxBytes: fileSize, visibility: 'private' });
```

## Show a private video, with the name of the student on it

```js
const src = createEmbedUrl({ ...cloud, appUrl: process.env.OURCLOUD_URL, publicId, viewer: student.phone, expiresInSeconds: 3 * 3600 });
// <iframe src={src} allow="autoplay; fullscreen" allowfullscreen></iframe>
```

Needs a `read` or `admin` key. Anyone who gets the link can watch until it expires.

## Receive webhooks

```js
app.post('/ourcloud', express.raw({ type: '*/*' }), (req, res) => {
  let event;
  try {
    event = verifyWebhook(req.body, req.headers['x-ourcloud-signature'], process.env.WEBHOOK_SECRET);
  } catch {
    return res.sendStatus(400);
  }
  res.sendStatus(200);                       // answer within 10 seconds, work afterwards
  if (event.event === 'video.ready') markLectureReady(event.data.publicId);
});
```

The same message can arrive twice. Remember `event.id` if doing the work twice would be a problem.
