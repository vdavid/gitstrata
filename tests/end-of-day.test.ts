import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { isDefaultBranchMergedIn } from '#lib/git/mainline.js'
import { analyzeLocalRepo, rollOnAnalysis } from '#lib/git/pipeline.js'
import type { AnalysisResult, ProgressEvent } from '#lib/types.js'
import { countProcessedDays, createRepo, lines, makeLocalRepo, withoutTimestamp, type Repo } from './test-repo'

let repo: Repo

beforeEach(async () => {
    repo = createRepo()
    await repo.init()
})
afterEach(() => repo.cleanup())

const analyze = (headOid: string) => analyzeLocalRepo(makeLocalRepo(repo, headOid))

/** `{ '01': 5, ... }`: total lines by day of January 2024 */
const totalsByDay = (result: AnalysisResult) =>
    Object.fromEntries(result.days.map((day) => [day.date.replace('2024-01-', ''), day.total]))

const commitCounts = (result: AnalysisResult) =>
    Object.fromEntries(
        result.days.filter((day) => day.commitCount > 0).map((day) => [day.date.slice(-2), day.commitCount]),
    )

/** Every head's cached result must roll on to exactly what a full run of the last head gives. */
const expectRollOnToMatch = async (cachedHeads: string[], head: string) => {
    const full = await analyze(head)
    for (const cachedHead of cachedHeads) {
        const cached = await analyze(cachedHead)
        const rolled = await rollOnAnalysis(makeLocalRepo(repo, head), cached)
        expect(withoutTimestamp(rolled)).toEqual(withoutTimestamp(full))
    }
    return full
}

const file = (count: number) => ({ 'a.ts': lines(count) })

describe('the size of a day is what the default branch held at the end of it', () => {
    it('shows a rebased commit from the day it landed, and credits it to the day it was written', async () => {
        const c1 = await repo.commit({ files: file(10), date: '2024-01-01', parents: [] })
        const c2 = await repo.commit({ files: file(20), date: '2024-01-04', parents: [c1] })
        // Written on the 2nd, rebased on top of the 4th's work
        const files = { ...file(20), 'b.py': lines(5) }
        const c3 = await repo.commit({ files, date: '2024-01-02', committed: '2024-01-06', parents: [c2] })

        const full = await expectRollOnToMatch([c1, c2], c3)
        expect(totalsByDay(full)).toEqual({ '01': 10, '02': 10, '03': 10, '04': 20, '05': 20, '06': 25 })
        expect(commitCounts(full)).toEqual({ '01': 1, '02': 1, '04': 1 })
        expect(full.days[1].languageAdded).toEqual({ python: 5 })
        expect(full.days[5]).toMatchObject({ commitCount: 0, authors: [], languageAdded: {} })
    })

    it('shows a long-lived branch from the day it was merged', async () => {
        const root = await repo.commit({ files: file(10), date: '2024-01-01', parents: [] })
        const main = await repo.commit({ files: file(12), date: '2024-01-03', parents: [root] })
        const branchFiles = (count: number) => ({ ...file(10), 'b.py': lines(count) })
        const b1 = await repo.commit({ files: branchFiles(100), date: '2024-01-02', parents: [root] })
        const b2 = await repo.commit({ files: branchFiles(200), date: '2024-01-04', parents: [b1] })
        const merged = { ...file(12), 'b.py': lines(200) }
        const merge = await repo.commit({ files: merged, date: '2024-01-06', parents: [main, b2] })
        const head = await repo.commit({ files: { ...merged, ...file(13) }, date: '2024-01-07', parents: [merge] })

        const full = await expectRollOnToMatch([root, main, merge], head)
        expect(totalsByDay(full)).toEqual({
            '01': 10,
            '02': 10,
            '03': 12,
            '04': 12,
            '05': 12,
            '06': 212,
            '07': 213,
        })
    })

    it('lets chain order win when committer dates are out of order', async () => {
        const c1 = await repo.commit({ files: file(10), date: '2024-01-01', parents: [] })
        const c2 = await repo.commit({ files: file(20), date: '2024-01-05', parents: [c1] })
        // The machine's clock was behind: c2 must have been there already by the 3rd
        const c3 = await repo.commit({ files: file(30), date: '2024-01-03', parents: [c2] })
        const c4 = await repo.commit({ files: file(40), date: '2024-01-04', hour: 20, parents: [c3] })
        const c5 = await repo.commit({ files: file(45), date: '2024-01-04', hour: 8, parents: [c4] })

        const full = await expectRollOnToMatch([c1, c2, c3, c4], c5)
        expect(totalsByDay(full)).toEqual({ '01': 10, '02': 10, '03': 30, '04': 45, '05': 45 })
    })

    it('ends with the tree of HEAD, whichever date is the latest', async () => {
        const c1 = await repo.commit({ files: file(10), date: '2024-01-01', parents: [] })
        const lateLanding = await repo.commit({
            files: file(20),
            date: '2024-01-02',
            committed: '2024-01-05',
            parents: [c1],
        })
        expect(totalsByDay(await expectRollOnToMatch([c1], lateLanding))).toMatchObject({ '04': 10, '05': 20 })

        const authoredInTheFuture = await repo.commit({
            files: file(30),
            date: '2024-01-08',
            committed: '2024-01-06',
            parents: [lateLanding],
        })
        const full = await expectRollOnToMatch([c1, lateLanding], authoredInTheFuture)
        expect(totalsByDay(full)).toMatchObject({ '05': 20, '06': 30, '08': 30 })
        expect(full.days).toHaveLength(8)
    })

    it('starts empty when commits were written before anything landed', async () => {
        const root = await repo.commit({ files: file(10), date: '2024-01-04', parents: [] })
        // An older project gets merged in, so its commits predate this branch
        const old = await repo.commit({ files: { 'b.py': lines(5) }, date: '2024-01-02', parents: [] })
        const files = { ...file(10), 'b.py': lines(5) }
        const merge = await repo.commit({ files, date: '2024-01-05', parents: [root, old] })

        const full = await expectRollOnToMatch([root], merge)
        expect(totalsByDay(full)).toEqual({ '02': 0, '03': 0, '04': 10, '05': 15 })
        expect(full.days[0]).toMatchObject({ commitCount: 1, languages: {}, languageAdded: { python: 5 } })
    })

    it('goes by author dates where the start of the history was rewritten', async () => {
        // Rewriting every commit resets committer dates, but a root commit can't have landed on top of anything
        const rewritten = '2024-01-09'
        const c1 = await repo.commit({ files: file(10), date: '2024-01-01', committed: rewritten, parents: [] })
        const c2 = await repo.commit({ files: file(20), date: '2024-01-05', committed: rewritten, parents: [c1] })
        const c3 = await repo.commit({ files: file(30), date: '2024-01-03', committed: rewritten, parents: [c2] })
        const c4 = await repo.commit({ files: file(40), date: '2024-01-10', parents: [c3] })
        const c5 = await repo.commit({
            files: file(50),
            date: '2024-01-06',
            committed: '2024-01-12',
            parents: [c4],
        })

        const full = await expectRollOnToMatch([c1, c2, c3, c4], c5)
        expect(totalsByDay(full)).toMatchObject({
            '01': 10,
            '04': 10,
            '05': 30,
            '09': 30,
            '10': 40,
            '11': 40,
            '12': 50,
        })
    })

    it('counts only the days that changed when old work lands', async () => {
        const c1 = await repo.commit({ files: file(10), date: '2024-01-01', parents: [] })
        const c2 = await repo.commit({ files: file(20), date: '2024-01-08', parents: [c1] })
        const cached = await analyze(c2)
        const c3 = await repo.commit({ files: file(30), date: '2024-01-07', committed: '2024-01-10', parents: [c2] })
        const events: ProgressEvent[] = []
        const rolled = await rollOnAnalysis(makeLocalRepo(repo, c3, events), cached)
        expect(withoutTimestamp(rolled)).toEqual(withoutTimestamp(await analyze(c3)))
        // 2024-01-07 (written) to 2024-01-10 (landed)
        expect(countProcessedDays(events)).toBe(4)
    })
})

describe('merges that swap the default branch with another one', () => {
    /** `other` forks off `root`; the merge has it as first parent, and the default branch as second. */
    const buildSwappedMerge = async (message: string) => {
        const root = await repo.commit({ files: file(10), date: '2024-01-01', parents: [] })
        const main = await repo.commit({ files: file(12), date: '2024-01-03', parents: [root] })
        const other = await repo.commit({
            files: { ...file(10), 'b.py': lines(100) },
            date: '2024-01-02',
            parents: [root],
        })
        const files = { ...file(12), 'b.py': lines(100) }
        const merge = await repo.commit({ files, date: '2024-01-05', parents: [other, main], message })
        const head = await repo.commit({ files: { ...files, 'c.go': lines(1) }, date: '2024-01-06', parents: [merge] })
        return { root, main, other, merge, head }
    }
    const followsDefaultBranch = { '01': 10, '02': 10, '03': 12, '04': 12, '05': 112, '06': 113 }
    const followsFirstParent = { '01': 10, '02': 110, '03': 110, '04': 110, '05': 112, '06': 113 }

    it.each([
        "Merge branch 'main' into feature",
        "Merge branch 'main' of https://example.com/test/repo",
        "Merge branch 'main' of git@example.com:test/repo.git",
        "Merge branch 'main' of github.com:Test/Repo into feature\n\nDetails",
        "Merge remote-tracking branch 'origin/main'",
        "Merge remote-tracking branch 'origin/main' into feature",
        // The default branch used to have the other common name
        "Merge branch 'master' into feature",
    ])('follows the default branch through "%s"', async (message) => {
        const { root, main, merge, head } = await buildSwappedMerge(message)
        // `main` was the tip before the merge, `root` before both sides
        expect(totalsByDay(await expectRollOnToMatch([root, main, merge], head))).toEqual(followsDefaultBranch)
    })

    it.each([
        "Merge branch 'feature'",
        "Merge branch 'main' of https://example.com/someone-else/repo",
        "Merge branch 'main' into main",
        "Merge branch 'maintenance' into feature",
        'Merge pull request #1 from someone/main',
        'Revert "Merge branch \'main\' into feature"',
    ])('follows the first parent through "%s"', async (message) => {
        const { root, other, head } = await buildSwappedMerge(message)
        expect(totalsByDay(await expectRollOnToMatch([root, other], head))).toEqual(followsFirstParent)
    })
})

describe('isDefaultBranchMergedIn, when the default branch is not main or master', () => {
    const identity = { defaultBranch: 'develop', repoUrl: 'https://example.com/test/repo' }

    it.each([
        ["Merge branch 'develop' into 'feature'", true],
        ["Merge branch 'develop' of https://example.com/test/repo into develop", true],
        // Git leaves out the target when it's `master` or `main`, so this was a release that develop then moved to
        ["Merge branch 'develop'", true],
        ["Merge branch 'master' into develop", false],
        ["Merge branch 'main' into feature", false],
        ["Merge remote-tracking branch 'upstream/develop' into feature", false],
    ])('%s: %s', (message, expected) => {
        expect(isDefaultBranchMergedIn(message, identity)).toBe(expected)
    })
})
