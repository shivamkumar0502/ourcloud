import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import type { Me } from '../api';
import { formatBytes, formatDate } from '../format';
import { EXTRA, FOR_WHOM, included, perMonth, PLAN_IDS, PLANS, RECOMMENDED, rupees } from '../plans';
import type { Period, PlanId } from '../plans';
import { payWithRazorpay } from '../razorpay';
import type { Order } from '../razorpay';
import { PlanTable } from '../components/PlanTable';
import { PeriodSwitch } from '../components/PeriodSwitch';
import { Button, ErrorText, PageHeader, UsageBar } from '../components/ui';

type BillingInfo = {
  enabled: boolean;
  testMode: boolean;
  plan: PlanId;
  expiresAt?: string;
  payments: { paymentId: string; plan: PlanId | 'extra'; period?: Period; gb?: number; rupees: number; paidAt: string }[];
};

export function Billing() {
  const [info, setInfo] = useState<BillingInfo | null>(null);
  const [me, setMe] = useState<Me | null>(null);
  const [period, setPeriod] = useState<Period>('monthly');
  const [busy, setBusy] = useState<PlanId | 'extra' | null>(null);
  const [error, setError] = useState('');
  const [done, setDone] = useState('');

  const load = useCallback(async () => {
    const [billing, account] = await Promise.all([api<BillingInfo>('/billing'), api<Me>('/accounts/me')]);
    setInfo(billing);
    setMe(account);
  }, []);
  useEffect(() => { load().catch((err) => setError(err.message)); }, [load]);

  async function buy(plan: PlanId | 'extra') {
    setError('');
    setDone('');
    setBusy(plan);
    try {
      const payment = await payWithRazorpay(await api<Order>('/billing/order', { method: 'POST', body: plan === 'extra' ? { plan } : { plan, period } }));
      if (!payment) return;                                        // window closed, nothing was paid
      await api('/billing/verify', { method: 'POST', body: payment });
      await load();
      setDone(plan === 'extra' ? `Payment received. ${EXTRA.gb} GB of streaming were added.` : `Payment received. Your ${PLANS[plan].name} plan is active.`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  const current = info?.plan ?? 'free';
  const over = info?.expiresAt ? new Date(info.expiresAt) < new Date() : false;

  return (
    <>
      <PageHeader title="Billing" description="Your plan, your usage and your payments." />
      <ErrorText message={error} />
      {done && <p role="status" className="mb-6 bg-white px-4 py-3 text-sm text-black">{done}</p>}
      {info?.testMode && <p className="mb-6 border border-neutral-700 px-4 py-3 text-sm">Test mode: payments here do not take real money.</p>}
      {info && current !== 'free' && over && (
        <p className="mb-6 border border-white px-4 py-3 text-sm">
          Your {PLANS[current].name} plan ended on {formatDate(info.expiresAt)}. Everything keeps working for 7 days. Renew it to keep your limits.
        </p>
      )}

      {me && (
        <section className="mb-12 grid gap-6 sm:grid-cols-2">
          <UsageBar label="Storage" used={me.storage.used} limit={me.storage.limit} />
          <UsageBar label="Streaming this month" used={me.streaming.used} limit={me.streaming.limit} />
          {me.plan.id !== 'free' && (
            <div className="flex flex-wrap items-center justify-between gap-4 border border-neutral-800 px-5 py-4 sm:col-span-2">
              <p className="text-sm">
                Need more streaming? Add {EXTRA.gb} GB for {rupees(EXTRA.rupees)}. It is used only after your plan is used up, and stays until then.
                {me.streaming.extra > 0 && <span className="text-neutral-400"> You have {formatBytes(me.streaming.extra)} left.</span>}
              </p>
              <Button variant="outline" disabled={!info?.enabled || busy !== null} onClick={() => buy('extra')}>{busy === 'extra' ? 'Opening payment…' : `Add ${EXTRA.gb} GB`}</Button>
            </div>
          )}
        </section>
      )}

      <div className="mb-5 flex flex-wrap items-center justify-between gap-4">
        <h2 className="text-lg font-medium">Plans</h2>
        <PeriodSwitch period={period} onChange={setPeriod} />
      </div>
      <div className="grid overflow-hidden border border-neutral-800 sm:grid-cols-2 lg:grid-cols-4">
        {PLAN_IDS.map((id) => {
          const mine = info !== null && current === id;
          const smaller = PLANS[id].monthly < PLANS[current].monthly && !over;
          return (
            <article key={id} className="flex flex-col -mb-px -mr-px border-b border-r border-neutral-800 p-5">
              <h3 className="flex items-center gap-3 text-lg font-medium">
                {PLANS[id].name}
                {mine && <span className="bg-white px-2 py-0.5 text-xs font-normal text-black">Your plan</span>}
                {!mine && id === RECOMMENDED && <span className="border border-neutral-500 px-2 py-0.5 text-xs font-normal">Recommended</span>}
              </h3>
              <p className="mt-1 text-sm text-neutral-400 sm:min-h-10">{FOR_WHOM[id]}</p>
              <p className="mt-6 text-3xl font-semibold tabular-nums">
                {rupees(perMonth(id, period))}<span className="text-sm font-normal text-neutral-400"> a month</span>
              </p>
              <p className="mt-1 text-sm text-neutral-400">{id === 'free' ? 'No card needed' : period === 'monthly' ? 'paid for 30 days' : `${rupees(PLANS[id].yearly)} paid once for a year`}</p>
              <ul className="mb-8 mt-6 space-y-2 text-sm text-neutral-300">{included(id).map((line) => <li key={line}>{line}</li>)}</ul>
              <div className="mt-auto">
                {id === 'free' ? null : (
                  <Button variant={mine ? 'outline' : 'solid'} disabled={!info?.enabled || busy !== null || smaller} onClick={() => buy(id)} className="w-full">
                    {busy === id ? 'Opening payment…' : mine ? `Add ${period === 'monthly' ? '30 days' : 'a year'}` : `Choose ${PLANS[id].name}`}
                  </Button>
                )}
                {mine && id !== 'free' && <p className="mt-3 text-sm text-neutral-400">Paid until {formatDate(info?.expiresAt)}</p>}
              </div>
            </article>
          );
        })}
      </div>
      <p className="mt-4 max-w-2xl text-sm text-neutral-400">
        {info && !info.enabled
          ? 'Payments are not set up yet, so plans cannot be bought at the moment.'
          : 'You pay once for the time you choose, with UPI, card or net banking. Nothing is charged again by itself. If you move to a bigger plan, your remaining days are converted.'}
      </p>

      <h2 className="mb-5 mt-12 text-lg font-medium">Compare the plans</h2>
      <PlanTable current={current} />

      {info && info.payments.length > 0 && (
        <section className="mt-12">
          <h2 className="mb-5 text-lg font-medium">Payments</h2>
          <div className="overflow-x-auto border border-neutral-800">
            <table className="w-full min-w-[560px] text-left text-sm">
              <thead className="text-neutral-400"><tr>{['Date', 'Plan', 'Amount', 'Payment ID'].map((h) => <th key={h} className="border-b border-neutral-800 px-5 py-3 font-normal">{h}</th>)}</tr></thead>
              <tbody>
                {info.payments.map((p) => (
                  <tr key={p.paymentId}>
                    <td className="px-5 py-3">{formatDate(p.paidAt)}</td>
                    <td className="px-5 py-3">{p.plan === 'extra' ? `${p.gb} GB extra streaming` : `${PLANS[p.plan].name}, ${p.period}`}</td>
                    <td className="px-5 py-3 tabular-nums">{rupees(p.rupees)}</td>
                    <td className="px-5 py-3 font-mono text-xs">{p.paymentId}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </>
  );
}
