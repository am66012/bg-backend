import { addDays, daysBetween, weekday } from '../common/dates';

/**
 * The basic (non-AI) reading plan. Pure and recalculated on every request from where the bookmark
 * actually is, so it adapts by itself: a missed day just spreads the rest over the days ahead
 * instead of building a catch-up backlog.
 */

export interface PlanChapter {
  title: string;
  startPage?: number;
  endPage?: number;
}

export interface PlanInput {
  totalPages: number;
  currentPage: number;
  chapters: PlanChapter[];
  goal: { type: 'minutes' | 'pages'; value: number };
  targetDate?: string;
  readingDays: number[];
  pagesPerMinute: number;
  paceSource: 'book' | 'all' | 'default';
  today: string;
  readToday: { minutes: number; pages: number };
  /** After a long gap: make today's reading small and easy to start. */
  restart: boolean;
}

export interface PlanItem {
  date: string;
  startPage: number;
  endPage: number;
  pages: number;
  minutes: number;
  chapter: string | null;
  endsChapter: boolean;
  focus: string;
  completion: string;
  reflectionPrompt: string;
  lighter?: boolean;
}

export interface Plan {
  finished: boolean;
  remainingPages: number;
  pagesPerDay: number;
  minutesPerDay: number;
  todayDone: boolean;
  today: PlanItem | null;
  upcoming: PlanItem[];
  estimatedFinish: string | null;
  assumptions: {
    basis: 'target-date' | 'pages-goal' | 'minutes-goal';
    pagesPerMinute: number;
    paceSource: 'book' | 'all' | 'default';
    readingDays: number[];
    chapterAware: boolean;
    targetDate?: string;
    targetDatePassed?: boolean;
    notes: string[];
  };
}

const PROMPTS = [
  "What's one idea worth keeping?",
  'What surprised you?',
  'How would you explain this to a friend?',
  'What question do you still have?',
  'Where could you use this?',
];

const UPCOMING_LIMIT = 14;
const RESTART_MINUTES = 10;

export function buildPlan(input: PlanInput): Plan {
  const { totalPages, chapters, goal, readingDays, pagesPerMinute: ppm, today } = input;
  const current = Math.min(input.currentPage, totalPages);
  const remaining = Math.max(0, totalPages - current);
  const days = readingDays.length ? readingDays : [0, 1, 2, 3, 4, 5, 6];
  const isReadingDay = (d: string) => days.includes(weekday(d));
  const notes: string[] = [];

  const paged = chapters
    .filter((c) => c.startPage && c.startPage <= totalPages)
    .sort((a, b) => (a.startPage ?? 0) - (b.startPage ?? 0));
  const chapterAware = paged.length > 0;
  if (!chapterAware) {
    notes.push(
      chapters.length
        ? 'Your chapters have no page numbers yet, so sessions are split by pages.'
        : 'No table of contents yet, so sessions are split by pages.',
    );
  }
  if (input.paceSource === 'default') notes.push(`Assumes about ${Math.round(ppm * 60)} pages an hour until you've logged a few sessions.`);

  // Pages per reading day
  let basis: Plan['assumptions']['basis'] = goal.type === 'pages' ? 'pages-goal' : 'minutes-goal';
  let ppd = goal.type === 'pages' ? goal.value : Math.max(1, Math.round(goal.value * ppm));

  const todayDoneByGoal =
    goal.type === 'pages' ? input.readToday.pages >= ppd : input.readToday.minutes >= Math.max(1, goal.value) * 0.9;

  let targetDatePassed = false;
  if (input.targetDate) {
    const from = todayDoneByGoal ? addDays(today, 1) : today;
    if (daysBetween(from, input.targetDate) < 0) {
      targetDatePassed = true;
      notes.push('Your target date has passed, so the plan follows your daily goal. Pick a new date any time.');
    } else {
      let n = 0;
      for (let d = from; daysBetween(d, input.targetDate) >= 0; d = addDays(d, 1)) if (isReadingDay(d)) n++;
      if (n > 0) {
        ppd = Math.max(1, Math.ceil(remaining / n));
        basis = 'target-date';
      }
    }
  }
  const minutesPerDay = Math.max(1, Math.round(ppd / ppm));

  const base: Omit<Plan, 'today' | 'upcoming' | 'estimatedFinish' | 'todayDone'> = {
    finished: remaining === 0,
    remainingPages: remaining,
    pagesPerDay: ppd,
    minutesPerDay,
    assumptions: {
      basis,
      pagesPerMinute: Math.round(ppm * 100) / 100,
      paceSource: input.paceSource,
      readingDays: days,
      chapterAware,
      targetDate: input.targetDate,
      targetDatePassed: targetDatePassed || undefined,
      notes,
    },
  };
  if (remaining === 0) return { ...base, todayDone: true, today: null, upcoming: [], estimatedFinish: null };

  // Today: what's left of today's goal, or a small restart.
  const todayDone = basis === 'target-date' ? input.readToday.pages >= ppd : todayDoneByGoal;
  const items: PlanItem[] = [];
  let page = current; // last finished page
  let date = today;
  let index = 0;

  const makeItem = (d: string, pages: number, extra: Partial<PlanItem> = {}): PlanItem => {
    const start = page + 1;
    const end = snapToChapter(start, Math.min(totalPages, start + pages - 1), pages, paged, totalPages);
    const ch = chapterAt(start, paged, totalPages);
    const endsChapter = Boolean(ch && ch.end === end);
    const n = end - start + 1;
    const item: PlanItem = {
      date: d,
      startPage: start,
      endPage: end,
      pages: n,
      minutes: Math.max(1, Math.round(n / ppm)),
      chapter: ch?.title ?? null,
      endsChapter,
      focus: ch ? (endsChapter ? `Finish "${ch.title}"` : `Continue "${ch.title}"`) : `Pages ${start}–${end}`,
      completion: `Reach page ${end}`,
      reflectionPrompt: PROMPTS[index % PROMPTS.length],
      ...extra,
    };
    page = end;
    index++;
    return item;
  };

  let today_: PlanItem | null = null;
  if (!todayDone) {
    let pages = Math.max(1, ppd - input.readToday.pages);
    let lighter = false;
    if (input.restart) {
      const small = Math.max(1, Math.round(RESTART_MINUTES * ppm));
      if (small < pages) {
        pages = small;
        lighter = true;
      }
    }
    today_ = makeItem(today, pages, lighter ? { lighter: true } : {});
  }
  date = addDays(today, 1);

  // Upcoming reading days, then keep counting to estimate the finish date.
  let estimatedFinish: string | null = today_ && page >= totalPages ? today : null;
  for (let guard = 0; page < totalPages && guard < 3650; guard++, date = addDays(date, 1)) {
    if (!isReadingDay(date)) continue;
    if (items.length < UPCOMING_LIMIT) items.push(makeItem(date, ppd));
    else page = Math.min(totalPages, page + ppd);
    if (page >= totalPages) estimatedFinish = date;
  }

  return { ...base, todayDone, today: today_, upcoming: items, estimatedFinish };
}

interface ChapterRange {
  title: string;
  start: number;
  end: number;
}

function ranges(paged: PlanChapter[], totalPages: number): ChapterRange[] {
  return paged.map((c, i) => ({
    title: c.title,
    start: c.startPage as number,
    end: Math.min(totalPages, c.endPage ?? ((paged[i + 1]?.startPage ?? totalPages + 1) - 1)),
  }));
}

function chapterAt(page: number, paged: PlanChapter[], totalPages: number): ChapterRange | null {
  return ranges(paged, totalPages).find((r) => page >= r.start && page <= r.end) ?? null;
}

/**
 * Prefer stopping at a chapter end when one is near the planned stopping point (within about a
 * third of a session). Long chapters are simply split; short ones aren't merged beyond a session.
 */
function snapToChapter(start: number, end: number, pages: number, paged: PlanChapter[], totalPages: number): number {
  if (!paged.length) return end;
  const lo = start + Math.ceil(pages * 0.6) - 1;
  const hi = Math.min(totalPages, end + Math.floor(pages * 0.35));
  let best = end;
  let bestDist = Infinity;
  for (const r of ranges(paged, totalPages)) {
    if (r.end >= lo && r.end <= hi && r.end >= start) {
      const dist = Math.abs(r.end - end);
      if (dist < bestDist) {
        best = r.end;
        bestDist = dist;
      }
    }
  }
  return best;
}
