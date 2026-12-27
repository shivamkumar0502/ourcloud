// Deletes every stored byte of one video: chunks, playlists, thumbnail and HLS parts, on every node.
// Returns true when nothing is left. If a node could not be reached, its records stay, so the next try finishes the job.
export async function purgeVideo({ Blob, cluster, cloudName, publicId }) {
  // First tell the repair job to keep its hands off, or it would rebuild what we delete
  await Blob.updateMany({ cloudName, publicId }, { deleting: true });
  const blobs = await Blob.find({ cloudName, publicId }).lean();
  let clean = true;

  const queue = [...blobs];
  const worker = async () => {
    while (queue.length) {
      const blob = queue.shift();
      const files = blob.scheme === 'ec'
        ? (blob.pieces ?? []).filter((p) => p.node).map((p) => [p.node, `${blob.key}/p${p.index}`])
        : (blob.nodes ?? []).map((node) => [node, blob.key]);
      const gone = await Promise.all(files.map(([node, key]) => cluster.remove(node, key)));
      if (gone.every(Boolean)) await Blob.deleteOne({ _id: blob._id });
      else clean = false;
    }
  };
  await Promise.all(Array.from({ length: 10 }, worker));   // 10 at a time: people watching videos come first
  return clean;
}
