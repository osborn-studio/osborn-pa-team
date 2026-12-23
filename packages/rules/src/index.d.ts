export const DEFAULT_TIMEZONE: "Asia/Shanghai";
type Instant = string | number | Date;
type DateInput = Instant | null | undefined;

export function wallParts(ms: Instant, tz?: string): {
  date: string;
  hour: number;
  minute: number;
  second: number;
  weekday: number;
  day: number;
};
export function toInstant(value: DateInput): number | null;
export function toLocalDate(value: DateInput, tz?: string): string | null;
export function addDays(dateIso: string, days: number): string;
export function diffDays(fromIso: string, toIso: string): number;
export function daysUntil(value: DateInput, now: Instant, tz?: string): number | null;
export function weekdayOf(dateIso: string): number;
export function wallToInstant(localDateTime: string, tz?: string): number | null;

interface BlockTimes {
  startMs?: number | null;
  endMs?: number | null;
}
interface CalendarBlock extends BlockTimes {
  allDay?: boolean;
  allDayStart?: DateInput;
  allDayEnd?: DateInput;
  date?: DateInput;
  endDate?: DateInput;
}
export function withBlockTimes<T extends CalendarBlock>(block: T, tz?: string): Omit<T, keyof BlockTimes> & BlockTimes;

export const PROJECT_RULE_VERSION: "project-priority@1";
export const GOAL_RULE_VERSION: "goal-priority@1";
export const GOAL_DEFAULTS: Readonly<{ importanceManual: 50; urgencyManual: 35 }>;
export const QUADRANT_THRESHOLD: 50;
export const QUADRANTS: readonly [
  "important_urgent", "important_not_urgent", "not_important_urgent", "not_important_not_urgent",
];
export const TIERS: readonly ["P0", "P1", "P2", "P3"];
export type Quadrant = typeof QUADRANTS[number];
export type Tier = typeof TIERS[number];

type NumericInput = number | string | null | undefined;
export interface GoalInput {
  importanceManual?: NumericInput;
  urgencyManual?: NumericInput;
}
export interface StakeholderInput {
  influence?: NumericInput;
  sentiment?: "supportive" | "neutral" | "blocked" | null;
  nextTouchpoint?: DateInput;
}
export interface ProjectInput extends GoalInput {
  dueDate?: DateInput;
  nextReview?: DateInput;
  attentionState?: "active" | "watch" | "parked" | "archived";
  stakeholders?: readonly StakeholderInput[];
  pinnedQuadrant?: Quadrant | null;
  pinnedTier?: Tier | null;
}
interface Priority {
  importance: number;
  urgency: number;
  score: number;
  quadrant: Quadrant;
  tier: Tier;
}
export interface GoalScore extends Priority {
  ruleVersion: typeof GOAL_RULE_VERSION;
}
export interface ProjectScore extends Priority {
  ruleVersion: typeof PROJECT_RULE_VERSION;
  deadlinePressure: number;
  staleReviewPressure: number;
  stakeholderHeatPerPerson: number[];
  stakeholderHeatSum: number;
  stakeholderHeat: number;
  cooldown: number;
  dynamicUrgency: number;
  derivedQuadrant: Quadrant;
  quadrantPinned: boolean;
  derivedTier: Tier;
  tierPinned: boolean;
}
export function clamp100(value: unknown): number;
export function deriveQuadrant(importance: NumericInput, urgency: NumericInput): Quadrant;
export function deriveTier(score: number, quadrant: Quadrant): Tier;
export function deadlinePressure(dueDate: DateInput, now: Instant, tz?: string): number;
export function staleReviewPressure(nextReview: DateInput, now: Instant, tz?: string): number;
export function stakeholderHeat(stakeholder: StakeholderInput, now: Instant, tz?: string): number;
export function scoreProject(project: ProjectInput, now: Instant, tz?: string): ProjectScore;
export function scoreGoal(goal: GoalInput): GoalScore;
type RankedProject = Pick<Priority, "score" | "importance"> & { title?: string };
type RankedGoal = RankedProject & { tier: Tier };
export function compareGoals(a: RankedGoal, b: RankedGoal): number;
export function compareProjects(a: RankedProject, b: RankedProject): number;

export const PERIOD_SHIFT_RULE_VERSION: "period-shift@1";
export const BUCKETS: readonly [
  "inbox", "today", "tomorrow", "this_week", "next_week",
  "this_month", "next_month", "this_year", "lifetime",
];
export const MAX_CATCH_UP_DAYS: 31;
export type Bucket = typeof BUCKETS[number];
export interface ShiftGoal {
  id: string;
  revision: number;
  bucket: Bucket;
  lastShiftDate?: string | null;
  done?: boolean;
  archived?: boolean;
}
export function shiftBucketForDay(bucket: Bucket, dateIso: string): Bucket;
export function planPeriodShift(goals: readonly ShiftGoal[], today: string, options?: { maxCatchUpDays?: number }): {
  ruleVersion: typeof PERIOD_SHIFT_RULE_VERSION;
  today: string;
  updates: { id: string; expectedRevision: number; bucket: Bucket; lastShiftDate: string; moved: boolean }[];
  needsReview: { id: string; reason: "catch_up_window_exceeded"; lastShiftDate: string; gapDays: number }[];
};
export function legacyAutoShiftOnce<T extends { bucket: Bucket }>(
  goals: readonly T[], dateIso: string,
): Array<Omit<T, "bucket"> & { bucket: Bucket }>;

export function legacyGoalPriorityFromNote(note: string | null | undefined): {
  importanceManual: number;
  urgencyManual: number;
  source: "default_no_marker" | "default_bad_json" | "marker";
};
export function stripLegacyGoalPriority(note: string | null | undefined): string;
