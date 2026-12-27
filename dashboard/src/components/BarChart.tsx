import { useState } from 'react';

export type Bar = { label: string; value: number; text: string };

// One series, so one colour and no legend. Hover, focus or touch shows the exact number; the table has them all.
export function BarChart({ title, bars, max, ticks, first, last, unit }: {
  title: string; bars: Bar[]; max: number; ticks: string[]; first: string; last: string; unit: string;
}) {
  const [at, setAt] = useState<number | null>(null);
  const shown = at === null ? null : bars[at];
  return (
    <figure>
      <figcaption className="flex min-h-6 flex-wrap items-baseline justify-between gap-x-4 text-sm">
        <span className="font-medium">{title}</span>
        <span className="tabular-nums text-neutral-300" aria-live="polite">{shown?.text}</span>
      </figcaption>
      <div className="mt-4 flex gap-3">
        <div className="flex h-44 flex-col justify-between text-right text-xs tabular-nums text-neutral-400" aria-hidden="true">
          {ticks.map((t, i) => <span key={i} className="-my-2">{t}</span>)}
        </div>
        <div className="relative h-44 min-w-0 flex-1 border-b border-neutral-600" onPointerLeave={() => setAt(null)}>
          <div className="pointer-events-none absolute inset-0 flex flex-col justify-between" aria-hidden="true">
            {ticks.map((_, i) => <span key={i} className={i === ticks.length - 1 ? '' : 'border-t border-neutral-900'} />)}
          </div>
          <div className="absolute inset-0 flex gap-0.5">
            {bars.map((b, i) => (
              <button
                key={b.label}
                type="button"
                aria-label={b.text}
                onPointerEnter={() => setAt(i)}
                onFocus={() => setAt(i)}
                onBlur={() => setAt(null)}
                onClick={() => setAt(i)}
                className="group flex h-full min-w-0 flex-1 items-end justify-center outline-none"
              >
                <span
                  className={`block w-full max-w-6 rounded-t-[3px] ${at === null || at === i ? 'bg-white' : 'bg-neutral-500'} group-focus-visible:outline-2 group-focus-visible:outline-offset-2 group-focus-visible:outline-white`}
                  style={{ height: b.value ? `max(2px, ${(Math.min(b.value, max) / max) * 100}%)` : 0 }}
                />
              </button>
            ))}
          </div>
        </div>
      </div>
      <p className="mt-2 flex justify-between pl-9 text-xs text-neutral-400"><span>{first}</span><span>{last}</span></p>
      <details className="mt-3 text-sm">
        <summary className="cursor-pointer text-neutral-400 hover:text-white">Show as table</summary>
        <div className="mt-3 max-h-64 overflow-y-auto border border-neutral-800">
          <table className="w-full text-left tabular-nums">
            <thead className="text-neutral-400"><tr><th className="px-4 py-2 font-normal">{first === '0%' ? 'Part of the video' : 'Day'}</th><th className="px-4 py-2 font-normal">{unit}</th></tr></thead>
            <tbody>{bars.map((b) => <tr key={b.label} className="border-t border-neutral-900"><td className="px-4 py-1.5">{b.label}</td><td className="px-4 py-1.5">{b.value}{unit.includes('%') && '%'}</td></tr>)}</tbody>
          </table>
        </div>
      </details>
    </figure>
  );
}
