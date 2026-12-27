import mongoose from 'mongoose';
import { defineModels } from '../shared/models.js';

export const { Account, ApiKey, EmailToken, Folder, Payment, Usage, Video, VideoDay, Blob } = defineModels(mongoose);

export async function connectDb() {
  await mongoose.connect(process.env.MONGO_URL);
  await Promise.all([Video.init(), Blob.init(), Payment.init(), Usage.init(), Folder.init(), VideoDay.init()]);   // make sure unique indexes exist
  console.log('Connected to MongoDB');
}