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

## Embed player, watermark and statistics

Open a video in the dashboard to copy its `<iframe>` line. For private videos, or to show the name of the viewer
on the video, your server creates the address:

```js
import { createEmbedUrl } from './sdk/index.js';

const src = createEmbedUrl({
  appUrl: process.env.OURCLOUD_URL,
  cloudName: process.env.CLOUD_NAME,
  apiKey: process.env.READ_KEY,
  apiSecret: process.env.READ_SECRET,
  publicId: lecture.publicId,
  viewer: student.phone,           // moves over the picture; signed, so it cannot be changed in the link
  expiresInSeconds: 3 * 3600,
});
```

The watermark is drawn by the embed player. It does not stop recordings, and a person with technical skills can
play the stream without it, but the link still carries the name. Views are counted in the embed player only.

## Subtitles

Open a video in the dashboard: let AI write the subtitles in the spoken language (Hindi, English and ten more) and in
English, or upload a `.vtt` or `.srt` file. They appear in the player and in the embed player.

AI needs a key from a service with the OpenAI audio API, by default [Groq](https://console.groq.com/keys):

```bash
# processing-worker/.env
TRANSCRIBE_KEY=gsk_...
```

It can translate only INTO English. For Hindi subtitles on an English lecture, upload a file.
The monthly minutes of each plan are `subtitleMinutes` in `shared/plans.json`.

## Live classes

Create a class on the Live page and teach from the browser (camera, screen, microphone) or from OBS. Students get chat,
polls, "raise hand" and a waiting room; the teacher gets attendance as a file for Excel. They are about 10 seconds behind.

- The class has a normal video id (`live_...`), so `createEmbedUrl` works for it. Give the `<iframe>` more height
  (`height:80vh`), because the chat needs room. **The same link plays the recording** when the class is over.
- If the teacher's internet drops or the page is reloaded, press "Continue the class here": students stay in the class.
- `live-server` does the video work. It uses `gateway/.env`. Each class needs 1 to 2 CPU cores; `LIVE_MAX` limits how many
  run at once (default: half of the cores).
- Online: the dashboard needs https (browsers give no camera without it), port 1935 must be open for OBS, port 4000 must
  stay closed, and the proxy must not buffer `/api/` (nginx: `proxy_buffering off;`).
- One live server only: the running classes are on its disk.
- One student watching one hour in 720p uses about 0.6 GB of streaming, in 360p about 0.2 GB.

## Buckets (our own S3)

Any file, not only videos, on the same nodes with the same safety: files of 1 MB and more are cut into 5 + 4 pieces, smaller
ones are copied three times. A whole zone can be down.

- Dashboard: create a bucket, drop files, copy links. Private buckets give links that expire.
- Programs: an S3-compatible API at `<gateway>/s3` (path style, any region). Access key and secret are an API key from the
  dashboard. Tested with aws-cli, boto3 and the AWS SDK for JavaScript.
- Works: buckets, put/get/head/delete, ranges, listing with folders, copy, multipart uploads, signed links.
  Not supported, and answered with an error: versions, ACLs, policies, lifecycle rules, tags, conditional writes.
- Keys: `upload` writes, `read` reads, `admin` also deletes and manages buckets.
- Online: the proxy must pass `/s3` to the Gateway with the Host header and path unchanged, without a size limit
  (nginx: `proxy_set_header Host $http_host; client_max_body_size 0; proxy_request_buffering off;`). Set `S3_URL`.
- For real safety the nine nodes must run on different machines, best in three data centers. On one computer they all
  share one disk.

## Keep the files in Cloudflare R2

By default the files are on our own nine storage nodes. For customers, put them into one R2 bucket instead. Videos, live
recordings and buckets all move with one line in `gateway/.env`; the other services get it from there.

1. Cloudflare dashboard, R2: create a bucket, for example `ourcloud-videos`. Leave it private.
2. Create an API token with "Object Read & Write" for this bucket only.
3. In `gateway/.env`:

```bash
STORAGE=r2
R2_ENDPOINT=https://<account id>.r2.cloudflarestorage.com
R2_BUCKET=ourcloud-videos
R2_ACCESS_KEY_ID=...
R2_SECRET_ACCESS_KEY=...
```

`npm start` first stores, reads and deletes a small test file and says what is wrong if that fails. Files from before stay
where they are and stay readable, in both directions. On a new server the storage nodes are not started at all.
Amazon S3 works too: set `R2_ENDPOINT=https://s3.ap-south-1.amazonaws.com` and `R2_REGION=ap-south-1`.

## Put it online

One Ubuntu server (8 GB of memory for recorded videos, 4 cores and 16 GB for live classes), a domain and an R2 bucket.
Point the domain to the server first (type A; at Cloudflare "DNS only"). Then, as root on the server:

```bash
git clone https://github.com/shivamkumar0502/ourcloud /opt/ourcloud
bash /opt/ourcloud/deploy/setup.sh
```

It installs Docker, asks for the domain and the R2 key, builds everything, gets the https certificate and starts.

| | |
|---|---|
| Change a setting (email, Razorpay, Groq) | `nano /opt/ourcloud/deploy/.env`, then `bash /opt/ourcloud/deploy/update.sh` |
| Newest code from GitHub | `bash /opt/ourcloud/deploy/update.sh` |
| What is happening | `docker compose -f /opt/ourcloud/deploy/compose.yml logs -f --tail 50` |
| Database backup | every night to R2, the last month is kept. By hand: `bash /opt/ourcloud/deploy/backup.sh` |
| Go back to the backup of the 7th | `bash /opt/ourcloud/deploy/restore.sh 07` |

**Keep a copy of `deploy/.env` in a safe place.** Without its `MASTER_KEY` a backup cannot bring back API keys.

## Webhooks

Add an address on the Webhooks page and we send a signed POST for `video.ready`, `video.failed`, `video.deleted`,
`subtitles.ready`, `live.started` and `live.ended`. Failed messages are sent again after 1 minute, 5 minutes, 30 minutes, 2 hours and 12 hours.
Check the signature with `verifyWebhook`, see [sdk/README.md](sdk/README.md). Only public `https://` addresses are
allowed; while developing, `WEBHOOK_ALLOW_LOCAL=1` in `gateway/.env` also allows `http://localhost`.

## Team

| | Videos | API keys, webhooks | Billing, team |
|---|---|---|---|
| Owner | yes | yes | yes |
| Admin | yes | yes | no |
| Editor | yes | no | no |

The owner invites people by email on the Team page. One email belongs to one cloud.

## Publish the SDK on npm

```bash
cd sdk
npm login
npm publish
```

After that customers use `npm install ourcloud-sdk` and `import ... from 'ourcloud-sdk'`. Raise `version` in
`sdk/package.json` before every new publish.

## Settings

See `gateway/.env.example`: upload limits, payments (Razorpay) and email (SMTP).
See `processing-worker/.env.example` for AI subtitles.
Prices and limits of the plans are in `shared/plans.json`, the extra streaming pack in `shared/extra.json`. The home page, the
Billing page and the Gateway all read these files, so a change there is enough. Then run `npm start` again.
