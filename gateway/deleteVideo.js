import { Subtitle, Video, VideoDay, Blob } from './db.js';
import { cluster } from './cluster.js';
import { purgeVideo } from '../shared/purge.js';

const GIVE_UP_AFTER_MS = 24 * 60 * 60 * 1000;   // a node that is away this long comes back empty anyway

// Step 1: hide the video. From this moment nobody can watch it, and it is not in any list.
export function markDeleted(cloudName, publicId) {
  return Video.findOneAndUpdate(
    { cloudName, publicId, status: { $ne: 'DELETING' } },
    { status: 'DELETING', deletedAt: new Date() },
  );
}

// Step 2: delete the bytes, then the record. If this stops halfway, the cleanup job runs it again.
export async function finishDelete({ _id, cloudName, publicId }) {
  const clean = await purgeVideo({ Blob, cluster, cloudName, publicId });
  const video = await Video.findById(_id).lean();
  const age = Date.now() - new Date(video?.deletedAt ?? 0).getTime();
  // Keep the record for 5 minutes: a chunk or a worker that was still busy may store something late
  if ((clean && age > 5 * 60 * 1000) || age > GIVE_UP_AFTER_MS) {
    await Blob.deleteMany({ cloudName, publicId });
    await VideoDay.deleteMany({ cloudName, publicId });
    await Subtitle.deleteMany({ cloudName, publicId });
    await Video.deleteOne({ _id });
  }
}
