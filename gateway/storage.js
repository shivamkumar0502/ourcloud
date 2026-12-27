import { Account, Video } from './db.js';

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
  const limitGb = account?.storageLimitGb ?? Number(process.env.STORAGE_LIMIT_GB || 10);
  return { used: total?.bytes ?? 0, limit: limitGb * GB };
}

export class StorageFullError extends Error {
  status = 403;
  constructor({ used, limit }) {
    super(`Not enough storage: ${(used / GB).toFixed(1)} of ${limit / GB} GB is used. Delete some videos or upload a smaller file`);
  }
}
