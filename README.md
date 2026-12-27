<picture>
  <source media="(prefers-color-scheme: dark)" srcset="brand/logo-white.svg">
  <img src="brand/logo-black.svg" alt="ourcloud" width="280">
</picture>

Video hosting: chunked uploads, HLS in several qualities, erasure-coded storage.

## Run it

Needs Node 22+, ffmpeg, MongoDB, Redis and Kafka (all three running).

```bash
npm start        # everything in one terminal; Ctrl+C stops it
npm run stop     # stops services left over in other terminals
npm test
```

Open http://localhost:5173

## Upload from your own app

Your server signs a link, and the browser uploads straight to ourcloud. `aman-demo` is a complete example.

```js
import { createUploadUrl, newPublicId } from './sdk/index.js';

app.post('/api/upload-url', (req, res) => {
  const uploadUrl = createUploadUrl({
    gatewayUrl: process.env.GATEWAY_URL,
    cloudName: process.env.CLOUD_NAME,
    apiKey: process.env.API_KEY,
    apiSecret: process.env.API_SECRET,
    publicId: newPublicId(),
    maxBytes: req.body.fileSize,
  });
  res.json({ uploadUrl });
});
```

## Private videos

A private video plays only with a link that your server signs. Create a `read` key on the API Keys page, then:

```js
import { createPlayUrl } from './sdk/index.js';

app.get('/api/lectures/:id/play', requireStudent, (req, res) => {
  // FIRST check that this student bought this course
  res.json({
    url: createPlayUrl({
      gatewayUrl: process.env.GATEWAY_URL,
      cloudName: process.env.CLOUD_NAME,
      apiKey: process.env.READ_KEY,
      apiSecret: process.env.READ_SECRET,
      publicId: req.params.id,
      expiresInSeconds: 3 * 3600,   // a little longer than the lecture
    }),
  });
});
```

Give `url` to hls.js or a `<video>` tag. To upload as private, pass `visibility: 'private'` to `createUploadUrl`.
Anyone who gets the link can watch until it expires. Revoking the key stops all of its links at once.

## Settings

See `gateway/.env.example`: upload limits, payments (Razorpay) and email (SMTP).
Prices and limits of the plans are in `shared/plans.json`.
