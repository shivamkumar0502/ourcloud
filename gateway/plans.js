import fs from 'node:fs';

// Prices are in rupees. The dashboard and the home page read the same file.
export const PLANS = JSON.parse(fs.readFileSync(new URL('../shared/plans.json', import.meta.url), 'utf8'));
// More streaming for a paid plan that is used up: { gb, rupees }
export const EXTRA = JSON.parse(fs.readFileSync(new URL('../shared/extra.json', import.meta.url), 'utf8'));

const DAY = 24 * 3600 * 1000;
export const GRACE_MS = 7 * DAY;            // after the last paid day everything keeps working for a week
const LENGTH = { monthly: 30 * DAY, yearly: 365 * DAY };

export function planOf(account, now = Date.now()) {
  const end = account?.planExpiresAt ? new Date(account.planExpiresAt).getTime() : 0;
  const id = PLANS[account?.plan] && now < end + GRACE_MS ? account.plan : 'free';
  return { id, ...PLANS[id], ...(account?.storageLimitGb && { storageGb: account.storageLimitGb }) };
}

// What a payment changes. Returns { error } if this purchase makes no sense.
export function purchase(account, plan, period, now = Date.now()) {
  const end = account.planExpiresAt ? new Date(account.planExpiresAt).getTime() : 0;
  const left = Math.max(0, end - now);
  const old = left > 0 ? PLANS[account.plan] : null;
  if (old && old.monthly > PLANS[plan].monthly) {
    return { error: `Your ${old.name} plan is paid until ${new Date(end).toISOString().slice(0, 10)}. You can change to ${PLANS[plan].name} after that` };
  }
  // Same plan: the paid days stay. Bigger plan: they are worth fewer, more expensive days.
  const kept = old ? left * (old.monthly / PLANS[plan].monthly) : 0;
  return { plan, planExpiresAt: new Date(now + kept + LENGTH[period]) };
}
