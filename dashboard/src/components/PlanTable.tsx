import { Fragment } from 'react';
import { COMPARE, PLAN_IDS, PLANS } from '../plans';
import type { PlanId } from '../plans';

// Every limit side by side. On a phone it scrolls sideways, and the first column stays.
export function PlanTable({ current }: { current?: PlanId }) {
  const first = 'sticky left-0 z-10 bg-black py-2.5 pr-4 text-left font-normal';
  return (
    <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Comparison of the plans">
      <table className="w-full min-w-[660px] border-collapse text-base">
        <thead>
          <tr className="border-b-2 border-white">
            <th scope="col" className={`${first} w-[34%]`}><span className="sr-only">Feature</span></th>
            {PLAN_IDS.map((id) => <th key={id} scope="col" className="px-3 py-2.5 text-left font-semibold">{PLANS[id].name}{id === current && <span className="block text-sm font-normal text-neutral-400">Your plan</span>}</th>)}
          </tr>
        </thead>
        <tbody>
          {COMPARE.map((group) => (
            <Fragment key={group.title}>
              <tr><th scope="colgroup" colSpan={5} className="pb-2 pt-7 text-left font-semibold"><span className="sticky left-0">{group.title}</span></th></tr>
              {group.rows.map((row) => (
                <tr key={row.label} className="border-t border-neutral-800">
                  <th scope="row" className={`${first} max-w-44 text-neutral-300`}>{row.label}</th>
                  {PLAN_IDS.map((id) => {
                    const value = row.value(id);
                    return <td key={id} className="px-3 py-2.5 tabular-nums">{value === true ? <span role="img" aria-label="Included">✓</span> : value === '–' ? <span aria-label="Not included" className="text-neutral-500">–</span> : value}</td>;
                  })}
                </tr>
              ))}
            </Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
}
