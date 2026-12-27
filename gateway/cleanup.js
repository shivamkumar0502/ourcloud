import { Subtitle, Video, Blob } from './db.js';
import { cluster } from './cluster.js';
import { publish } from './kafka.js';
import { finishDelete } from './deleteVideo.js';

// Uploads nobody has touched for a while are abandoned: delete their chunks (on every node) and records.
export function startCleanupJob() {
  const idleMinutes = Number(process.env.UPLOAD_IDLE_MINUTES || 75);

  // Complete, but no worker picked it up for 5 minutes (e.g. its job was lost): queue it again.
  // Safe to repeat: the worker skips a video that is already READY.
  const requeue = async () => {
    const stuck = await Video.find({ status: 'UPLOADED', updatedAt: { $lt: new Date(Date.now() - 5 * 60 * 1000) } });
    for (const video of stuck) {
      await publish('video.uploaded', video.publicId, { cloudName: video.cloudName, publicId: video.publicId });
      await Video.updateOne({ _id: video._id, status: 'UPLOADED' }, { updatedAt: new Date() });   // wait 5 more minutes
      console.log(`Queued again: ${video.cloudName}/${video.publicId}`);
    }
  };

  // Deleted videos whose files are not all gone yet (a node was away, or the Gateway restarted)
  const finishDeletes = async () => {
    for (const video of await Video.find({ status: 'DELETING' }).limit(100)) await finishDelete(video);
  };

  // The same for subtitles
  const requeueSubtitles = async () => {
    const stuck = await Subtitle.find({ status: 'QUEUED', updatedAt: { $lt: new Date(Date.now() - 5 * 60 * 1000) } });
    for (const s of stuck) {
      await publish('video.subtitles', s.publicId, { id: String(s._id) });
      await Subtitle.updateOne({ _id: s._id, status: 'QUEUED' }, { updatedAt: new Date() });
    }
  };

  const clean = async () => {
    const cutoff = new Date(Date.now() - idleMinutes * 60 * 1000);
    const abandoned = await Video.find({ status: 'UPLOADING', lastActivityAt: { $lt: cutoff } });

    for (const video of abandoned) {
      const chunks = await Blob.find({ cloudName: video.cloudName, publicId: video.publicId, kind: 'chunk' });
      for (const blob of chunks) {
        for (const node of blob.nodes) await cluster.remove(node, blob.key);
        await Blob.deleteOne({ _id: blob._id });
      }
      await Video.deleteOne({ _id: video._id });
      console.log(`Cleaned up abandoned upload ${video.cloudName}/${video.publicId}`);
    }
  };

  // A database hiccup must not crash the Gateway: log it and try again next minute
  setInterval(() => clean().catch((error) => console.log(`Cleanup failed: ${error.message}`)), 60 * 1000);
  setInterval(() => requeue().catch((error) => console.log(`Requeue failed: ${error.message}`)), 60 * 1000);
  setInterval(() => requeueSubtitles().catch((error) => console.log(`Subtitles requeue failed: ${error.message}`)), 60 * 1000);
  setInterval(() => finishDeletes().catch((error) => console.log(`Delete failed: ${error.message}`)), 60 * 1000);
}