import { describe, it, expect } from 'vitest'
import { listActiveDays } from '#lib/active-days.js'
import { accumulateContributorLines, sumContributorLines } from '#lib/contributors.js'
import type { AnalysisResult, DayStats } from '#lib/types.js'
import { upgradeResult } from '#lib/upgrade-result.js'

const makeDay = (date: string, fields: Partial<DayStats> = {}): DayStats => ({
    date,
    total: 0,
    languages: {},
    commitCount: 0,
    authors: [],
    ...fields,
})
const makeResult = (days: unknown[]) => ({ repoUrl: 'https://example.com/a/b', days }) as AnalysisResult

describe('upgradeResult', () => {
    const base = { total: 5, languages: { go: { total: 5 } }, authors: [] }

    it('turns commit messages into a count, and gap markers into zero', () => {
        const old = makeResult([
            { ...base, date: '2024-01-01', comments: ['one', '-'] },
            { ...base, date: '2024-01-02', comments: ['-'] },
        ])
        const { days } = upgradeResult(old)
        expect(days).toEqual([
            { ...base, date: '2024-01-01', commitCount: 2 },
            { ...base, date: '2024-01-02', commitCount: 0 },
        ])
    })

    it('keeps the contributor chart the same, whether or not the old result had added and removed lines', () => {
        const contributors = [{ Ann: 5 }, { Ann: 3, Bob: 4 }, { Ann: 3, Bob: 4 }]
        const changes = [
            { contributorAdded: { Ann: 6 }, contributorRemoved: { Ann: 1 } },
            { contributorAdded: { Bob: 4 }, contributorRemoved: { Ann: 2 } },
            { contributorAdded: {}, contributorRemoved: {} },
        ]
        for (const withChanges of [true, false]) {
            const old = makeResult(
                contributors.map((c, i) => ({
                    ...base,
                    date: `2024-01-0${i + 1}`,
                    comments: ['x'],
                    contributors: c,
                    ...(withChanges ? changes[i] : {}),
                })),
            )
            const { days } = upgradeResult(old)
            expect(accumulateContributorLines(days, (name) => name === 'Ann')).toEqual([5, 3, 3])
            expect(accumulateContributorLines(days, (name) => name !== 'Ann')).toEqual([0, 4, 4])
            expect(Object.fromEntries(sumContributorLines(days))).toEqual({ Ann: 3, Bob: 4 })
            expect(days.some((day) => 'contributors' in day)).toBe(false)
        }
    })

    it('leaves contributors out when the old result had none, so the tab stays disabled', () => {
        const { days } = upgradeResult(makeResult([{ ...base, date: '2024-01-01', comments: ['x'] }]))
        expect(days[0].contributorAdded).toBeUndefined()
    })

    it('returns a current result as is', () => {
        const current = makeResult([makeDay('2024-01-01', { commitCount: 1 })])
        expect(upgradeResult(current)).toBe(current)
    })
})

describe('listActiveDays', () => {
    it('keeps days with commits and days when the size changed', () => {
        const go = (total: number) => ({ total, languages: { go: { total } } })
        const days = [
            makeDay('2024-01-01', { commitCount: 1, ...go(5) }),
            makeDay('2024-01-02', go(5)),
            makeDay('2024-01-03', go(9)),
            makeDay('2024-01-04', { total: 9, languages: { rust: { total: 9 } } }),
            makeDay('2024-01-05', { commitCount: 2, total: 9, languages: { rust: { total: 9 } } }),
            makeDay('2024-01-06', { total: 9, languages: { rust: { total: 9 } } }),
        ]
        expect(listActiveDays(days).map((day) => day.date.slice(-2))).toEqual(['01', '03', '04', '05'])
    })
})
