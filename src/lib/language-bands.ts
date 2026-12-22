import { getLanguages, unrecognizedLanguageId } from './languages'
import type { DayStats } from './types'

/** Beyond eight, chart colors stop being easy to tell apart (see `docs/visual-language.md`). */
const maxOwnBands = 8

/** Below this share of the chart's height, a band is a hairline that nobody can read or hover. */
const minOwnBandShare = 0.01

const idToNameMap = new Map([
    ...getLanguages().map((lang) => [lang.id, lang.name] as const),
    [unrecognizedLanguageId, 'Unrecognized files'] as const,
])

export const getLanguageName = (id: string): string => idToNameMap.get(id) ?? id

/** Each language's highest line count relative to the chart's highest total: how tall its band gets on screen. */
export const computePeakShares = (days: DayStats[]): Map<string, number> => {
    const peaks = new Map<string, number>()
    let highestTotal = 0
    for (const day of days) {
        highestTotal = Math.max(highestTotal, day.total)
        for (const [id, { total }] of Object.entries(day.languages)) {
            if (total > (peaks.get(id) ?? 0)) peaks.set(id, total)
        }
    }
    return new Map([...peaks].map(([id, lines]) => [id, lines / (highestTotal || 1)]))
}

export interface LanguageBands {
    /** Languages with their own band, biggest on the last day first */
    own: string[]
    /** What "Other" is made of, by peak size. Unrecognized files always land here. Empty means no "Other". */
    rest: string[]
}

/**
 * Decide which languages the chart, table, and CSV show by name. Going by the peak instead of the last day keeps
 * languages visible that made up much of the past but have been rewritten since.
 */
export const computeLanguageBands = (days: DayStats[]): LanguageBands => {
    const peakShares = computePeakShares(days)
    const ranked = [...peakShares].sort(([, a], [, b]) => b - a).map(([id]) => id)
    const isOwn = (id: string) => id !== unrecognizedLanguageId && (peakShares.get(id) ?? 0) >= minOwnBandShare
    const own = ranked.filter(isOwn).slice(0, maxOwnBands)
    const rest = ranked.filter((id) => !own.includes(id))

    // An "Other" holding one language would hide its name for nothing
    if (rest.length === 1 && rest[0] !== unrecognizedLanguageId && own.length < maxOwnBands) own.push(...rest.splice(0))

    const lastLanguages = days.at(-1)?.languages ?? {}
    // Stable sort: languages gone by the last day keep their peak order
    own.sort((a, b) => (lastLanguages[b]?.total ?? 0) - (lastLanguages[a]?.total ?? 0))
    return { own, rest }
}

const getLines = (day: DayStats, id: string): number => day.languages[id]?.total ?? 0

export const sumLanguageLines = (day: DayStats, ids: string[]): number =>
    ids.reduce((sum, id) => sum + getLines(day, id), 0)

/** Lines written or removed that day, whichever is more. This is what velocity mode charts. */
export const getLanguageActivity = (day: DayStats, id: string): number =>
    Math.max(day.languageAdded?.[id] ?? 0, day.languageRemoved?.[id] ?? 0)

interface Portion {
    lines: number
    /** 0–1, of the whole day */
    share: number
}

export interface OtherExplanation extends Portion {
    languages: Array<Portion & { id: string; name: string }>
    /** Languages that didn't fit in the list */
    more?: Portion & { count: number }
    unrecognized?: Portion & {
        /** Biggest extensions (or filenames). Empty for velocity and for results cached before we stored them. */
        kinds: Array<{ key: string; lines: number }>
        /** Lines in kinds too small to be stored */
        remainingLines: number
    }
}

/** Spell out what "Other" holds on one day. The parts always add up to the band. */
export const explainOther = (
    day: DayStats,
    rest: string[],
    measure: 'lines' | 'activity',
    maxLanguages = 8,
): OtherExplanation => {
    const measureId = (id: string) => (measure === 'lines' ? getLines(day, id) : getLanguageActivity(day, id))
    const dayTotal =
        measure === 'lines'
            ? day.total
            : [...new Set([...Object.keys(day.languageAdded ?? {}), ...Object.keys(day.languageRemoved ?? {})])].reduce(
                  (sum, id) => sum + measureId(id),
                  0,
              )
    const toPortion = (lines: number): Portion => ({ lines, share: dayTotal > 0 ? lines / dayTotal : 0 })
    const sumOf = (items: Portion[]) => items.reduce((sum, item) => sum + item.lines, 0)

    const all = rest
        .filter((id) => id !== unrecognizedLanguageId)
        .map((id) => ({ id, name: getLanguageName(id), ...toPortion(measureId(id)) }))
        .filter((item) => item.lines > 0)
        .sort((a, b) => b.lines - a.lines)
    const fits = all.length <= maxLanguages
    const languages = fits ? all : all.slice(0, maxLanguages - 1)
    const folded = all.slice(languages.length)

    const unrecognizedLines = rest.includes(unrecognizedLanguageId) ? measureId(unrecognizedLanguageId) : 0
    const kinds =
        measure === 'lines' ? Object.entries(day.unrecognized ?? {}).map(([key, lines]) => ({ key, lines })) : []
    const kindLines = kinds.reduce((sum, kind) => sum + kind.lines, 0)

    return {
        ...toPortion(sumOf(all) + unrecognizedLines),
        languages,
        ...(folded.length > 0 ? { more: { count: folded.length, ...toPortion(sumOf(folded)) } } : {}),
        ...(unrecognizedLines > 0
            ? {
                  unrecognized: {
                      ...toPortion(unrecognizedLines),
                      kinds,
                      remainingLines: kinds.length > 0 ? unrecognizedLines - kindLines : 0,
                  },
              }
            : {}),
    }
}

export const formatShare = (share: number): string => {
    const percent = share * 100
    if (percent > 0 && percent < 0.1) return '<0.1%'
    return `${percent < 10 ? Number(percent.toFixed(1)) : Math.round(percent)}%`
}
