import type { AnalysisResult, DayStats } from './types'

/** Fields that days had before engine version 5. Results from then still sit in IndexedDB and the shared cache. */
interface LegacyDayFields {
    /** Commit messages, or `['-']` on days without commits */
    comments?: string[]
    /** Cumulative lines per author at the end of the day */
    contributors?: Record<string, number>
}

type StoredDay = Omit<DayStats, 'commitCount'> & { commitCount?: number } & LegacyDayFields

const countLegacyCommits = (comments: string[] = []): number =>
    comments.length === 1 && comments[0] === '-' ? 0 : comments.length

/** Net change per author, for days from before we stored added and removed lines. */
const diffContributors = (current: Record<string, number>, previous: Record<string, number> = {}) => {
    const changes = Object.entries(current)
        .map(([author, lines]) => [author, lines - (previous[author] ?? 0)] as const)
        .filter(([, change]) => change !== 0)
    return {
        contributorAdded: Object.fromEntries(changes.filter(([, change]) => change > 0)),
        contributorRemoved: Object.fromEntries(changes.map(([a, c]) => [a, -c] as const).filter(([, c]) => c > 0)),
    }
}

/** Bring a stored result to today's shape, so it renders until it gets recomputed. The numbers stay as they were. */
export const upgradeResult = (result: AnalysisResult): AnalysisResult => {
    const storedDays = result.days as StoredDay[]
    if (storedDays.every((day) => day.commitCount !== undefined)) return result

    const days = storedDays.map(({ comments, contributors, ...day }, i): DayStats => ({
        ...day,
        commitCount: day.commitCount ?? countLegacyCommits(comments),
        ...(contributors && !day.contributorAdded
            ? diffContributors(contributors, storedDays[i - 1]?.contributors)
            : {}),
    }))
    return { ...result, days }
}
