import raw from '../../shared/plans.json';
import extra from '../../shared/extra.json';

// The same file the Gateway uses, so the page can never show another price than we charge
export type PlanId = keyof typeof raw;
export type Period = 'monthly' | 'yearly';
export const PLANS = raw;
export const PLAN_IDS: PlanId[] = ['free', 'starter', 'pro', 'business'];
export const RECOMMENDED: PlanId = 'pro';
export const EXTRA = extra;                 // more streaming for a paid plan

export const rupees = (n: number) => `₹${n.toLocaleString('en-IN')}`;
const size = (gb: number) => (gb >= 1000 ? `${gb / 1000} TB` : `${gb} GB`);

const count = (n: number) => n.toLocaleString('en-IN');
const hours = (n: number) => `${n} ${n === 1 ? 'hour' : 'hours'}`;
export const perMonth = (id: PlanId, period: Period) => (period === 'monthly' ? PLANS[id].monthly : Math.round(PLANS[id].yearly / 12));

export const FOR_WHOM: Record<PlanId, string> = {
  free: 'Try it, or show it in your portfolio.',
  starter: 'One teacher or a small app.',
  pro: 'A coaching institute with full courses.',
  business: 'Several branches, or daily live classes.',
};

// The short list on the cards. Everything else is in the table.
export const included = (id: PlanId) => [
  `${size(PLANS[id].storageGb)} storage`,
  `${size(PLANS[id].streamingGb)} streaming a month`,
  `Live classes with ${count(PLANS[id].liveStudents)} students`,
  `${count(PLANS[id].subtitleMinutes)} minutes of AI subtitles a month`,
  PLANS[id].members === 1 ? 'You and 1 team member' : `You and ${PLANS[id].members} team members`,
];

const GB_PER_HOUR = 0.7;                     // 480p with sound
const all = () => true as const;
export const COMPARE: { title: string; rows: { label: string; value: (id: PlanId) => string | true }[] }[] = [
  { title: 'Videos', rows: [
    { label: 'Storage for videos and files, counted as you upload them', value: (id) => size(PLANS[id].storageGb) },
    { label: 'Biggest file', value: (id) => size(PLANS[id].maxUploadGb) },
    { label: 'Up to 1080p, in four sizes', value: all },
    { label: 'Folders and statistics', value: all },
  ] },
  { title: 'Buckets for any file', rows: [
    { label: 'Buckets', value: (id) => String(PLANS[id].buckets) },
    { label: 'Works with S3 programs', value: all },
    { label: 'Public files and links that expire', value: all },
  ] },
  { title: 'Watching', rows: [
    { label: 'Streaming and downloads a month', value: (id) => size(PLANS[id].streamingGb) },
    { label: 'About so many hours watched in 480p', value: (id) => count(Math.round(PLANS[id].streamingGb / GB_PER_HOUR / 10) * 10) },
    { label: `Add ${extra.gb} GB for ${rupees(extra.rupees)}`, value: (id) => (id === 'free' ? '–' : true) },
    { label: 'Private videos and watermark', value: all },
    { label: 'Player for your website', value: all },
  ] },
  { title: 'Live classes', rows: [
    { label: 'Students in one class', value: (id) => count(PLANS[id].liveStudents) },
    { label: 'Length of one class', value: (id) => hours(PLANS[id].liveHours) },
    { label: 'Classes at the same time', value: (id) => String(PLANS[id].liveAtOnce) },
    { label: 'Chat, polls, attendance and recording', value: all },
  ] },
  { title: 'Work', rows: [
    { label: 'AI subtitles, minutes a month', value: (id) => count(PLANS[id].subtitleMinutes) },
    { label: 'Team members besides you', value: (id) => String(PLANS[id].members) },
    { label: 'API keys, SDK and webhooks', value: all },
  ] },
];
