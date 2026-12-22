import type { DayStats } from './types'

/** Lines each author has added minus removed, over all days. */
export const sumContributorLines = (days: DayStats[]): Map<string, number> => {
    const authorToLinesMap = new Map<string, number>()
    for (const day of days) {
        for (const [author, lines] of Object.entries(day.contributorAdded ?? {})) {
            authorToLinesMap.set(author, (authorToLinesMap.get(author) ?? 0) + lines)
        }
        for (const [author, lines] of Object.entries(day.contributorRemoved ?? {})) {
            authorToLinesMap.set(author, (authorToLinesMap.get(author) ?? 0) - lines)
        }
    }
    return authorToLinesMap
}

/** Lines that the matching authors have added minus removed together, up to the end of each day. */
export const accumulateContributorLines = (days: DayStats[], isIncluded: (author: string) => boolean): number[] => {
    const sumIncluded = (counts: Record<string, number> = {}) =>
        Object.entries(counts).reduce((sum, [author, lines]) => (isIncluded(author) ? sum + lines : sum), 0)
    let lines = 0
    return days.map((day) => (lines += sumIncluded(day.contributorAdded) - sumIncluded(day.contributorRemoved)))
}
