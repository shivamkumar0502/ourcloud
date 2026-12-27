import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { api } from '../api';
import type { Folder } from '../api';
import { Button, ErrorText, Input } from './ui';

// Create or rename
export function FolderDialog({ folder, onClose, onSaved }: { folder?: Folder; onClose: () => void; onSaved: (id: string) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [name, setName] = useState(folder?.name ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const saved = await api<{ id: string }>(folder ? `/folders/${folder.id}` : '/folders', { method: folder ? 'PATCH' : 'POST', body: { name } });
      onSaved(saved.id);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <dialog ref={dialog} aria-labelledby="folder-title" onCancel={(e) => { e.preventDefault(); onClose(); }} className="m-auto w-[calc(100%-2rem)] max-w-md border border-neutral-700 bg-black p-6 text-white backdrop:bg-black/85">
      <form onSubmit={save}>
        <h2 id="folder-title" className="mb-5 text-lg font-medium">{folder ? 'Rename folder' : 'New folder'}</h2>
        <Input label="Name" required autoFocus maxLength={80} placeholder="Class 10 Physics" value={name} onChange={(e) => setName(e.target.value)} />
        <div className="mt-6"><ErrorText message={error} /></div>
        <div className="flex gap-3">
          <Button type="submit" disabled={busy || !name.trim()}>{folder ? 'Save name' : 'Create folder'}</Button>
          <Button variant="outline" type="button" onClick={onClose}>Cancel</Button>
        </div>
      </form>
    </dialog>
  );
}
