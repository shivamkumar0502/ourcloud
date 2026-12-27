import mongoose from 'mongoose';
import { defineModels } from '../shared/models.js';

export const { Account, Blob, Live, Video, Webhook, WebhookDelivery } = defineModels(mongoose);

export async function connectDb() {
  await mongoose.connect(process.env.MONGO_URL);

}