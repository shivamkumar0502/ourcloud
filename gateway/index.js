import express from 'express';
import { connectDb } from './db.js';
import { connectRedis } from './cluster.js';
import { connectKafka } from './kafka.js';
import { accountsRouter } from './routes/accounts.js';
import { uploadsRouter } from './routes/uploads.js';
import { billingRouter, billingWebhook } from './routes/billing.js';
import { libraryRouter } from './routes/library.js';
import { statsRouter } from './routes/stats.js';
import { subtitlesRouter } from './routes/subtitles.js';
import { liveRouter } from './routes/live.js';
import { roomRouter } from './routes/room.js';
import { connectRooms } from './rooms.js';
import { s3 } from './s3/api.js';
import { bucketsRouter } from './routes/buckets.js';
import { startBucketCleanup } from './buckets.js';
import { teamRouter } from './routes/team.js';
import { webhooksRouter } from './routes/webhooks.js';
import { startWebhookJob } from './webhooks.js';
import { emailRouter } from './routes/email.js';
import { playRouter } from './routes/play.js';
import { startCleanupJob } from './cleanup.js';
import { startUsageJob } from './usage.js';

await connectDb();
await connectRedis();
await connectRooms();
await connectKafka();

const app = express();
// How many proxies (nginx, load balancer) stand in front of us. Needed to see the visitor's real IP address.
app.set('trust proxy', Number(process.env.TRUST_PROXY || 0));

// Upload routes FIRST: chunks must arrive as a raw stream, before any JSON parser.
app.use('/s3', s3);        // bodies are streams of any size
app.use(bucketsRouter);
app.use(billingWebhook);
app.use(uploadsRouter);
app.use(liveRouter);       // pieces of the teacher's stream are raw too
app.use(roomRouter);       // before playRouter: a running class is played from the live server
app.use(statsRouter);
app.use(subtitlesRouter);
app.use(playRouter);
app.use(accountsRouter);
app.use(emailRouter);
app.use(billingRouter);
app.use(libraryRouter);
app.use(teamRouter);
app.use(webhooksRouter);

startCleanupJob();
startBucketCleanup();
startUsageJob();
startWebhookJob();

app.listen(process.env.PORT, () => {
  console.log(`Gateway running on http://localhost:${process.env.PORT}`);
});