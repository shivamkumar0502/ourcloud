import { useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../api';
import type { VideoRow } from '../api';
import { Button, ErrorText } from './ui';

export function DeleteDialog({ video, onClose, onDeleted }: { video: VideoRow; onClose: () => void; onDeleted: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  async function remove() {
    setBusy(true);
    setError('');
    try {
      await api(`/videos/${video.publicId}`, { method: 'DELETE' });
      onDeleted();
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) return onDeleted();   // already deleted in another tab
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <dialog
      ref={dialog}
      aria-labelledby="delete-title"
      onCancel={(e) => { e.preventDefault(); if (!busy) onClose(); }}
      className="m-auto w-[calc(100%-2rem)] max-w-md border border-neutral-700 bg-black p-6 text-white backdrop:bg-black/85"
    >
      <h2 id="delete-title" className="text-lg font-medium">Delete this video?</h2>
      <p className="mb-6 mt-3 text-sm text-neutral-300">
        <span className="break-all font-medium text-white">{video.title || video.publicId}</span> will stop playing everywhere,
        including on websites that use its link. This cannot be undone.
      </p>
      <ErrorText message={error} />
      <div className="flex gap-3">
        <Button autoFocus variant="outline" disabled={busy} onClick={onClose}>Keep video</Button>
        <Button disabled={busy} onClick={remove}>{busy ? 'Deleting…' : 'Delete video'}</Button>
      </div>
    </dialog>
  );
}
