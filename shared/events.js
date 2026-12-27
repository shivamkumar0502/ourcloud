// Writes "please tell the customer" into the database. The Gateway sends it (gateway/webhooks.js).
export const EVENTS = ['video.ready', 'video.failed', 'video.deleted', 'subtitles.ready', 'live.started', 'live.ended'];

export function createEvents({ Webhook, WebhookDelivery }) {
  // Never throws: a webhook problem must not break the video
  return async function queueEvent(cloudName, event, data) {
    try {
      const hooks = await Webhook.find({ cloudName, events: event }).select('_id').lean();
      if (hooks.length) await WebhookDelivery.insertMany(hooks.map((h) => ({ webhookId: h._id, cloudName, event, data })));
    } catch (error) {
      console.log(`Webhook ${event} not queued: ${error.message}`);
    }
  };
}
