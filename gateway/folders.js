import { Folder } from './db.js';

export const isId = (id) => typeof id === 'string' && /^[0-9a-f]{24}$/.test(id);

// Always with the cloud name: a folder of somebody else does not exist for you
export const findFolder = async (cloudName, id) => (isId(id) ? Folder.findOne({ _id: id, cloudName }).lean() : null);
