import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { api } from '../api';
import type { Me, Visibility } from '../api';
import { formatBytes } from '../format';
import { Button, Card, CodeBlock, ErrorText, Input, PageHeader } from '../components/ui';

type Bucket = { name: string; visibility: Visibility; files: number; bytes: number };

const PROGRAMS = {
  'Node.js': (url: string) => `// npm install @aws-sdk/client-s3
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';

const s3 = new S3Client({
  endpoint: '${url}',
  region: 'auto',
  forcePathStyle: true,
  credentials: { accessKeyId: process.env.API_KEY, secretAccessKey: process.env.API_SECRET },
});
await s3.send(new PutObjectCommand({ Bucket: 'my-files', Key: 'notes/chapter-1.pdf', Body: pdf, ContentType: 'application/pdf' }));`,
  Python: (url: string) => `# pip install boto3
import boto3, os

s3 = boto3.client('s3', endpoint_url='${url}', region_name='auto',
    aws_access_key_id=os.environ['API_KEY'], aws_secret_access_key=os.environ['API_SECRET'])
s3.upload_file('chapter-1.pdf', 'my-files', 'notes/chapter-1.pdf')`,
  Terminal: (url: string) => `# pip install awscli
export AWS_ACCESS_KEY_ID=ak_...
export AWS_SECRET_ACCESS_KEY=sk_...
export AWS_DEFAULT_REGION=auto

aws --endpoint-url ${url} s3 cp chapter-1.pdf s3://my-files/notes/
aws --endpoint-url ${url} s3 ls s3://my-files/notes/`,
};

export function Buckets() {
  const navigate = useNavigate();
  const [data, setData] = useState<{ endpoint: string; buckets: Bucket[] } | null>(null);
  const [role, setRole] = useState<Me['role']>('editor');
  const [name, setName] = useState('');
  const [visibility, setVisibility] = useState<Visibility>('private');
  const [program, setProgram] = useState<keyof typeof PROGRAMS>('Node.js');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => api<{ endpoint: string; buckets: Bucket[] }>('/buckets').then(setData).catch((err) => setError(err.message)), []);
  useEffect(() => { void load(); api<Me>('/accounts/me').then((me) => setRole(me.role)).catch(() => {}); }, [load]);

  async function create(event: FormEvent) {
    event.preventDefault();
    setError('');
    setBusy(true);
    try {
      await api('/buckets', { method: 'POST', body: { name, visibility } });
      navigate(`/buckets/${name}`);
    } catch (err) { setError((err as Error).message); setBusy(false); }
  }

  return (
    <>
      <PageHeader title="Buckets" description="Store any file: notes, images, PDFs, backups. They work with programs made for S3." />
      <ErrorText message={error} />

      {role !== 'editor' && (
        <Card>
          <form onSubmit={create}>
            <div className="grid gap-5 sm:grid-cols-2">
              <Input label="Name of the bucket" required minLength={3} maxLength={63} pattern="[a-z0-9][a-z0-9\-]+[a-z0-9]" title="Small letters, numbers and -" placeholder="my-files" value={name} onChange={(e) => setName(e.target.value.toLowerCase().replace(/[\s_]/g, '-'))} hint="Small letters, numbers and -. It cannot be changed later." />
              <label className="block text-sm">
                <span className="text-neutral-500">Who can open the files</span>
                <select value={visibility} onChange={(e) => setVisibility(e.target.value as Visibility)} className="mt-2 w-full border border-neutral-800 bg-black px-3 py-3">
                  <option value="private">Private: only with a link that expires</option>
                  <option value="public">Public: anyone with the link</option>
                </select>
              </label>
            </div>
            <Button type="submit" className="mt-6" disabled={busy}>Create bucket</Button>
          </form>
        </Card>
      )}

      {data && (data.buckets.length === 0 ? <p className="mt-10 text-sm text-neutral-400">No buckets yet.</p> : (
        <ul className="mt-10 border-t border-neutral-800">
          {data.buckets.map((b) => (
            <li key={b.name} className="border-b border-neutral-800">
              <Link to={`/buckets/${b.name}`} className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1 py-4 hover:bg-neutral-950">
                <span className="min-w-0 break-all font-medium">{b.name}</span>
                <span className="text-sm text-neutral-400">{b.visibility === 'public' ? 'Public' : 'Private'}, {b.files.toLocaleString('en-IN')} {b.files === 1 ? 'file' : 'files'}{b.bytes > 0 && `, ${formatBytes(b.bytes)}`}</span>
              </Link>
            </li>
          ))}
        </ul>
      ))}

      {data && (
        <section className="mt-14">
          <h2 className="text-lg font-medium">Use it from your own program</h2>
          <p className="mb-5 mt-2 max-w-2xl text-sm text-neutral-400">
            Most programs made for S3 work. Take the API key as access key and the API secret as secret{role !== 'editor' && <> (<Link to="/keys" className="text-white underline underline-offset-4">create one</Link>)</>}. The region can be anything, and the address style is "path".
          </p>
          <div role="group" aria-label="Program" className="mb-3 inline-flex border border-neutral-700 text-sm">
            {(Object.keys(PROGRAMS) as (keyof typeof PROGRAMS)[]).map((p) => <button key={p} type="button" aria-pressed={program === p} onClick={() => setProgram(p)} className={`cursor-pointer px-4 py-2 ${program === p ? 'bg-white text-black' : 'text-neutral-300 hover:text-white'}`}>{p}</button>)}
          </div>
          <CodeBlock code={PROGRAMS[program](data.endpoint)} />
        </section>
      )}
    </>
  );
}
