import { Account, Video } from './db.js';
import { planOf } from './plans.js';

const GB = 1024 ** 3;

// How much an account uses (the size of the uploaded files) and how much it may use
export async function storageOf(cloudName) {
  const [account, [total]] = await Promise.all([
    Account.findOne({ cloudName }),
    Video.aggregate([
      { $match: { cloudName, status: { $ne: 'DELETING' } } },
      { $group: { _id: null, bytes: { $sum: '$totalSize' } } },
    ]),
  ]);
  const plan = planOf(account);
  return { used: total?.bytes ?? 0, limit: plan.storageGb * GB, maxUpload: plan.maxUploadGb * GB, planName: plan.name };
}

export class FileTooBigError extends Error {
  status = 413;
  constructor({ maxUpload, planName }) {
    super(`On the ${planName} plan a video can be at most ${maxUpload / GB} GB`);
  }
}

export class StorageFullError extends Error {
  status = 403;
  constructor({ used, limit }) {
    super(`Not enough storage: ${(used / GB).toFixed(1)} of ${limit / GB} GB is used. Delete some videos or choose a bigger plan`);
  }
}
