// A made-up household for the tests, as of Sat Nov 28, 2026 (about 10:47 PM MST).
// Every name and amount in here is invented. It has the same shape as a real
// starter file: the same kinds of bills, schedules, flags and pay streams.
// Accounts are nicknames; there are no bank, card, loan or ticket identifiers
// in here, and there must never be.

import type {
  AmountStatus,
  AppData,
  Category,
  Goal,
  IncomeStream,
  Obligation,
  OccurrenceOverride,
  PayOverride,
  Schedule,
} from '../../src/lib/types';
import { overrideId } from '../../src/lib/actions';
import { builtInCategories } from '../../src/lib/empty';
import { COLLECTIONS, SCHEMA_VERSION, SEED_DEVICE, SEED_STAMP } from '../../src/lib/types';

export const SEED_LABEL = 'as of Nov 28, 2026, from the starter sheet';
export const SEED_DATE = '2026-11-28';
export const SEED_AS_OF = '2026-11-28T22:47';
/** How edited values name their source: "was $X (starter sheet, Nov 28)". */
export const SEED_SOURCE = 'starter sheet, Nov 28';

/** Dollars written the way they read ("1500.00") to integer cents. */
const c = (dollars: number): number => Math.round(dollars * 100);

const monthly = (day: number): Schedule => ({ type: 'monthly', day });

interface BillSeed {
  name: string;
  kind?: Obligation['kind'];
  amount: number;
  status?: AmountStatus;
  unknown?: boolean;
  confirm?: string;
  schedule: Schedule;
  notes?: string;
  late?: { afterDay: number; fee: number };
  changes?: Obligation['amountChanges'];
}

/**
 * Words that mark an imported bank row as one of the seed bills, and bills
 * that post later than usual. Used for match suggestions only.
 */
export const MATCH_WORDS: Record<string, string[]> = {
  'Rent, Maple Court': ['MAPLE', 'COURT'],
  'Northwind auto loan': ['NORTHWIND'],
  'Phone plan (Sam)': ['CELLCO', 'CELL-CO'],
  'After-school club': ['PINE RIDGE'],
  'Studio Pro': ['STUDIOPRO', 'STUDIO'],
  'Shield Insurance': ['SHIELD'],
  'Fiber Internet': ['FIBERNET', 'FIBER'],
  'Stream TV': ['STREAMTV'],
  'Orchid card': ['ORCHID'],
  'Summit card': ['SUMMIT', 'PEAKBANK'],
  'Tune Family': ['TUNE'],
  'Volt Connect': ['VOLT'],
  'Parcel Plus': ['PARCEL'],
  'Ink Refresh': ['INKWELL'],
  'Drive One': ['DRIVEONE'],
  Bookshelf: ['BOOKSHELF'],
  'Volt Payment': ['VOLT'],
  'Prairie Energy': ['PRAIRIE'],
  'Phone plan extra': ['CELLCO', 'CELL-CO'],
  'Harbor card': ['HARBOR'],
  'GameBox Plus': ['GAMEBOX'],
};
/** November rent posted on the 20th, so rent is matched up to 20 days after its due date. */
export const MATCH_DAYS_AFTER: Record<string, number> = { 'Rent, Maple Court': 20 };

// Known recurring: in the forecast. Sums to $2,917.77 a month.
export const KNOWN_RECURRING: BillSeed[] = [
  {
    name: 'Rent, Maple Court',
    amount: 1500.0,
    schedule: monthly(1),
    late: { afterDay: 8, fee: 75.0 },
    notes:
      'Includes parking. Paid from Sam’s check. The Oct and Nov posts were $1,580.40 and $1,574.10, about $75 over base, likely late fees.',
  },
  {
    name: 'Northwind auto loan',
    kind: 'loan',
    amount: 410.25,
    status: 'estimate',
    schedule: monthly(14),
    notes: 'Last actual; next amount unknown. November drafted early, on the 8th.',
  },
  { name: 'Phone plan (Sam)', amount: 180.4, schedule: monthly(8) },
  {
    name: 'After-school club',
    amount: 240.0,
    status: 'estimate',
    confirm: 'Date is a placeholder: it posts on school days, not a fixed day.',
    schedule: monthly(22),
    notes:
      'Posts as Pine Ridge School. About $30 a school day; a full school month could be about $600.',
  },
  { name: 'Studio Pro', kind: 'subscription', amount: 90.0, schedule: monthly(5) },
  {
    name: 'Shield Insurance',
    amount: 132.15,
    confirm: 'Confirm how often this bills.',
    schedule: monthly(8),
  },
  { name: 'Fiber Internet', amount: 95.3, schedule: monthly(8) },
  { name: 'Chirp Premium', kind: 'subscription', amount: 60.0, schedule: monthly(12) },
  { name: 'Stream TV', kind: 'subscription', amount: 72.5, schedule: monthly(30) },
  {
    name: 'Orchid card',
    kind: 'card',
    amount: 25.0,
    schedule: { type: 'twice-monthly', days: [13, 28] },
    notes: '$25.00 on the 13th and $25.00 on the 28th ($50 a month).',
  },
  { name: 'Summit card', kind: 'card', amount: 35.0, schedule: monthly(6) },
  { name: 'Tune Family', kind: 'subscription', amount: 18.75, schedule: monthly(14) },
  {
    name: 'Volt Connect',
    kind: 'subscription',
    amount: 12.4,
    schedule: monthly(20),
  },
  { name: 'Parcel Plus', kind: 'subscription', amount: 8.2, schedule: monthly(6) },
  { name: 'Cloud Alex', kind: 'subscription', amount: 1.49, schedule: monthly(19) },
  { name: 'Cloud Sam', kind: 'subscription', amount: 3.49, schedule: monthly(20) },
  { name: 'Ink Refresh', kind: 'subscription', amount: 5.1, schedule: monthly(25) },
  { name: 'Drive One', kind: 'subscription', amount: 1.49, schedule: monthly(17) },
  {
    name: 'Bookshelf',
    kind: 'subscription',
    amount: 1.25,
    schedule: monthly(19),
    notes: 'Promo price until Dec 19, 2026; then about $9.49 plus tax.',
    changes: [
      {
        from: '2026-12-19',
        amountCents: c(9.49),
        amountStatus: 'estimate',
        confirmNote: 'Confirm the with-tax amount.',
      },
    ],
  },
];

// May still be owed: in the forecast, flagged to confirm.
export const MAYBE_OWED: BillSeed[] = [
  {
    name: 'Volt Payment',
    kind: 'loan',
    amount: 480.0,
    status: 'confirm',
    confirm: 'Not seen on the Home Account for Oct 25 or Nov 25; may be paid elsewhere.',
    schedule: monthly(25),
  },
  {
    name: 'Prairie Energy',
    amount: 310.0,
    status: 'estimate',
    confirm: 'Not seen on the Home Account for Oct or Nov; may be paid another way.',
    schedule: monthly(22),
  },
];

// Left out of the forecast until turned on.
export const NOT_IN_FORECAST: BillSeed[] = [
  {
    name: 'Car tags renewal',
    kind: 'one-time',
    amount: 0,
    unknown: true,
    schedule: { type: 'once', date: '2026-12-01' },
    notes: 'One-time. Amount unknown: enter it when the notice is in hand.',
  },
  { name: 'Harbor card', kind: 'card', amount: 45.0, schedule: monthly(11), notes: 'Not seen posted.' },
  {
    name: 'Outfitter card (Sam)',
    kind: 'card',
    amount: 22.0,
    schedule: monthly(2),
    notes: 'Not seen posted.',
  },
  {
    name: 'GameBox Plus',
    kind: 'subscription',
    amount: 14.99,
    schedule: monthly(14),
    notes: 'Not seen this window.',
  },
  {
    name: 'Phone plan extra',
    amount: 85.2,
    schedule: monthly(2),
    notes: 'Posted once, on Nov 2.',
  },
  {
    name: 'Chirp add-ons (2 x $21.30)',
    kind: 'subscription',
    amount: 42.6,
    schedule: monthly(12),
    notes: 'Posted once, on Nov 13.',
  },
  {
    name: 'DREAM VISA',
    kind: 'card',
    amount: 31.0,
    schedule: monthly(1),
    notes: 'Seen once. Due day unknown; the 1st is a placeholder.',
  },
  {
    name: 'Budget auto insurance',
    amount: 290.0,
    schedule: monthly(9),
    notes: 'Likely lapsed.',
  },
  {
    name: 'Paws pet insurance',
    amount: 28.4,
    schedule: monthly(1),
    notes: 'Due day unknown; the 1st is a placeholder.',
  },
  { name: 'GameBox Pass', kind: 'subscription', amount: 7.99, schedule: monthly(8) },
  { name: 'UHD Plus', kind: 'subscription', amount: 7.99, schedule: monthly(12) },
  {
    name: 'Office Suite',
    kind: 'subscription',
    amount: 7.99,
    schedule: monthly(23),
    notes: 'Likely inactive.',
  },
];

export const CANCELLED = ['Cinema Max', 'Chat Plus', 'SuperBot Heavy'];

// Everyday (variable) spending, typical month.
// "color" is a palette slot name; the UI maps it to light and dark values.
const CATEGORY_SEED: { name: string; color: string; amount: number; everyday: boolean; children?: [string, number][] }[] = [
  { name: 'Housing / bills', color: 's1', amount: 3000.0, everyday: false },
  { name: 'Food / home', color: 's2', amount: 1200.0, everyday: true },
  {
    name: 'Misc',
    color: 'neutral',
    amount: 900.0,
    everyday: true,
    children: [
      ['Club card purchases', 250.0],
      ['Clothes', 220.0],
      ['Fitness', 200.0],
      ['Hobby shops', 180.0],
      ['Animals', 50.0],
    ],
  },
  { name: 'Memberships', color: 's3', amount: 450.0, everyday: false },
  { name: 'School / kids', color: 's4', amount: 260.0, everyday: false },
  { name: 'Dining out', color: 's5', amount: 210.0, everyday: true },
  { name: 'Money moved out', color: 's6', amount: 190.0, everyday: true },
  { name: 'Fuel / charging', color: 's7', amount: 130.0, everyday: true },
  { name: 'Bank fees', color: 's8', amount: 6.0, everyday: true },
];

export const EVERYDAY_MONTHLY_CENTS = c(2636.0);
export const EVERYDAY_DAILY_CENTS = c(86.6);

// Sam's landed checks: [dated Friday, landed date, amount].
const PAYCHECK_HISTORY: [string, string, number][] = [
  ['2026-10-09', '2026-10-07', 2400.0],
  ['2026-10-23', '2026-10-24', 1900.0],
  ['2026-11-06', '2026-11-04', 2300.0],
  ['2026-11-20', '2026-11-19', 2000.0],
];

// Alex's landed club money by pay week (Fri to Thu), check and tips
// combined: [Friday the week starts, amount]. The last one is still open.
export const COMBINED_WEEKS: [string, number][] = [
  ['2026-10-16', 250.0],
  ['2026-10-23', 400.0],
  ['2026-10-30', 520.0],
  ['2026-11-06', 900.0],
  ['2026-11-13', 640.0],
  ['2026-11-20', 560.0],
];
export const OPEN_WEEK: [string, number] = ['2026-11-27', 700.0];

/**
 * Suggested check / tips splits for the combined weeks (a deposited check is
 * pay, deposited cash is tips). Suggestions only: nothing is split until it
 * is chosen in the app. Amounts in cents.
 */
export const SPLIT_SUGGESTIONS: Record<string, { checkCents: number; tipsCents: number; note?: string }> = {
  '2026-10-16': { checkCents: 19000, tipsCents: 6000 },
  '2026-10-23': { checkCents: 37000, tipsCents: 3000 },
  '2026-10-30': { checkCents: 0, tipsCents: 52000, note: 'This Friday cash could be a cashed check, so confirm.' },
  '2026-11-06': { checkCents: 78000, tipsCents: 12000 },
  '2026-11-13': { checkCents: 52000, tipsCents: 12000 },
  '2026-11-20': { checkCents: 0, tipsCents: 56000, note: 'This Friday cash could be a cashed check, so confirm.' },
};
/** The open week has no full suggestion: the check is known, the deposit is not. */
export const OPEN_WEEK_HINT = 'Known so far: check $380.00 (Nov 27). The $320.00 deposit (Nov 28) could be check or tips, so there is no suggestion for it.';

/** Overrides get their natural ids, and every record the shared seed stamp. */
function finish(data: AppData): AppData {
  const out = {
    ...data,
    payOverrides: data.payOverrides.map((o) => ({ ...o, id: overrideId(o.streamId, o.datedDate) })),
    occurrenceOverrides: data.occurrenceOverrides.map((o) => ({ ...o, id: overrideId(o.obligationId, o.dueDate) })),
    snapshot: { ...data.snapshot, updatedAt: SEED_STAMP, updatedBy: SEED_DEVICE },
  } as AppData;
  for (const key of COLLECTIONS) {
    (out as unknown as Record<string, unknown>)[key] = (out[key] as object[]).map((r) => ({ ...r, updatedAt: SEED_STAMP, updatedBy: SEED_DEVICE }));
  }
  return out;
}

/**
 * The starting data. makeId gives the record ids (the app uses the fixed
 * seed sequence so every device agrees); deviceId names this device.
 */
export function buildSeed(makeId: () => string, deviceId = 'device'): AppData {
  const bill = (b: BillSeed, group: 'in' | 'off'): Obligation => ({
    id: makeId(),
    name: b.name,
    kind: b.kind ?? 'bill',
    amountCents: c(b.amount),
    amountStatus: b.status ?? (group === 'off' ? 'confirm' : 'confirmed'),
    ...(b.unknown ? { amountUnknown: true } : {}),
    ...(b.confirm ? { confirmNote: b.confirm } : {}),
    schedule: b.schedule,
    ...(b.changes ? { amountChanges: b.changes } : {}),
    ...(b.late ? { lateAfterDay: b.late.afterDay, lateFeeCents: c(b.late.fee) } : {}),
    includeInForecast: group === 'in',
    review: group === 'off' ? 'pending' : 'done',
    status: 'active',
    startDate: SEED_DATE,
    ...(MATCH_WORDS[b.name] ? { matchWords: MATCH_WORDS[b.name] } : {}),
    ...(MATCH_DAYS_AFTER[b.name] ? { matchDaysAfter: MATCH_DAYS_AFTER[b.name] } : {}),
    notes: b.notes ?? '',
  });

  const obligations: Obligation[] = [
    ...KNOWN_RECURRING.map((b) => bill(b, 'in')),
    ...MAYBE_OWED.map((b) => bill(b, 'in')),
    ...NOT_IN_FORECAST.map((b) => bill(b, 'off')),
    ...CANCELLED.map(
      (name): Obligation => ({
        id: makeId(),
        name,
        kind: 'subscription',
        amountCents: 0,
        amountStatus: 'confirmed',
        amountUnknown: true,
        schedule: monthly(1),
        includeInForecast: false,
        review: 'done',
        status: 'cancelled',
        startDate: SEED_DATE,
        notes: 'Cancelled.',
      }),
    ),
  ];
  const byName = (name: string) => obligations.find((o) => o.name === name)!;
  const volt = byName('Volt Payment');
  const prairie = byName('Prairie Energy');
  const orchid = byName('Orchid card');

  const occurrenceOverrides: OccurrenceOverride[] = [
    {
      id: makeId(),
      obligationId: volt.id,
      dueDate: '2026-11-25',
      status: 'open',
      confirmNote: 'Not seen on the Home Account. Still owed, or paid elsewhere?',
    },
    {
      id: makeId(),
      obligationId: volt.id,
      dueDate: '2026-10-25',
      status: 'open',
      confirmNote: 'May also be open, which would make the catch-up $960.',
    },
    {
      id: makeId(),
      obligationId: prairie.id,
      dueDate: '2026-10-22',
      status: 'open',
      amountCents: c(310.0),
      amountStatus: 'estimate',
      confirmNote: 'October bill, about $310. Not seen on the Home Account.',
    },
    {
      id: makeId(),
      obligationId: prairie.id,
      dueDate: '2026-11-22',
      status: 'open',
      amountCents: 0,
      amountUnknown: true,
      amountStatus: 'confirm',
      confirmNote: 'November bill, amount unknown. Not seen on the Home Account.',
    },
    {
      id: makeId(),
      obligationId: orchid.id,
      dueDate: '2026-11-28',
      status: 'unpaid',
      confirmNote: 'Not posted as of the snapshot.',
    },
  ];

  const paycheck: IncomeStream = {
    id: makeId(),
    owner: 'Sam',
    label: 'Sam paycheck',
    cadence: 'biweekly',
    anchorDate: '2026-11-20',
    landOffsetDays: 2,
    plannedCents: c(2150.0),
    amountStatus: 'estimate',
    includeInForecast: true,
    startDate: SEED_DATE,
    note: 'Average of the last four checks (about $4,658.33 a month at 26 checks a year). Range seen: $1,900.00 to $2,400.00. Usually lands the Wednesday before the dated Friday.',
  };
  const lounge: IncomeStream = {
    id: makeId(),
    owner: 'Alex',
    label: 'Alex club check',
    cadence: 'weekly',
    anchorDate: '2026-11-27',
    landOffsetDays: 0,
    plannedCents: c(310.0),
    amountStatus: 'estimate',
    includeInForecast: true,
    startDate: SEED_DATE,
    role: 'lounge-check',
    note: 'Paid Fridays for the Fri to Thu period that ended the day before. About $1,343.33 a month.',
  };
  const tips: IncomeStream = {
    id: makeId(),
    owner: 'Alex',
    label: 'Alex club cash tips',
    cadence: 'weekly',
    anchorDate: '2026-11-27',
    landOffsetDays: 0,
    plannedCents: c(235.0),
    amountStatus: 'estimate',
    includeInForecast: true,
    startDate: SEED_DATE,
    role: 'lounge-tips',
    note: 'Planned on Fridays with the check. About $1,018.33 a month.',
  };

  const payOverrides: PayOverride[] = [
    ...PAYCHECK_HISTORY.map(
      ([dated, landed, amount]): PayOverride => ({
        id: makeId(),
        streamId: paycheck.id,
        datedDate: dated,
        status: 'landed',
        actualCents: c(amount),
        actualLandDate: landed,
      }),
    ),
    ...COMBINED_WEEKS.map(
      ([friday, amount]): PayOverride => ({
        id: makeId(),
        streamId: lounge.id,
        datedDate: friday,
        status: 'landed',
        actualCents: c(amount),
        actualLandDate: friday,
        note: 'Check and tips combined for the week; split unknown.',
        combined: true,
        ...(SPLIT_SUGGESTIONS[friday]
          ? {
              suggestCheckCents: SPLIT_SUGGESTIONS[friday].checkCents,
              suggestTipsCents: SPLIT_SUGGESTIONS[friday].tipsCents,
              ...(SPLIT_SUGGESTIONS[friday].note ? { suggestNote: SPLIT_SUGGESTIONS[friday].note } : {}),
            }
          : {}),
      }),
    ),
    {
      id: makeId(),
      streamId: lounge.id,
      datedDate: OPEN_WEEK[0],
      status: 'landed',
      actualCents: c(OPEN_WEEK[1]),
      actualLandDate: OPEN_WEEK[0],
      note: 'So far: $380.00 check Nov 27 + $320.00 deposit Nov 28. Week still open. Check and tips combined.',
      combined: true,
      openWeek: true,
      splitHint: OPEN_WEEK_HINT,
    },
  ];

  const categories: Category[] = [];
  CATEGORY_SEED.forEach((cat, order) => {
    const id = makeId();
    categories.push({
      id,
      name: cat.name,
      color: cat.color,
      plannedCents: c(cat.amount),
      everyday: cat.everyday,
      order,
      originalCents: c(cat.amount),
    });
    (cat.children ?? []).forEach(([name, amount], childOrder) => {
      categories.push({
        id: makeId(),
        name,
        color: cat.color,
        parentId: id,
        plannedCents: c(amount),
        everyday: cat.everyday,
        order: childOrder,
        originalCents: c(amount),
      });
    });
  });
  const topSeeded = categories.filter((cat) => !cat.parentId);
  categories.push(...builtInCategories(topSeeded.length));

  const goals: Goal[] = [
    {
      id: makeId(),
      order: 1,
      tag: '1',
      name: 'Volt catch-up',
      targetCents: c(480.0),
      targetDate: '2026-12-11',
      stretchDate: '2026-12-18',
      altTargetCents: c(960.0),
      altNote: 'if Oct 25 is also open',
      savedCents: 0,
      fundedBy: 'both',
      amountStatus: 'confirm',
      confirmNote: 'Could be $960 if the Oct 25 payment is also open.',
      note: '',
    },
    {
      id: makeId(),
      order: 2,
      tag: '2',
      name: 'Pawn loan payoff',
      targetCents: c(900.0),
      targetDate: '2026-12-31',
      altTargetCents: c(1050.0),
      altDate: '2027-01-30',
      altNote: 'if paid in grace (last day)',
      savedCents: 0,
      fundedBy: 'Alex',
      amountStatus: 'confirm',
      confirmNote: 'Both amounts are from the Nov 6 notice, not a fresh quote.',
      note: 'Funded by Alex’s club pay.',
    },
    {
      id: makeId(),
      order: 3,
      tag: '3a',
      name: 'Rent for January on time',
      targetCents: c(1500.0),
      targetDate: '2027-01-08',
      savedCents: 0,
      fundedBy: 'Sam',
      amountStatus: 'confirmed',
      note: 'Before the late fee. Funded by Sam’s checks.',
    },
    {
      id: makeId(),
      order: 4,
      tag: '3b',
      name: 'Rent for February set aside',
      targetCents: c(1500.0),
      targetDate: '2027-01-29',
      savedCents: 0,
      fundedBy: 'both',
      amountStatus: 'confirmed',
      note: '',
    },
  ];

  return finish({
    schemaVersion: SCHEMA_VERSION,
    accounts: [
      {
        id: makeId(),
        nickname: 'Home Account',
        balanceCents: c(412.35),
        balanceAsOf: SEED_AS_OF,
        note: 'Joint. Net of pending card holds. Includes the $380.00 (Nov 27) and $320.00 (Nov 28) club deposits.',
      },
    ],
    streams: [paycheck, lounge, tips],
    payOverrides,
    obligations,
    occurrenceOverrides,
    goals,
    transactions: [],
    categories,
    categoryRules: [],
    importMappings: [],
    tips: [],
    tipReleases: [],
    matches: [],
    snapshot: {
      label: SEED_LABEL,
      source: SEED_SOURCE,
      incomeCents: c(7020.0),
      incomeByOwner: [
        { owner: 'Sam', cents: c(4658.33) },
        { owner: 'Alex', cents: c(2361.67) },
      ],
      outgoCents: c(6346.0),
      categories: topSeeded.map((cat) => ({ categoryId: cat.id, cents: cat.plannedCents })),
      netCents: c(674.0),
      altNetCents: -c(116.0),
      altNote: 'if Volt $480 and Prairie $310 are still owed',
    },
    settings: {
      horizonDays: 90,
      cushionCents: 0,
      includeEveryday: true,
      everydayDailyCents: EVERYDAY_DAILY_CENTS,
      everydayStatus: 'estimate',
      reminder: { on: true, days: 7, changes: 25 },
    },
    tombstones: [],
    device: { id: deviceId, name: '' },
    sync: { peers: {}, lastBackupAt: SEED_STAMP, changesSinceBackup: 0 },
    remote: { cursors: {}, versions: {}, outbox: [], devices: {} },
  });
}
