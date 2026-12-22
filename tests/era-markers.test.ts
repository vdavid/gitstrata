import { describe, expect, it } from 'vitest'
import {
    eraMarkers,
    getEraMarkersBetween,
    layoutEraMarkerLabels,
    type EraMarker,
} from '../src/lib/components/era-markers'

/** Matches the 10px mono label font closely enough: 6px per character */
const measure = (text: string): number => text.length * 6

const day = 24 * 60 * 60 * 1000

/** Place the markers that fall within [first, last] on a chart area spanning [left, right], like the plugin does */
const placeMarkers = (first: string, last: string, left: number, right: number) => {
    const start = Date.parse(first)
    const span = Date.parse(last) - start
    return eraMarkers
        .filter((m) => m.date >= first && m.date <= last)
        .map((marker) => ({ marker, x: left + ((Date.parse(marker.date) - start) / span) * (right - left) }))
}

const layout = (first: string, last: string, width: number) =>
    layoutEraMarkerLabels(placeMarkers(first, last, 40, width), measure, { left: 0, right: width })

const expectReadable = (labels: ReturnType<typeof layout>, width: number) => {
    for (const label of labels) {
        const half = measure(label.text) / 2
        expect(label.x - half).toBeGreaterThanOrEqual(0)
        expect(label.x + half).toBeLessThanOrEqual(width)
        for (const other of labels) {
            if (other === label || other.row !== label.row) continue
            expect(Math.abs(other.x - label.x)).toBeGreaterThan(half + measure(other.text) / 2)
        }
    }
}

describe('getEraMarkersBetween', () => {
    const labels = (first: string | undefined, last: string | undefined) =>
        getEraMarkersBetween(first, last).map((m) => m.label)

    it('keeps the markers inside the range, including both ends', () => {
        expect(labels('2025-11-24', '2026-04-16')).toEqual(['Opus 4.5', 'Opus 4.6', 'Opus 4.7'])
        expect(labels('2025-11-25', '2026-04-15')).toEqual(['Opus 4.6'])
    })

    it('is empty for a repo without days or markers', () => {
        expect(labels(undefined, undefined)).toEqual([])
        expect(labels('2010-01-01', '2015-01-01')).toEqual([])
    })
})

describe('eraMarkers', () => {
    it('has valid, unique, chronological dates and unique labels', () => {
        const times = eraMarkers.map((m) => Date.parse(m.date))
        expect(times.every((t) => t % day === 0)).toBe(true)
        expect(times).toEqual([...new Set(times)].sort((a, b) => a - b))
        expect(new Set(eraMarkers.map((m) => m.label)).size).toBe(eraMarkers.length)
    })

    it('marks every Opus release from 4.5 on', () => {
        expect(eraMarkers.filter((m) => m.opusVersion).map((m) => [m.label, m.date])).toEqual([
            ['Opus 4.5', '2025-11-24'],
            ['Opus 4.6', '2026-02-05'],
            ['Opus 4.7', '2026-04-16'],
            ['Opus 4.8', '2026-05-28'],
            ['Opus 5', '2026-07-24'],
            ['Opus 5.5', '2026-09-22'],
            ['Opus 5.6', '2026-12-21'],
        ])
    })
})

describe('layoutEraMarkerLabels', () => {
    it('keeps every label on one row when there is room', () => {
        const labels = layout('2025-11-20', '2026-12-22', 1100)
        expect(labels.map((l) => l.text)).toEqual(eraMarkers.filter((m) => m.opusVersion).map((m) => m.label))
        expect(labels.every((l) => l.row === 0)).toBe(true)
        expectReadable(labels, 1100)
    })

    it('uses the second row before merging labels', () => {
        const labels = layout('2025-12-01', '2026-12-22', 400)
        expect(labels).toHaveLength(6)
        expect(new Set(labels.map((l) => l.row))).toEqual(new Set([0, 1]))
        expectReadable(labels, 400)
    })

    it('merges neighboring Opus releases into a range when two rows are not enough', () => {
        const labels = layout('2015-01-01', '2026-12-22', 400)
        expect(labels.map((l) => l.text)).toContain("Copilot '22")
        expect(labels.map((l) => l.text)).toContain("Agentic '25")
        expect(labels.some((l) => /^Opus 4\.5–\d/.test(l.text))).toBe(true)
        expect(labels.at(-1)?.text).toMatch(/5\.6$/)
        expectReadable(labels, 400)
    })

    it.each([200, 280, 320, 375, 500, 768, 1200])('never overlaps or overflows at %ipx wide', (width) => {
        for (const first of ['2010-01-01', '2020-01-01', '2024-06-01', '2025-12-01', '2026-07-01']) {
            expectReadable(layout(first, '2026-12-22', width), width)
        }
    })

    it('labels all three eras on a decade-long chart on a phone', () => {
        const labels = layoutEraMarkerLabels(placeMarkers('2016-01-01', '2026-12-22', 43, 308), measure, {
            left: 0,
            right: 309,
        })
        expect(labels.map((l) => l.text)).toEqual(["Copilot '22", "Agentic '25", 'Opus 4.5–5.6'])
        expectReadable(labels, 309)
    })

    it('drops the oldest label that has no room and no Opus neighbor to merge with', () => {
        const marker = (label: string): EraMarker => ({ date: '2025-01-01', label, ariaLabel: label })
        const placed = ['One', 'Two', 'Three'].map((label) => ({ marker: marker(label), x: 50 }))
        expect(layoutEraMarkerLabels(placed, measure, { left: 0, right: 100 }).map((l) => l.text)).toEqual([
            'Two',
            'Three',
        ])
    })
})
