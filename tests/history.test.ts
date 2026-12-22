import { describe, it, expect } from 'vitest'
import { generateConsecutiveDates, buildTimeline, CompactOidSet, type DailyCommit } from '#lib/git/history.js'

describe('generateConsecutiveDates', () => {
    it('generates dates between start and end inclusive', () => {
        const dates = generateConsecutiveDates('2024-01-01', '2024-01-05')
        expect(dates).toEqual(['2024-01-01', '2024-01-02', '2024-01-03', '2024-01-04', '2024-01-05'])
    })

    it('returns single date when start equals end', () => {
        const dates = generateConsecutiveDates('2024-06-15', '2024-06-15')
        expect(dates).toEqual(['2024-06-15'])
    })

    it('handles month boundaries', () => {
        const dates = generateConsecutiveDates('2024-01-30', '2024-02-02')
        expect(dates).toEqual(['2024-01-30', '2024-01-31', '2024-02-01', '2024-02-02'])
    })

    it('handles year boundaries', () => {
        const dates = generateConsecutiveDates('2023-12-30', '2024-01-02')
        expect(dates).toEqual(['2023-12-30', '2023-12-31', '2024-01-01', '2024-01-02'])
    })

    it('handles leap year', () => {
        const dates = generateConsecutiveDates('2024-02-28', '2024-03-01')
        expect(dates).toEqual(['2024-02-28', '2024-02-29', '2024-03-01'])
    })
})

describe('buildTimeline', () => {
    const written = (date: string): DailyCommit => ({ date, authors: ['Ann <ann@example.com>'], commits: [] })

    it('returns nothing for an empty history', () => {
        expect(buildTimeline([], new Map())).toEqual([])
    })

    it('lists every day, and carries the tip forward over days when nothing landed', () => {
        const first = written('2024-01-01')
        const second = written('2024-01-03')
        const tips = new Map([
            ['2024-01-01', 'abc'],
            ['2024-01-03', 'def'],
        ])
        expect(buildTimeline([first, second], tips)).toEqual([
            { date: '2024-01-01', commit: first, tipOid: 'abc' },
            { date: '2024-01-02', commit: undefined, tipOid: 'abc' },
            { date: '2024-01-03', commit: second, tipOid: 'def' },
        ])
    })

    it('covers days before the first landing and after the last written commit', () => {
        const timeline = buildTimeline([written('2024-01-01')], new Map([['2024-01-03', 'abc']]))
        expect(timeline.map((day) => day.tipOid)).toEqual([undefined, undefined, 'abc'])
    })
})

describe('CompactOidSet', () => {
    const makeOid = (n: number): string => n.toString(16).padStart(40, '0')

    it('adds and checks membership', () => {
        const set = new CompactOidSet()
        const oid = makeOid(0xdeadbeef)
        expect(set.has(oid)).toBe(false)
        expect(set.add(oid)).toBe(true)
        expect(set.has(oid)).toBe(true)
        expect(set.size).toBe(1)
    })

    it('returns false when adding a duplicate', () => {
        const set = new CompactOidSet()
        const oid = makeOid(42)
        set.add(oid)
        expect(set.add(oid)).toBe(false)
        expect(set.size).toBe(1)
    })

    it('handles many entries with automatic growth', () => {
        const set = new CompactOidSet(16) // small initial capacity to force growth
        const count = 5000
        for (let i = 0; i < count; i++) {
            expect(set.add(makeOid(i))).toBe(true)
        }
        expect(set.size).toBe(count)
        for (let i = 0; i < count; i++) {
            expect(set.has(makeOid(i))).toBe(true)
        }
        // Verify no false positives for OIDs not in the set
        for (let i = count; i < count + 1000; i++) {
            expect(set.has(makeOid(i))).toBe(false)
        }
    })

    it('handles realistic 40-char hex OIDs', () => {
        const set = new CompactOidSet()
        const oids = [
            'a'.repeat(40),
            'b'.repeat(40),
            '0123456789abcdef0123456789abcdef01234567',
            'deadbeefcafebabedeadbeefcafebabedeadbeef',
        ]
        for (const oid of oids) set.add(oid)
        expect(set.size).toBe(4)
        for (const oid of oids) expect(set.has(oid)).toBe(true)
    })

    it('handles uppercase hex', () => {
        const set = new CompactOidSet()
        set.add('AABBCCDD00112233445566778899AABBCCDDEEFF')
        expect(set.has('aabbccdd00112233445566778899aabbccddeeff')).toBe(true)
    })
})
