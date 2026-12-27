import express from 'express';
import { Folder, Video } from '../db.js';
import { requireLogin } from '../session.js';
import { ownerPlayToken } from '../playToken.js';
import { findFolder, isId } from '../folders.js';

export const libraryRouter = express.Router();
libraryRouter.use(express.json());

const PAGE = 48;
const visible = { status: { $ne: 'DELETING' } };

// What the dashboard shows about one video
const toRow = (v) => ({
  publicId: v.publicId,
  title: v.title,
  status: v.status,
  visibility: v.visibility ?? 'public',
  folderId: v.folderId,
  playToken: v.visibility === 'private' ? ownerPlayToken(v.cloudName, v.publicId) : undefined,
  size: v.totalSize,
  duration: v.source?.duration,
  qualities: (v.renditions || []).map((r) => r.name),
  error: v.error,
  createdAt: v.createdAt,
});

// ---------- Videos ----------
// GET /videos?folder=<id>|none & search=<text> & after=<next from the last answer>
libraryRouter.get('/videos', requireLogin, async (req, res) => {
  const { folder, search, after } = req.query;
  const filter = { cloudName: req.cloudName, ...visible };
  if (folder === 'none') filter.folderId = null;                 // null also matches "has no folder"
  else if (folder !== undefined) {
    if (!isId(folder)) return res.status(400).json({ error: 'Unknown folder' });
    filter.folderId = folder;
  }
  if (typeof search === 'string' && search.trim()) {
    const text = search.trim().slice(0, 100).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');   // plain text, not a pattern
    filter.$or = [{ title: { $regex: text, $options: 'i' } }, { publicId: search.trim().slice(0, 100) }];
  }
  if (isId(after)) filter._id = { $lt: after };

  const videos = await Video.find(filter).sort({ _id: -1 }).limit(PAGE + 1).lean();
  const page = videos.slice(0, PAGE);
  res.json({ videos: page.map(toRow), next: videos.length > PAGE ? String(page.at(-1)._id) : null });
});

libraryRouter.get('/videos/:publicId', requireLogin, async (req, res) => {
  const video = await Video.findOne({ cloudName: req.cloudName, publicId: req.params.publicId, ...visible }).lean();
  if (!video) return res.status(404).json({ error: 'Video not found' });
  res.json(toRow(video));
});

// Change the title, the folder (null = out of the folder) or who may watch
libraryRouter.patch('/videos/:publicId', requireLogin, async (req, res) => {
  const { visibility, title, folderId } = req.body ?? {};
  const set = {};
  const unset = {};
  if (visibility !== undefined) {
    if (!['public', 'private'].includes(visibility)) return res.status(400).json({ error: 'visibility must be public or private' });
    set.visibility = visibility;
  }
  if (title !== undefined) {
    if (typeof title !== 'string' || !title.trim()) return res.status(400).json({ error: 'The title cannot be empty' });
    set.title = title.trim().slice(0, 200);
  }
  if (folderId === null) unset.folderId = 1;
  else if (folderId !== undefined) {
    if (!await findFolder(req.cloudName, folderId)) return res.status(404).json({ error: 'Folder not found' });
    set.folderId = folderId;
  }
  if (!Object.keys(set).length && !Object.keys(unset).length) return res.status(400).json({ error: 'Nothing to change' });

  const video = await Video.findOneAndUpdate(
    { cloudName: req.cloudName, publicId: req.params.publicId, ...visible },
    { $set: set, $unset: unset },
    { returnDocument: 'after' },
  ).lean();
  if (!video) return res.status(404).json({ error: 'Video not found' });
  res.json(toRow(video));
});

// ---------- Folders ----------
const folderName = (body) => (typeof body?.name === 'string' ? body.name.trim().replace(/\s+/g, ' ').slice(0, 80) : '');
const MAX_FOLDERS = 500;

libraryRouter.get('/folders', requireLogin, async (req, res) => {
  const [folders, counts] = await Promise.all([
    Folder.find({ cloudName: req.cloudName }).sort({ name: 1 }).collation({ locale: 'en', numericOrdering: true }).lean(),
    Video.aggregate([{ $match: { cloudName: req.cloudName, ...visible } }, { $group: { _id: '$folderId', count: { $sum: 1 } } }]),
  ]);
  const count = new Map(counts.map((c) => [String(c._id), c.count]));
  res.json(folders.map((f) => ({ id: String(f._id), name: f.name, videos: count.get(String(f._id)) ?? 0 })));
});

const nameTaken = (error, res) => {
  if (error.code !== 11000) throw error;
  res.status(409).json({ error: 'You already have a folder with this name' });
};

libraryRouter.post('/folders', requireLogin, async (req, res) => {
  const name = folderName(req.body);
  if (!name) return res.status(400).json({ error: 'The folder needs a name' });
  if (await Folder.countDocuments({ cloudName: req.cloudName }) >= MAX_FOLDERS) return res.status(400).json({ error: `At most ${MAX_FOLDERS} folders` });
  try {
    const folder = await Folder.create({ cloudName: req.cloudName, name });
    res.status(201).json({ id: String(folder._id), name, videos: 0 });
  } catch (error) { nameTaken(error, res); }
});

libraryRouter.patch('/folders/:id', requireLogin, async (req, res) => {
  const name = folderName(req.body);
  if (!name) return res.status(400).json({ error: 'The folder needs a name' });
  if (!await findFolder(req.cloudName, req.params.id)) return res.status(404).json({ error: 'Folder not found' });
  try {
    await Folder.updateOne({ _id: req.params.id, cloudName: req.cloudName }, { name });
    res.json({ id: req.params.id, name });
  } catch (error) { nameTaken(error, res); }
});

// Deletes the folder only. Its videos stay, in no folder.
libraryRouter.delete('/folders/:id', requireLogin, async (req, res) => {
  if (!await findFolder(req.cloudName, req.params.id)) return res.status(404).json({ error: 'Folder not found' });
  await Video.updateMany({ cloudName: req.cloudName, folderId: req.params.id }, { $unset: { folderId: 1 } });
  await Folder.deleteOne({ _id: req.params.id, cloudName: req.cloudName });
  res.json({ deleted: req.params.id });
});
