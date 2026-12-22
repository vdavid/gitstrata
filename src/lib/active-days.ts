import type { DayStats } from './types'

const hasSameSize = (a: DayStats, b: DayStats): boolean =>
    a.total === b.total &&
    [...Object.keys(a.languages), ...Object.keys(b.languages)].every(
        (id) => a.languages[id]?.total === b.languages[id]?.total,
    )

/** Days when somebody wrote a commit, or the size changed because earlier work landed. */
export const listActiveDays = (days: DayStats[]): DayStats[] =>
    days.filter((day, i) => day.commitCount > 0 || i === 0 || !hasSameSize(day, days[i - 1]))
