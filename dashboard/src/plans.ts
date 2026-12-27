import raw from '../../shared/plans.json';

// The same file the Gateway uses, so the page can never show another price than we charge
export type PlanId = keyof typeof raw;
export type Period = 'monthly' | 'yearly';
export const PLANS = raw;
export const PLAN_IDS: PlanId[] = ['free', 'starter', 'pro'];

export const rupees = (n: number) => `₹${n.toLocaleString('en-IN')}`;
const size = (gb: number) => (gb >= 1000 ? `${gb / 1000} TB` : `${gb} GB`);

export const FOR_WHOM: Record<PlanId, string> = {
  free: 'Try it, or show it in your portfolio.',
  starter: 'One teacher or a small app.',
  pro: 'A coaching institute with full courses.',
};

export const included = (id: PlanId) => [
  `${size(PLANS[id].storageGb)} of uploaded videos`,
  `${size(PLANS[id].streamingGb)} of streaming a month`,
  `Videos up to ${size(PLANS[id].maxUploadGb)} each`,
  `Live classes up to ${PLANS[id].liveHours} ${PLANS[id].liveHours === 1 ? 'hour' : 'hours'} with ${PLANS[id].liveStudents.toLocaleString('en-IN')} students`,
  `AI subtitles for ${PLANS[id].subtitleMinutes} minutes of video a month`,
  `${PLANS[id].members} team ${PLANS[id].members === 1 ? 'member' : 'members'} besides you`,
];
