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
    storageLimitGb: Number,              // empty = the normal limit (STORAGE_LIMIT_GB)
  }, { timestamps: true }));

  // Links we sent by email. MongoDB deletes them by itself after expiresAt.
  const emailTokenSchema = new Schema({
    hash: { type: String, required: true, unique: true },
    kind: { type: String, enum: ['verify', 'reset'], required: true },
    accountId: { type: Schema.Types.ObjectId, required: true, index: true },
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

  return { Account, ApiKey, EmailToken, Video, Blob };
}