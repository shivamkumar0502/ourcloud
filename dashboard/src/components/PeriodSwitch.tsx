import type { Period } from '../plans';

export function PeriodSwitch({ period, onChange }: { period: Period; onChange: (period: Period) => void }) {
  return (
    <div role="group" aria-label="Pay monthly or yearly" className="inline-flex border border-neutral-700 text-base">
      {(['monthly', 'yearly'] as const).map((p) => (
        <button
          key={p}
          type="button"
          aria-pressed={period === p}
          onClick={() => onChange(p)}
          className={`cursor-pointer px-4 py-2 transition ${period === p ? 'bg-white text-black' : 'text-neutral-300 hover:text-white'}`}
        >
          {p === 'monthly' ? 'Monthly' : 'Yearly, 2 months free'}
        </button>
      ))}
    </div>
  );
}
