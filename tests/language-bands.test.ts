import { describe, it, expect } from 'vitest'
import {
    computeLanguageBands,
    explainOther,
    formatShare,
    getLanguageActivity,
    sumLanguageLines,
} from '#lib/language-bands.js'
import type { DayStats } from '#lib/types.js'

const makeDay = (date: string, lines: Record<string, number>, extra: Partial<DayStats> = {}): DayStats => ({
    date,
    total: Object.values(lines).reduce((sum, n) => sum + n, 0),
    languages: Object.fromEntries(Object.entries(lines).map(([id, total]) => [id, { total }])),
    commitCount: 0,
    authors: [],
    ...extra,
})

describe('computeLanguageBands', () => {
    it('gives Go and Svelte their own bands in a repo shaped like Cmdr', () => {
        const day = makeDay('2026-12-20', {
            rust: 1_440_000,
            typescript: 720_000,
            config: 630_000,
            docs: 250_000,
            go: 150_120,
            svelte: 121_568,
            javascript: 11_606,
            astro: 10_550,
            other: 6_788,
        })
        expect(computeLanguageBands([day])).toEqual({
            own: ['rust', 'typescript', 'config', 'docs', 'go', 'svelte'],
            rest: ['javascript', 'astro', 'other'],
        })
    })

    it('never gives unrecognized files their own band, however many there are', () => {
        expect(computeLanguageBands([makeDay('2026-01-01', { other: 900, go: 100 })])).toEqual({
            own: ['go'],
            rest: ['other'],
        })
    })

    it('caps own bands at eight', () => {
        const lines = Object.fromEntries('abcdefghij'.split('').map((id, i) => [id, 100 - i]))
        const { own, rest } = computeLanguageBands([makeDay('2026-01-01', lines)])
        expect(own).toEqual('abcdefgh'.split(''))
        expect(rest).toEqual(['i', 'j'])
    })

    it('shows a lone small language by name rather than as an Other of one', () => {
        expect(computeLanguageBands([makeDay('2026-01-01', { go: 1000, css: 1 })])).toEqual({
            own: ['go', 'css'],
            rest: [],
        })
    })

    it('keeps a language that has since been rewritten away', () => {
        const days = [makeDay('2025-01-01', { javascript: 500 }), makeDay('2026-01-01', { rust: 900, go: 50 })]
        expect(computeLanguageBands(days)).toEqual({ own: ['rust', 'go', 'javascript'], rest: [] })
    })

    it('handles no days and empty days', () => {
        expect(computeLanguageBands([])).toEqual({ own: [], rest: [] })
        expect(computeLanguageBands([makeDay('2026-01-01', {})])).toEqual({ own: [], rest: [] })
    })
})

describe('explainOther', () => {
    const day = makeDay(
        '2026-01-01',
        { go: 900, css: 40, sql: 20, html: 10, other: 30 },
        {
            unrecognized: { '.xyz': 20, run: 5 },
            languageAdded: { css: 3, other: 4 },
            languageRemoved: { css: 7, sql: 1 },
        },
    )
    const rest = ['css', 'other', 'sql', 'html']

    it('lists the languages by size, with unrecognized files apart', () => {
        const result = explainOther(day, rest, 'lines')
        expect(result.lines).toBe(100)
        expect(result.share).toBeCloseTo(0.1)
        expect(result.languages.map(({ name, lines }) => [name, lines])).toEqual([
            ['CSS', 40],
            ['SQL', 20],
            ['HTML', 10],
        ])
        expect(result.unrecognized).toEqual({
            lines: 30,
            share: 0.03,
            kinds: [
                { key: '.xyz', lines: 20 },
                { key: 'run', lines: 5 },
            ],
            remainingLines: 5,
        })
    })

    it('folds what does not fit into a "more" entry', () => {
        const result = explainOther(day, rest, 'lines', 2)
        expect(result.languages.map((item) => item.name)).toEqual(['CSS'])
        expect(result.more).toEqual({ count: 2, lines: 30, share: 0.03 })
    })

    it('adds up to the chart value in velocity mode', () => {
        const result = explainOther(day, rest, 'activity')
        expect(result.languages.map(({ name, lines }) => [name, lines])).toEqual([
            ['CSS', 7],
            ['SQL', 1],
        ])
        expect(result.unrecognized?.lines).toBe(4)
        expect(result.unrecognized?.kinds).toEqual([])
        expect(result.lines).toBe(rest.reduce((sum, id) => sum + getLanguageActivity(day, id), 0))
    })

    it('still renders results cached before the per-extension breakdown existed', () => {
        const oldDay = makeDay('2024-01-01', { go: 10, other: 5 })
        expect(explainOther(oldDay, ['other'], 'lines').unrecognized).toEqual({
            lines: 5,
            share: 5 / 15,
            kinds: [],
            remainingLines: 0,
        })
    })

    it('sums the same lines as the band', () => {
        expect(sumLanguageLines(day, rest)).toBe(explainOther(day, rest, 'lines').lines)
    })
})

describe('formatShare', () => {
    it('never rounds a real share down to zero', () => {
        expect(formatShare(0)).toBe('0%')
        expect(formatShare(0.0002)).toBe('<0.1%')
        expect(formatShare(0.0123)).toBe('1.2%')
        expect(formatShare(0.5)).toBe('50%')
    })
})
