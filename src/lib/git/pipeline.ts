import git, { type FsClient } from 'isomorphic-git'
import type { AnalysisResult, DayStats, ProgressEvent, TreeSize } from '../types'
import { buildTimeline, collectAncestorOids, getCommitsByDate, type DailyCommit, type TimelineDay } from './history'
import { computeDayToTipMap, readMainline, type MainlineCommit } from './mainline'
import {
    computeCommitContribution,
    countLinesForCommit,
    countLinesForCommitIncremental,
    LruMap,
    type FileState,
    type TreeLanguageState,
} from './count'
import { createMailmapLookup, readMailmapFromRepo, readMailmapOid } from './mailmap'
import { countingEngineVersion } from '../engine-version'

type ProgressCallback = (event: ProgressEvent) => void

type BlobResult = { lines: number; testLines: number; languageId: string | undefined }
type TreeEntry = { path: string; oid: string; type: string }

interface Caches {
    blobCache: Map<string, BlobResult>
    contentCache: Map<string, string>
    treeCache: Map<string, TreeEntry[]>
    cppTreeCache: Map<string, boolean>
    gitCache: object
}

const createCaches = (gitCache: object): Caches => ({
    blobCache: new LruMap<string, BlobResult>(100_000),
    contentCache: new Map<string, string>(), // Cleared per commit, no LRU needed
    treeCache: new LruMap<string, TreeEntry[]>(10_000),
    cppTreeCache: new LruMap<string, boolean>(100_000),
    gitCache,
})

/** Returns a function that counts a commit's tree by diffing it against the one it counted before. */
const createTreeCounter = (repo: LocalRepo, caches: Caches) => {
    const { fs, dir, signal } = repo
    const fileStateMap = new Map<string, FileState>()
    const treeLanguage: TreeLanguageState = { cppSourceCount: 0 }
    let previous: { commitOid: string; size: TreeSize } | undefined

    return async (commitOid: string): Promise<TreeSize> => {
        if (previous?.commitOid === commitOid) return previous.size
        const options = { fs, dir, commitOid, ...caches, signal }
        const size = previous
            ? await countLinesForCommitIncremental(
                  { ...options, prevCommitOid: previous.commitOid },
                  fileStateMap,
                  treeLanguage,
              )
            : await countLinesForCommit({ ...options, fileStateMap, treeLanguage })
        caches.contentCache.clear()
        previous = { commitOid, size }
        return size
    }
}

type DayActivity = Omit<DayStats, 'date' | keyof TreeSize>

const addTo = (totals: Record<string, number>, key: string, value: number) => {
    totals[key] = (totals[key] ?? 0) + value
}

/** Credit each commit's changes, compared with its git parent, to its author. Merge commits write nothing new. */
const measureActivity = async (repo: LocalRepo, caches: Caches, day: DailyCommit | undefined): Promise<DayActivity> => {
    const languageAdded: Record<string, number> = {}
    const languageRemoved: Record<string, number> = {}
    const contributorAdded: Record<string, number> = {}
    const contributorRemoved: Record<string, number> = {}

    for (const { hash, author, parentOids } of day?.commits ?? []) {
        if (repo.signal.aborted) throw new Error('Cancelled')
        if (parentOids.length > 1) continue
        const contribution = await computeCommitContribution({
            fs: repo.fs,
            dir: repo.dir,
            commitOid: hash,
            parentOid: parentOids.at(0),
            ...caches,
        })
        caches.contentCache.clear()
        for (const [id, count] of Object.entries(contribution.languageAdded)) addTo(languageAdded, id, count)
        for (const [id, count] of Object.entries(contribution.languageRemoved)) addTo(languageRemoved, id, count)
        addTo(contributorAdded, author, contribution.totalAdded)
        addTo(contributorRemoved, author, contribution.totalRemoved)
    }

    return {
        commitCount: day?.commits.length ?? 0,
        authors: day?.authors ?? [],
        languageAdded,
        languageRemoved,
        contributorAdded,
        contributorRemoved,
    }
}

const processDays = async (params: {
    repo: LocalRepo
    timeline: TimelineDay[]
    gitCache: object
    /** What to count first, so that the first day only needs a diff */
    seedOid?: string
}): Promise<DayStats[]> => {
    const { repo, timeline, gitCache, seedOid } = params
    const caches = createCaches(gitCache)
    const countTree = createTreeCounter(repo, caches)
    if (seedOid !== undefined) await countTree(seedOid)

    const days: DayStats[] = []
    for (const [i, { date, commit, tipOid }] of timeline.entries()) {
        if (repo.signal.aborted) throw new Error('Cancelled')
        repo.onProgress({ type: 'process', current: i + 1, total: timeline.length, date })

        const size: TreeSize = tipOid === undefined ? { total: 0, languages: {} } : await countTree(tipOid)
        const day: DayStats = { date, ...size, ...(await measureActivity(repo, caches, commit)) }
        days.push(day)
        repo.onProgress({ type: 'day-result', day })
    }
    return days
}

/** A cloned repo on a git-compatible fs, plus where to report progress. */
export interface LocalRepo {
    fs: FsClient
    dir: string
    repoUrl: string
    defaultBranch: string
    /** OID of the default branch tip to analyze */
    headOid: string
    signal: AbortSignal
    onProgress: ProgressCallback
}

const loadHistory = async (repo: LocalRepo, gitCache: object): Promise<DailyCommit[]> => {
    const { fs, dir, headOid, signal, onProgress } = repo
    onProgress({ type: 'process', current: 0, total: 0, date: 'Loading history...' })
    const normalizeAuthor = createMailmapLookup(await readMailmapFromRepo(fs, dir, headOid, gitCache))
    const dailyCommits = await getCommitsByDate({
        fs,
        dir,
        ref: headOid,
        gitCache,
        signal,
        normalizeAuthor,
        onProgress: (processed) => {
            onProgress({
                type: 'process',
                current: 0,
                total: 0,
                date: `Loading history... (${processed.toLocaleString()} commits)`,
            })
        },
    })
    return dailyCommits
}

const loadMainline = (repo: LocalRepo, headOid: string, gitCache: object): Promise<MainlineCommit[]> => {
    const { fs, dir, defaultBranch, repoUrl, signal } = repo
    return readMainline({ fs, dir, headOid, defaultBranch, repoUrl, gitCache, signal })
}

const buildResult = (
    repo: LocalRepo,
    days: DayStats[],
    mailmapOid: string,
    repoSizeBytes: number | undefined,
): AnalysisResult => {
    const lastDay = days[days.length - 1]
    const detectedLanguages = Object.entries(lastDay.languages)
        .sort(([, a], [, b]) => b.total - a.total)
        .map(([id]) => id)
    const allAuthors = new Set(days.flatMap((day) => day.authors ?? []))

    return {
        repoUrl: repo.repoUrl,
        defaultBranch: repo.defaultBranch,
        headCommit: repo.headOid,
        analyzedAt: new Date().toISOString(),
        detectedLanguages,
        days,
        totalContributors: allAuthors.size,
        mailmapOid,
        engineVersion: countingEngineVersion,
        ...(repoSizeBytes !== undefined ? { repoSizeBytes } : {}),
    }
}

/** Analyze the full history of an already cloned repo. */
export const analyzeLocalRepo = async (repo: LocalRepo, repoSizeBytes?: number): Promise<AnalysisResult> => {
    const gitCache = {}
    const mailmapOid = await readMailmapOid(repo.fs, repo.dir, repo.headOid, gitCache)
    const dailyCommits = await loadHistory(repo, gitCache)
    const dayToTipMap = computeDayToTipMap(await loadMainline(repo, repo.headOid, gitCache))
    const days = await processDays({ repo, timeline: buildTimeline(dailyCommits, dayToTipMap), gitCache })
    return buildResult(repo, days, mailmapOid, repoSizeBytes)
}

const isAncestor = async (fs: FsClient, dir: string, oid: string, ancestor: string): Promise<boolean> => {
    try {
        return await git.isDescendent({ fs, dir, oid, ancestor, depth: -1 })
    } catch {
        // Missing commit objects (for example, a force push dropped them) mean we can't trust the cached chain
        return false
    }
}

/**
 * Roll a cached result forward to `repo.headOid`, recounting only from the first day that new commits affect.
 *
 * New commits can affect days before the last cached one in two ways: they count as activity on the day they were
 * WRITTEN, and they can change which commit was the tip of the default branch at the end of a past day (a swapped
 * merge, or a clock that was behind). We keep the days before the first affected one, and recount the rest. The result
 * equals a full analysis of the new history. Falls back to a full analysis of the local clone when the cached days can't
 * be trusted: rewritten history, a changed `.mailmap`, another default branch, or another counting engine version.
 */
export const rollOnAnalysis = async (repo: LocalRepo, cachedResult: AnalysisResult): Promise<AnalysisResult> => {
    const { fs, dir, headOid, signal } = repo
    const repoSizeBytes = cachedResult.repoSizeBytes
    const recomputeFully = () => analyzeLocalRepo(repo, repoSizeBytes)

    if (cachedResult.engineVersion !== countingEngineVersion) return recomputeFully()
    if (cachedResult.defaultBranch !== repo.defaultBranch) return recomputeFully()
    if (headOid === cachedResult.headCommit) return { ...cachedResult, analyzedAt: new Date().toISOString() }
    if (!(await isAncestor(fs, dir, headOid, cachedResult.headCommit))) return recomputeFully()

    const gitCache = {}
    const mailmapOid = await readMailmapOid(fs, dir, headOid, gitCache)
    if (cachedResult.mailmapOid === undefined || cachedResult.mailmapOid !== mailmapOid) return recomputeFully()

    const dailyCommits = await loadHistory(repo, gitCache)
    const cachedAncestors = await collectAncestorOids({ fs, dir, ref: cachedResult.headCommit, gitCache, signal })
    const mainline = await loadMainline(repo, headOid, gitCache)
    const cachedHeadIndex = mainline.findIndex((commit) => commit.oid === cachedResult.headCommit)
    // After a swapped merge, the cached HEAD can sit on a side branch now
    const cachedMainline =
        cachedHeadIndex === -1
            ? await loadMainline(repo, cachedResult.headCommit, gitCache)
            : mainline.slice(0, cachedHeadIndex + 1)

    const timeline = buildTimeline(dailyCommits, computeDayToTipMap(mainline))
    const cachedDayToTipMap = computeDayToTipMap(cachedMainline)
    const cachedDates = new Set(cachedResult.days.map((day) => day.date))
    let cachedTipOid: string | undefined
    const firstAffectedIndex = timeline.findIndex(({ date, commit, tipOid }) => {
        cachedTipOid = cachedDayToTipMap.get(date) ?? cachedTipOid
        return (
            !cachedDates.has(date) ||
            tipOid !== cachedTipOid ||
            commit?.commits.some(({ hash }) => !cachedAncestors.has(hash))
        )
    })
    if (firstAffectedIndex === 0) return recomputeFully()

    const keptCount = firstAffectedIndex === -1 ? timeline.length : firstAffectedIndex
    const newDays = await processDays({
        repo,
        timeline: timeline.slice(keptCount),
        gitCache,
        seedOid: timeline[keptCount - 1].tipOid,
    })
    const keptDates = new Set(timeline.slice(0, keptCount).map((day) => day.date))
    const keptDays = cachedResult.days.filter((day) => keptDates.has(day.date))
    return buildResult(repo, [...keptDays, ...newDays], mailmapOid, repoSizeBytes)
}
