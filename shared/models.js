// All MongoDB models in ONE place. Each service passes in its own mongoose,
// so this folder needs no packages of its own.
export function defineModels(mongoose) {
  const { Schema } = mongoose;

  const Account = mongoose.models.Account || mongoose.model('Account', new Schema({
    cloudName: { type: String, required: true, unique: true },
    email: { type: String, required: true, unique: true },
    passwordHash: { type: String, required: true },
    tokenVersion: { type: Number, default: 0 },
    emailVerifiedAt: Date,
    storageLimitGb: Number,              // empty = the limit of the plan
    plan: { type: String, enum: ['free', 'starter', 'pro', 'business'], default: 'free' },
    extraBytes: { type: Number, default: 0 },   // bought streaming that is left. Never runs out by time
    planExpiresAt: Date,                 // the last paid day
    paidOrders: [String],                // orders already added to planExpiresAt, so none counts twice
  }, { timestamps: true }));

  // Links we sent by email. MongoDB deletes them by itself after expiresAt.
  const emailTokenSchema = new Schema({
    hash: { type: String, required: true, unique: true },
    kind: { type: String, enum: ['verify', 'reset', 'invite'], required: true },
    accountId: { type: Schema.Types.ObjectId, index: true },
    memberId: { type: Schema.Types.ObjectId, index: true },   // instead of accountId: a team member
    cloudName: String,                   // invite: into which cloud, and as what
    role: String,
    email: String,
    expiresAt: { type: Date, required: true },
  });
  emailTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
  const EmailToken = mongoose.models.EmailToken || mongoose.model('EmailToken', emailTokenSchema);

  const ApiKey = mongoose.models.ApiKey || mongoose.model('ApiKey', new Schema({
    apiKey: { type: String, required: true, unique: true },
    secretEncrypted: { type: String, required: true },
    cloudName: { type: String, required: true },
    role: { type: String, enum: ['admin', 'upload', 'read'], required: true },
    status: { type: String, enum: ['active', 'revoked'], default: 'active' },
    lastUsedAt: Date,
  }, { timestamps: true }));

  const videoSchema = new Schema({
    cloudName: { type: String, required: true },
    publicId: { type: String, required: true },
    visibility: { type: String, enum: ['public', 'private'], default: 'public' },
    folderId: Schema.Types.ObjectId,     // empty = in no folder
    title: String,                       // the original file name (dashboard uploads)
    status: { type: String, enum: ['UPLOADING', 'UPLOADED', 'PROCESSING', 'READY', 'FAILED', 'DELETING'], default: 'UPLOADING' },
    totalSize: Number,
    chunkSize: Number,
    totalChunks: Number,
    uploadTokenHash: String,
    chunks: [{ n: Number, size: Number, sha256: String, _id: false }],   // which chunks arrived
    lastActivityAt: Date,
    source: Object,
    renditions: Array,
    error: String,
    readyAt: Date,
    deletedAt: Date,
  }, { timestamps: true });
  videoSchema.index({ cloudName: 1, publicId: 1 }, { unique: true });
  videoSchema.index({ cloudName: 1, folderId: 1, _id: -1 });
  const Video = mongoose.models.Video || mongoose.model('Video', videoSchema);

  // NEW (Modules 8–11): WHERE every stored thing lives. Our "location table".
  //   kind  chunk → an upload chunk         (replica: 3 copies)
  //         file  → playlist / thumbnail     (replica: 3 copies)
  //         part  → a group of HLS segments  (replica in Module 8, erasure coded in Module 10)
  const blobSchema = new Schema({
    key: { type: String, required: true, unique: true },   // e.g. aman-app/vid_1/hls/720p/part_0
    cloudName: String,
    publicId: String,
    kind: { type: String, enum: ['chunk', 'file', 'part'] },
    scheme: { type: String, enum: ['replica', 'ec'] },
    size: Number,
    sha256: String,                    // replica: fingerprint of the whole file
    nodes: [String],                   // replica: nodes holding a VERIFIED copy
    pieceSize: Number,                 // ec: every piece has this size (padded)
    pieces: [{ index: Number, node: String, sha256: String, _id: false }],   // ec: node null = missing
    segments: [{                       // part: where each segment sits
      name: String, piece: Number, offset: Number, length: Number, sha256: String, _id: false,
    }],
    deleting: Boolean,                 // the video was deleted: repair must not rebuild it
    lastCheckedAt: Date,               // last full check by repair/scrubber
  }, { timestamps: true });
  blobSchema.index({ cloudName: 1, publicId: 1 });
  blobSchema.index({ nodes: 1 });
  blobSchema.index({ 'pieces.node': 1 });
  blobSchema.index({ lastCheckedAt: 1 });
  const Blob = mongoose.models.Blob || mongoose.model('Blob', blobSchema);

    const Payment = mongoose.models.Payment || mongoose.model('Payment', new Schema({
    cloudName: { type: String, required: true, index: true },
    plan: { type: String, required: true },
    period: { type: String, enum: ['monthly', 'yearly'] },
    gb: Number,                                            // plan "extra": how much streaming was bought
    amount: { type: Number, required: true },              // in paise
    orderId: { type: String, required: true, unique: true },
    paymentId: String,
    status: { type: String, enum: ['created', 'paid'], default: 'created' },
    paidAt: Date,
  }, { timestamps: true }));

  // Streamed bytes per account and month
  const usageSchema = new Schema({ cloudName: String, month: String, bytes: { type: Number, default: 0 }, extraUsed: { type: Number, default: 0 }, subtitleMinutes: { type: Number, default: 0 } });
  usageSchema.index({ cloudName: 1, month: 1 }, { unique: true });
  const Usage = mongoose.models.Usage || mongoose.model('Usage', usageSchema);

  // A course, a class, a subject: one level is enough
  const folderSchema = new Schema({ cloudName: { type: String, required: true }, name: { type: String, required: true } }, { timestamps: true });
  folderSchema.index({ cloudName: 1, name: 1 }, { unique: true });
  const Folder = mongoose.models.Folder || mongoose.model('Folder', folderSchema);

  // How one video was watched on one day. Only totals: nothing here says WHO watched.
  const videoDaySchema = new Schema({
    cloudName: String,
    publicId: String,
    day: String,                         // "2026-12-27", Indian time
    views: { type: Number, default: 0 },
    seconds: { type: Number, default: 0 },
    parts: { type: Map, of: Number },    // "0".."19": how many views reached this twentieth of the video
  });
  videoDaySchema.index({ cloudName: 1, publicId: 1, day: 1 }, { unique: true });
  const VideoDay = mongoose.models.VideoDay || mongoose.model('VideoDay', videoDaySchema);

  // Somebody who works in the cloud of another person. The owner is the Account itself.
  const Member = mongoose.models.Member || mongoose.model('Member', new Schema({
    cloudName: { type: String, required: true, index: true },
    email: { type: String, required: true, unique: true },
    passwordHash: { type: String, required: true },
    role: { type: String, enum: ['admin', 'editor'], required: true },
    tokenVersion: { type: Number, default: 0 },
  }, { timestamps: true }));

  const subtitleSchema = new Schema({
    cloudName: { type: String, required: true },
    publicId: { type: String, required: true },
    lang: { type: String, required: true },                // hi, en, ...
    source: { type: String, enum: ['ai', 'upload'], required: true },
    spoken: String,                                        // ai: the language in the video
    status: { type: String, enum: ['QUEUED', 'WORKING', 'READY', 'FAILED'], required: true },
    vtt: String,
    error: String,
    minutes: Number,                                       // ai: taken from the monthly limit, given back on failure
    month: String,
  }, { timestamps: true });
  subtitleSchema.index({ cloudName: 1, publicId: 1, lang: 1 }, { unique: true });
  const Subtitle = mongoose.models.Subtitle || mongoose.model('Subtitle', subtitleSchema);

  const Webhook = mongoose.models.Webhook || mongoose.model('Webhook', new Schema({
    cloudName: { type: String, required: true, index: true },
    url: { type: String, required: true },
    secretEncrypted: { type: String, required: true },
    events: [String],
  }, { timestamps: true }));

  // One message to one webhook. Written first and sent later, so a crash loses nothing.
  const deliverySchema = new Schema({
    webhookId: { type: Schema.Types.ObjectId, required: true, index: true },
    cloudName: String,
    event: String,
    data: Object,
    status: { type: String, enum: ['waiting', 'sent', 'failed'], default: 'waiting' },
    attempts: { type: Number, default: 0 },
    nextAt: { type: Date, default: () => new Date() },
    answer: String,                                        // "200", "500", "timeout", ...
  }, { timestamps: true });
  deliverySchema.index({ status: 1, nextAt: 1 });
  deliverySchema.index({ createdAt: 1 }, { expireAfterSeconds: 30 * 24 * 3600 });
  const WebhookDelivery = mongoose.models.WebhookDelivery || mongoose.model('WebhookDelivery', deliverySchema);

  // ---------- Buckets: any file, like S3 ----------
  const bucketSchema = new Schema({
    cloudName: { type: String, required: true },
    name: { type: String, required: true },
    visibility: { type: String, enum: ['public', 'private'], default: 'private' },
  }, { timestamps: true });
  bucketSchema.index({ cloudName: 1, name: 1 }, { unique: true });
  const Bucket = mongoose.models.Bucket || mongoose.model('Bucket', bucketSchema);

  // One file in a bucket. Its bytes are in one or more FileParts, one after the other.
  const storedFileSchema = new Schema({
    bucketId: { type: Schema.Types.ObjectId, required: true },
    cloudName: { type: String, required: true },
    key: { type: String, required: true },                 // "notes/chapter-1.pdf"
    size: { type: Number, required: true },
    etag: { type: String, required: true },
    type: String,
    headers: Object,                                       // cache-control, content-encoding
    meta: Object,                                          // x-amz-meta-*
    parts: [{ id: String, size: Number, _id: false }],
    changedAt: { type: Date, required: true },
  });
  storedFileSchema.index({ bucketId: 1, key: 1 }, { unique: true });
  storedFileSchema.index({ 'parts.id': 1 });
  const StoredFile = mongoose.models.StoredFile || mongoose.model('StoredFile', storedFileSchema);

  // The bytes on the storage nodes, written BEFORE the file appears. What is left over after a crash is found here.
  const FilePart = mongoose.models.FilePart || mongoose.model('FilePart', new Schema({
    _id: String,                                           // "file_...": also the publicId of its Blobs
    cloudName: { type: String, required: true, index: true },
    state: { type: String, enum: ['writing', 'multipart', 'used', 'trash'], required: true, index: true },
    size: { type: Number, default: 0 },
    touchedAt: { type: Date, required: true },
    uploadId: { type: String, index: true },               // multipart only
    number: Number,
    etag: String,
  }));

  const MultipartUpload = mongoose.models.MultipartUpload || mongoose.model('MultipartUpload', new Schema({
    _id: String, cloudName: String, bucketId: Schema.Types.ObjectId, key: String, type: String, headers: Object, meta: Object, touchedAt: Date,
  }));

  // ---------- Live classes ----------
  const Live = mongoose.models.Live || mongoose.model('Live', new Schema({
    cloudName: { type: String, required: true, index: true },
    publicId: { type: String, required: true, unique: true },      // "live_...": the recording gets the same one
    title: { type: String, required: true },
    visibility: { type: String, enum: ['public', 'private'], default: 'public' },
    startsAt: Date,                                                // announced to the students
    status: { type: String, enum: ['SCHEDULED', 'LIVE', 'ENDED'], default: 'SCHEDULED', index: true },
    startedAt: Date,
    endedAt: Date,
    recording: { type: String, enum: ['WAITING', 'SAVED', 'NONE'], index: true },
    streamHash: String,                                            // the secret in the OBS stream key
    streamEncrypted: String,
    maxHours: Number,                                              // from the plan
    atOnce: Number,
    maxStudents: Number,
    chat: { type: Boolean, default: true },
    muted: [String],                                               // students who may not write any more
    peak: { type: Number, default: 0 },                            // most students at the same time
  }, { timestamps: true }));

  const liveMessageSchema = new Schema({
    publicId: { type: String, required: true },
    student: String,                                               // who, see studentKey() in the Gateway. Empty = the teacher
    name: String,
    viewer: String,                                                // from the signed link. Only the teacher sees it
    text: String,
  }, { timestamps: true });
  liveMessageSchema.index({ publicId: 1, createdAt: -1 });
  const LiveMessage = mongoose.models.LiveMessage || mongoose.model('LiveMessage', liveMessageSchema);

  const LivePoll = mongoose.models.LivePoll || mongoose.model('LivePoll', new Schema({
    publicId: { type: String, required: true, index: true },
    question: String,
    options: [String],
    correct: Number,                                               // shown to students only when the poll is closed
    open: { type: Boolean, default: true },
  }, { timestamps: true }));

  const liveVoteSchema = new Schema({ pollId: Schema.Types.ObjectId, publicId: String, student: String, option: Number });
  liveVoteSchema.index({ pollId: 1, student: 1 }, { unique: true });    // one vote per student
  const LiveVote = mongoose.models.LiveVote || mongoose.model('LiveVote', liveVoteSchema);

  // Attendance
  const liveStudentSchema = new Schema({ publicId: String, student: String, name: String, viewer: String, seconds: { type: Number, default: 0 }, firstAt: Date, lastAt: Date });
  liveStudentSchema.index({ publicId: 1, student: 1 }, { unique: true });
  const LiveStudent = mongoose.models.LiveStudent || mongoose.model('LiveStudent', liveStudentSchema);

  return { Bucket, FilePart, MultipartUpload, StoredFile, Live, LiveMessage, LivePoll, LiveStudent, LiveVote, Account, ApiKey, EmailToken, Folder, Member, Payment, Subtitle, Usage, Video, VideoDay, Blob, Webhook, WebhookDelivery };
}