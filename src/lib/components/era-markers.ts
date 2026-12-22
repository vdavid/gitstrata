export interface EraMarker {
    date: string // YYYY-MM-DD
    label: string
    /** Spelled out for screen readers, with the month instead of a position on the chart */
    ariaLabel: string
    /** Set on Opus releases, whose labels can merge into a range like "Opus 4.6–4.8" */
    opusVersion?: string
}

const opusRelease = (opusVersion: string, date: string, monthAndYear: string): EraMarker => ({
    date,
    label: `Opus ${opusVersion}`,
    ariaLabel: `Opus ${opusVersion}, ${monthAndYear}`,
    opusVersion,
})

/** Chronological. Opus dates: https://platform.claude.com/docs/en/release-notes/overview */
export const eraMarkers: EraMarker[] = [
    { date: '2022-06-21', label: "Copilot '22", ariaLabel: 'Copilot general availability, June 2022' },
    { date: '2025-01-01', label: "Agentic '25", ariaLabel: 'Agentic era, January 2025' },
    opusRelease('4.5', '2025-11-24', 'November 2025'),
    opusRelease('4.6', '2026-02-05', 'February 2026'),
    opusRelease('4.7', '2026-04-16', 'April 2026'),
    opusRelease('4.8', '2026-05-28', 'May 2026'),
    opusRelease('5', '2026-07-24', 'July 2026'),
    opusRelease('5.5', '2026-09-22', 'September 2026'),
    opusRelease('5.6', '2026-12-21', 'December 2026'),
]

/** The markers within a repo's lifetime. Both dates are YYYY-MM-DD and inclusive. */
export const getEraMarkersBetween = (firstDate: string | undefined, lastDate: string | undefined): EraMarker[] =>
    firstDate && lastDate ? eraMarkers.filter(({ date }) => date >= firstDate && date <= lastDate) : []

/** Rows of labels stacked above the chart area. `ResultsChart` reserves top padding for them. */
const maxLabelRows = 2
const minLabelGap = 6
/** How far a label may move left of its marker to fit in a row */
const maxNudge = 10

interface PlacedMarker {
    marker: EraMarker
    x: number
}

interface EraMarkerLabel {
    text: string
    /** Center of the text */
    x: number
    /** 0 is the row closest to the chart area */
    row: number
}

/** Consecutive markers sharing one label */
type LabelGroup = PlacedMarker[]

const getGroupText = (group: LabelGroup): string =>
    group.length === 1
        ? group[0].marker.label
        : `Opus ${group[0].marker.opusVersion}–${group[group.length - 1].marker.opusVersion}`

const getGroupCenter = (group: LabelGroup): number => (group[0].x + group[group.length - 1].x) / 2

/**
 * Give each group the lowest row with room, leaving out the ones that fit on no row. Goes from newest to oldest because
 * recent releases crowd at the right edge, where labels can't move, while older ones have room to nudge left.
 */
const assignRows = (
    groups: LabelGroup[],
    measureText: (text: string) => number,
    bounds: { left: number; right: number },
): EraMarkerLabel[] => {
    const rowStarts = Array.from({ length: maxLabelRows }, () => Infinity)
    return groups
        .toReversed()
        .flatMap((group) => {
            const text = getGroupText(group)
            const half = measureText(text) / 2
            const idealX = Math.max(bounds.left + half, Math.min(bounds.right - half, getGroupCenter(group)))
            const rowXs = rowStarts.map((start) => Math.min(idealX, start - minLabelGap - half))
            const centeredRow = rowXs.indexOf(idealX)
            const row =
                centeredRow >= 0
                    ? centeredRow
                    : rowXs.findIndex((x) => idealX - x <= maxNudge && x - half >= bounds.left)
            if (row < 0) return []
            rowStarts[row] = rowXs[row] - half
            return [{ text, x: rowXs[row], row }]
        })
        .toReversed()
}

/** Merge the two closest neighboring Opus groups, or return undefined when none are left to merge */
const mergeClosestOpusGroups = (groups: LabelGroup[]): LabelGroup[] | undefined => {
    let mergeAt = -1
    let smallestDistance = Infinity
    for (let i = 0; i < groups.length - 1; i++) {
        if (!groups[i][0].marker.opusVersion || !groups[i + 1][0].marker.opusVersion) continue
        const distance = getGroupCenter(groups[i + 1]) - getGroupCenter(groups[i])
        if (distance < smallestDistance) {
            smallestDistance = distance
            mergeAt = i
        }
    }
    if (mergeAt < 0) return undefined
    return [...groups.slice(0, mergeAt), [...groups[mergeAt], ...groups[mergeAt + 1]], ...groups.slice(mergeAt + 2)]
}

/**
 * Lay out marker labels without overlaps: use a second row or a small nudge first, then merge the closest Opus releases
 * into ranges, and only then leave labels out. `placed` must be in chronological order.
 */
export const layoutEraMarkerLabels = (
    placed: PlacedMarker[],
    measureText: (text: string) => number,
    bounds: { left: number; right: number },
): EraMarkerLabel[] => {
    let groups: LabelGroup[] = placed.map((marker) => [marker])
    for (;;) {
        const labels = assignRows(groups, measureText, bounds)
        if (labels.length === groups.length) return labels
        const merged = mergeClosestOpusGroups(groups)
        if (!merged) return labels
        groups = merged
    }
}
