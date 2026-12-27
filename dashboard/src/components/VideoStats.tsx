import { useEffect, useState } from 'react';
import { api } from '../api';
import { formatDuration } from '../format';
import { BarChart } from './BarChart';
import { ErrorText } from './ui';

type Stats = { views: number; seconds: number; days: { day: string; views: number }[]; parts: number[] };

const nice = (day: string) => new Date(`${day}T12:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
// Round numbers for the axis: 4, 10, 20, 40, 100, ...
function ceiling(n: number) {
  if (n <= 4) return 4;
  const step = 10 ** Math.floor(Math.log10(n));
  return [1, 2, 4, 5, 10].map((f) => f * step).find((v) => v >= n && v % 2 === 0) ?? 10 * step;
}
function watchTime(seconds: number) {
  if (seconds < 60) return `${seconds} s`;
  if (seconds < 3600) return `${Math.round(seconds / 60)} min`;
  return `${(seconds / 3600).toFixed(1)} h`;
}

export function VideoStats({ publicId, duration }: { publicId: string; duration?: number }) {
  const [days, setDays] = useState(30);
  const [stats, setStats] = useState<Stats | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let old = false;
    api<Stats>(`/videos/${publicId}/stats?days=${days}`).then((s) => { if (!old) setStats(s); }).catch((err) => { if (!old) setError(err.message); });
    return () => { old = true; };
  }, [publicId, days]);

  const max = ceiling(Math.max(0, ...(stats?.days.map((d) => d.views) ?? [])));
  const reached = stats?.parts.map((n) => (stats.views ? Math.min(100, Math.round((n / stats.views) * 100)) : 0)) ?? [];
  const numbers = stats && [
    { label: 'Views', value: stats.views.toLocaleString() },
    { label: 'Watch time', value: watchTime(stats.seconds) },
    { label: 'Average per view', value: stats.views ? watchTime(Math.round(stats.seconds / stats.views)) : '–' },
  ];

  return (
    <section className="mt-14">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-4">
        <h2 className="text-lg font-medium">How it is watched</h2>
        <select aria-label="Time range" value={days} onChange={(e) => setDays(Number(e.target.value))} className="border border-neutral-700 bg-black px-3 py-2 text-sm">
          {[7, 30, 90].map((d) => <option key={d} value={d}>Last {d} days</option>)}
        </select>
      </div>
      <ErrorText message={error} />
      {stats && numbers && (
        <>
          <dl className="grid grid-cols-3 border border-neutral-800">
            {numbers.map((n) => (
              <div key={n.label} className="border-l border-neutral-800 p-4 first:border-l-0 sm:p-6">
                <dt className="text-sm text-neutral-400">{n.label}</dt><dd className="mt-1 text-2xl font-medium">{n.value}</dd>
              </div>
            ))}
          </dl>
          {stats.views === 0 ? (
            <p className="mt-6 text-sm text-neutral-400">No views in this time. Views are counted when somebody plays the video in the embed player.</p>
          ) : (
            <div className="mt-10 grid gap-12 lg:grid-cols-2">
              <BarChart
                title="Views per day" unit="Views" max={max} ticks={[String(max), String(max / 2), '0']}
                first={nice(stats.days[0].day)} last={nice(stats.days[stats.days.length - 1].day)}
                bars={stats.days.map((d) => ({ label: nice(d.day), value: d.views, text: `${nice(d.day)}: ${d.views} ${d.views === 1 ? 'view' : 'views'}` }))}
              />
              <BarChart
                title="How far people watch" unit="% of views" max={100} ticks={['100%', '50%', '0%']} first="0%" last="End"
                bars={reached.map((value, i) => {
                  const time = duration ? formatDuration((duration * i) / 20 || 0.01) : `${i * 5}%`;
                  return { label: time, value, text: `${value}% of views reached ${time}` };
                })}
              />
            </div>
          )}
          <p className="mt-8 text-sm text-neutral-400">Only plays in the embed player count, not your own plays in this dashboard. We count totals and never store who watched.</p>
        </>
      )}
    </section>
  );
}
