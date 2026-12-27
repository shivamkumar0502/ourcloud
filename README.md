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
