import { describe, it, expect, afterEach } from 'vitest'
import git from 'isomorphic-git'
import * as nodeFs from 'node:fs'
import * as path from 'node:path'
import * as os from 'node:os'
import { analyzeLocalRepo, rollOnAnalysis, type LocalRepo } from '#lib/git/pipeline.js'
import { countLinesForCommit } from '#lib/git/count.js'
import type { AnalysisResult, ProgressEvent } from '#lib/types.js'

type Files = Record<string, string>

const toTimestamp = (date: string, hour = 12): number =>
    Math.floor(Date.parse(`${date}T${String(hour).padStart(2, '0')}:00:00Z`) / 1000)

const lines = (count: number, prefix = 'line'): string =>
    Array.from({ length: count }, (_, i) => `${prefix} ${i}`).join('\n') + '\n'

/** Files whose content starts with this get committed as symlinks. */
const symlinkMarker = 'symlink:'

/** A repo on node fs whose commits are built from in-memory snapshots, so branches and back-dated commits are easy. */
const createRepo = () => {
    const dir = nodeFs.mkdtempSync(path.join(os.tmpdir(), 'roll-on-test-'))
    const fs = nodeFs

    const writeTree = async (files: Files): Promise<string> => {
        const blobs: Array<{ mode: string; path: string; oid: string; type: 'blob' | 'tree' }> = []
        const subdirs = new Map<string, Files>()
        for (const [filePath, content] of Object.entries(files)) {
            const [head, ...rest] = filePath.split('/')
            if (rest.length === 0) {
                const oid = await git.writeBlob({ fs, dir, blob: new TextEncoder().encode(content) })
                const mode = content.startsWith(symlinkMarker) ? '120000' : '100644'
                blobs.push({ mode, path: head, oid, type: 'blob' })
            } else {
                const sub = subdirs.get(head) ?? {}
                sub[rest.join('/')] = content
                subdirs.set(head, sub)
            }
        }
        for (const [name, sub] of subdirs) {
            blobs.push({ mode: '040000', path: name, oid: await writeTree(sub), type: 'tree' })
        }
        return git.writeTree({ fs, dir, tree: blobs })
    }

    const commit = async (options: {
        files: Files
        date: string
        hour?: number
        parents: string[]
        author?: string
        message?: string
        updateMain?: boolean
    }): Promise<string> => {
        const author = options.author ?? 'Ann'
        const signature = {
            name: author,
            email: `${author.toLowerCase()}@example.com`,
            timestamp: toTimestamp(options.date, options.hour),
            timezoneOffset: 0,
        }
        return git.commit({
            fs,
            dir,
            message: options.message ?? `${author} on ${options.date}`,
            tree: await writeTree(options.files),
            parent: options.parents,
            author: signature,
            committer: signature,
            ref: 'refs/heads/main',
            noUpdateBranch: options.updateMain === false,
        })
    }

    const init = () => git.init({ fs, dir, defaultBranch: 'main' })
    const cleanup = () => nodeFs.rmSync(dir, { recursive: true, force: true })

    return { fs, dir, init, commit, cleanup }
}

type Repo = ReturnType<typeof createRepo>

const makeLocalRepo = (repo: Repo, headOid: string, events: ProgressEvent[] = []): LocalRepo => ({
    fs: repo.fs,
    dir: repo.dir,
    repoUrl: 'https://example.com/test/repo',
    defaultBranch: 'main',
    headOid,
    signal: new AbortController().signal,
    onProgress: (event) => events.push(event),
})

/** The largest `total` among per-day progress events: how many day entries the run counted. */
const countProcessedDays = (events: ProgressEvent[]): number =>
    Math.max(0, ...events.map((e) => (e.type === 'process' ? e.total : 0)))

const withoutTimestamp = (result: AnalysisResult) => ({ ...result, analyzedAt: '' })

/** H1: three commits on main across 2024-01-01..05. */
const buildBaseHistory = async (repo: Repo) => {
    const base: Files = { 'src/a.ts': lines(3), 'README.md': lines(2, 'doc') }
    const c1 = await repo.commit({ files: base, date: '2024-01-01', parents: [] })
    const c2Files = { ...base, 'src/a.ts': lines(5), 'tools/b.py': lines(4, 'py') }
    const c2 = await repo.commit({ files: c2Files, date: '2024-01-03', parents: [c1], author: 'Bob' })
    const c3Files = { ...c2Files, 'tests/a.test.ts': lines(6, 'test') }
    const c3 = await repo.commit({ files: c3Files, date: '2024-01-05', parents: [c2] })
    return { c1, c2, c3, c2Files, c3Files }
}

describe('rollOnAnalysis', () => {
    let repo: Repo

    afterEach(() => repo.cleanup())

    it('matches a full analysis when a back-dated branch gets merged', async () => {
        repo = createRepo()
        await repo.init()
        const { c2, c3, c2Files, c3Files } = await buildBaseHistory(repo)
        const cached = await analyzeLocalRepo(makeLocalRepo(repo, c3))

        // Feature branch authored on 2024-01-02, before the last cached day, merged later
        const f1 = await repo.commit({
            files: { ...c2Files, 'src/c.go': lines(7, 'go') },
            date: '2024-01-02',
            parents: [c2],
            author: 'Dee',
            updateMain: false,
        })
        const c4Files = { ...c3Files, 'src/a.ts': lines(8) }
        const c4 = await repo.commit({ files: c4Files, date: '2024-01-06', parents: [c3] })
        const mergedFiles = { ...c4Files, 'src/c.go': lines(7, 'go') }
        const merge = await repo.commit({ files: mergedFiles, date: '2024-01-07', parents: [c4, f1] })
        const c5 = await repo.commit({
            files: { ...mergedFiles, 'src/d.ts': lines(2) },
            date: '2024-01-09',
            parents: [merge],
            author: 'Cy',
        })

        const full = await analyzeLocalRepo(makeLocalRepo(repo, c5))
        const events: ProgressEvent[] = []
        const rolled = await rollOnAnalysis(makeLocalRepo(repo, c5, events), cached)

        // The back-dated commit changes 2024-01-02 onwards, so the cached days are no longer a valid prefix
        expect(full.days.slice(0, cached.days.length)).not.toEqual(cached.days)
        expect(withoutTimestamp(rolled)).toEqual(withoutTimestamp(full))
        // Rewound to 2024-01-02, counted 2024-01-02..09
        expect(countProcessedDays(events)).toBe(8)
    })

    it('counts only the new days when commits land after the cache', async () => {
        repo = createRepo()
        await repo.init()
        const { c3, c3Files } = await buildBaseHistory(repo)
        const cached = await analyzeLocalRepo(makeLocalRepo(repo, c3))

        const c4 = await repo.commit({
            files: { ...c3Files, 'src/a.ts': lines(9) },
            date: '2024-01-08',
            parents: [c3],
            author: 'Bob',
        })
        const full = await analyzeLocalRepo(makeLocalRepo(repo, c4))
        const events: ProgressEvent[] = []
        const rolled = await rollOnAnalysis(makeLocalRepo(repo, c4, events), cached)

        expect(withoutTimestamp(rolled)).toEqual(withoutTimestamp(full))
        // 2024-01-06..08: two carried-forward gap days, then the new commit
        expect(countProcessedDays(events)).toBe(3)
    })

    it('returns the cached result when there are no new commits', async () => {
        repo = createRepo()
        await repo.init()
        const { c3 } = await buildBaseHistory(repo)
        const cached = await analyzeLocalRepo(makeLocalRepo(repo, c3))
        const events: ProgressEvent[] = []
        const rolled = await rollOnAnalysis(makeLocalRepo(repo, c3, events), cached)

        expect(withoutTimestamp(rolled)).toEqual(withoutTimestamp(cached))
        expect(countProcessedDays(events)).toBe(0)
    })

    it('recomputes fully when history was rewritten', async () => {
        repo = createRepo()
        await repo.init()
        const { c2, c3, c2Files } = await buildBaseHistory(repo)
        const cached = await analyzeLocalRepo(makeLocalRepo(repo, c3))

        // Force-push: c3 replaced by a different commit on the same day
        const rewritten = await repo.commit({
            files: { ...c2Files, 'tests/a.test.ts': lines(1, 'test') },
            date: '2024-01-05',
            parents: [c2],
            message: 'Rewritten',
        })
        const full = await analyzeLocalRepo(makeLocalRepo(repo, rewritten))
        const events: ProgressEvent[] = []
        const rolled = await rollOnAnalysis(makeLocalRepo(repo, rewritten, events), cached)

        expect(withoutTimestamp(rolled)).toEqual(withoutTimestamp(full))
        expect(countProcessedDays(events)).toBe(full.days.length)
    })

    it('recomputes fully when .mailmap changes', async () => {
        repo = createRepo()
        await repo.init()
        const { c3, c3Files } = await buildBaseHistory(repo)
        const cached = await analyzeLocalRepo(makeLocalRepo(repo, c3))

        const c4 = await repo.commit({
            files: { ...c3Files, '.mailmap': 'Robert <robert@example.com> Bob <bob@example.com>\n' },
            date: '2024-01-08',
            parents: [c3],
        })
        const full = await analyzeLocalRepo(makeLocalRepo(repo, c4))
        const rolled = await rollOnAnalysis(makeLocalRepo(repo, c4), cached)

        // Past days now credit Robert, which only a full recompute produces
        expect(full.days[2].authors).toEqual(['Robert <robert@example.com>'])
        expect(withoutTimestamp(rolled)).toEqual(withoutTimestamp(full))
    })

    it('recomputes fully when the cached result predates the counting engine version', async () => {
        repo = createRepo()
        await repo.init()
        const { c3 } = await buildBaseHistory(repo)
        const cached = await analyzeLocalRepo(makeLocalRepo(repo, c3))
        const legacy = { ...cached, engineVersion: undefined }
        const events: ProgressEvent[] = []
        const rolled = await rollOnAnalysis(makeLocalRepo(repo, c3, events), legacy)

        expect(withoutTimestamp(rolled)).toEqual(withoutTimestamp(cached))
        expect(countProcessedDays(events)).toBe(cached.days.length)
    })
})

describe('C/C++ header classification', () => {
    let repo: Repo

    afterEach(() => repo.cleanup())

    /** `.h` files predate any `.cpp`; a `.cpp` lands on 01-03 and is deleted on 01-05, along with a header edit. */
    const buildHeaderHistory = async (repo: Repo) => {
        const c1Files: Files = { 'src/a.h': lines(3, 'h'), 'src/a.c': lines(2, 'c') }
        const c1 = await repo.commit({ files: c1Files, date: '2024-01-01', parents: [] })
        const c2Files = { ...c1Files, 'src/b.cpp': lines(4, 'cpp') }
        const c2 = await repo.commit({ files: c2Files, date: '2024-01-03', parents: [c1] })
        const base = { ...c1Files, 'src/a.h': lines(3, 'header') }
        const c3 = await repo.commit({ files: base, date: '2024-01-05', parents: [c2] })
        return { c1, c2, c3, base }
    }

    const languagesOn = (result: AnalysisResult, date: string) =>
        Object.fromEntries(
            Object.entries(result.days.find((day) => day.date === date)?.languages ?? {}).map(([id, count]) => [
                id,
                count.total,
            ]),
        )

    it('classifies .h by the tree of each day alone', async () => {
        repo = createRepo()
        await repo.init()
        const { c3 } = await buildHeaderHistory(repo)
        const result = await analyzeLocalRepo(makeLocalRepo(repo, c3))

        expect(languagesOn(result, '2024-01-01')).toEqual({ c: 5 })
        expect(languagesOn(result, '2024-01-02')).toEqual({ c: 5 })
        expect(languagesOn(result, '2024-01-03')).toEqual({ c: 2, cpp: 7 })
        expect(languagesOn(result, '2024-01-04')).toEqual({ c: 2, cpp: 7 })
        expect(languagesOn(result, '2024-01-05')).toEqual({ c: 5 })
        // Velocity counts written lines only: the flips move the `.h` lines between languages without activity
        const day3 = result.days.find((day) => day.date === '2024-01-03')
        const day5 = result.days.find((day) => day.date === '2024-01-05')
        expect([day3?.languageAdded, day3?.languageRemoved]).toEqual([{ cpp: 4 }, {}])
        expect([day5?.languageAdded, day5?.languageRemoved]).toEqual([{}, { cpp: 4 }])
    })

    it('rolls on to the same result as a full run after .cpp files came and went', async () => {
        repo = createRepo()
        await repo.init()
        const { c3, base } = await buildHeaderHistory(repo)
        const cached = await analyzeLocalRepo(makeLocalRepo(repo, c3))

        const c4 = await repo.commit({
            files: { ...base, 'src/a.c': lines(6, 'c') },
            date: '2024-01-07',
            parents: [c3],
        })
        const full = await analyzeLocalRepo(makeLocalRepo(repo, c4))
        const rolled = await rollOnAnalysis(makeLocalRepo(repo, c4), cached)

        expect(languagesOn(full, '2024-01-07')).toEqual({ c: 9 })
        expect(withoutTimestamp(rolled)).toEqual(withoutTimestamp(full))
    })

    it('ignores cached .h decisions made under a different tree', async () => {
        repo = createRepo()
        await repo.init()
        const { c1, c2 } = await buildHeaderHistory(repo)
        const blobCache = new Map()
        const countAt = (commitOid: string) =>
            countLinesForCommit(
                { fs: repo.fs, dir: repo.dir, commitOid, blobCache, contentCache: new Map() },
                '2024-01-01',
                [],
            )

        expect((await countAt(c1)).languages.c?.total).toBe(5)
        // Same `.h` blob and path, now next to a `.cpp`: the shared cache must not answer "C"
        expect((await countAt(c2)).languages.cpp?.total).toBe(7)
    })
})

describe('unrecognized files', () => {
    let repo: Repo

    afterEach(() => repo.cleanup())

    const findDay = (result: AnalysisResult, date: string) => result.days.find((day) => day.date === date)

    it('breaks them down by extension or filename, biggest first, and keeps the top five', async () => {
        repo = createRepo()
        await repo.init()
        const files: Files = {
            'a.xyz': lines(9),
            'b.XYZ': lines(1),
            constructor: lines(8),
            'c.q1': lines(4),
            'd.q2': lines(3),
            'e.q3': lines(2),
            'f.q4': lines(1),
            'g.ts': lines(5),
        }
        const c1 = await repo.commit({ files, date: '2024-01-01', parents: [] })
        const day = findDay(await analyzeLocalRepo(makeLocalRepo(repo, c1)), '2024-01-01')

        expect(day?.languages.other.total).toBe(28)
        expect(Object.entries(day?.unrecognized ?? {})).toEqual([
            ['.xyz', 10],
            ['constructor', 8],
            ['.q1', 4],
            ['.q2', 3],
            ['.q3', 2],
        ])
    })

    it('counts scripts by shebang and leaves symlinks out', async () => {
        repo = createRepo()
        await repo.init()
        const files: Files = { 'bin/run': '#!/bin/sh\necho hi\n', 'link.xyz': `${symlinkMarker}bin/run` }
        const c1 = await repo.commit({ files, date: '2024-01-01', parents: [] })
        const day = findDay(await analyzeLocalRepo(makeLocalRepo(repo, c1)), '2024-01-01')

        expect(day?.languages).toEqual({ shell: { total: 2 } })
        expect(day?.unrecognized).toBeUndefined()
    })

    it('rolls on to the same result as a full run when files change kind', async () => {
        repo = createRepo()
        await repo.init()
        const c1Files: Files = {
            'src/config.h.in': lines(3),
            'src/a.c': lines(2),
            'bin/run': '#!/bin/sh\n' + lines(4),
            'bin/link': lines(2),
            'data.xyz': lines(6),
        }
        const c1 = await repo.commit({ files: c1Files, date: '2024-01-01', parents: [] })
        const c2Files = { ...c1Files, 'src/b.cpp': lines(4) }
        const c2 = await repo.commit({ files: c2Files, date: '2024-01-03', parents: [c1] })
        const cached = await analyzeLocalRepo(makeLocalRepo(repo, c2))

        const c3Files: Files = {
            'src/config.h.in': lines(3),
            'src/a.c': lines(2),
            'bin/run': '#!/usr/bin/env python3\n' + lines(5),
            'bin/link': `${symlinkMarker}run`,
            'data.xyz': lines(7),
            'more.abc': lines(2),
        }
        const c3 = await repo.commit({ files: c3Files, date: '2024-01-06', parents: [c2] })
        const full = await analyzeLocalRepo(makeLocalRepo(repo, c3))
        const rolled = await rollOnAnalysis(makeLocalRepo(repo, c3), cached)

        expect(findDay(full, '2024-01-04')?.unrecognized).toEqual({ '.xyz': 6, link: 2 })
        const lastDay = findDay(full, '2024-01-06')
        expect(lastDay?.unrecognized).toEqual({ '.xyz': 7, '.abc': 2 })
        expect(lastDay?.languages.c.total).toBe(5)
        expect(lastDay?.languages.python.total).toBe(6)
        expect(withoutTimestamp(rolled)).toEqual(withoutTimestamp(full))
    })
})

describe('extensions shared by two kinds of files', () => {
    let repo: Repo

    afterEach(() => repo.cleanup())

    it('decides by content, and rolls on to the same result as a full run when a file changes kind', async () => {
        repo = createRepo()
        await repo.init()
        const qt = '<?xml version="1.0"?>\n<TS version="2.1">\n</TS>\n'
        const cram = 'Run it:\n\n  $ dune build\n'
        const c1Files: Files = { 'app_hu.ts': qt, 'main.ts': lines(4), 'test/run.t': cram, 'flip.ts': lines(2) }
        const c1 = await repo.commit({ files: c1Files, date: '2024-01-01', parents: [] })
        const cached = await analyzeLocalRepo(makeLocalRepo(repo, c1))
        expect(cached.days[0].languages).toEqual({
            translations: { total: 3 },
            typescript: { total: 6, prod: 6, test: 0 },
            cram: { total: 3, prod: 0, test: 3 },
        })

        const c2Files: Files = { ...c1Files, 'flip.ts': qt, 'test/run.t': 'use strict;\n' }
        const c2 = await repo.commit({ files: c2Files, date: '2024-01-03', parents: [c1] })
        const full = await analyzeLocalRepo(makeLocalRepo(repo, c2))
        const rolled = await rollOnAnalysis(makeLocalRepo(repo, c2), cached)

        expect(full.days.at(-1)?.languages).toEqual({
            translations: { total: 6 },
            typescript: { total: 4, prod: 4, test: 0 },
            perl: { total: 1, prod: 0, test: 1 },
        })
        expect(withoutTimestamp(rolled)).toEqual(withoutTimestamp(full))
    })

    it('still looks at files that are not valid UTF-8', async () => {
        repo = createRepo()
        await repo.init()
        await repo.commit({ files: { 'a.md': 'a\n' }, date: '2024-01-01', parents: [] })
        const latin1 = (text: string) => new Uint8Array([...text].map((char) => char.charCodeAt(0)))
        const write = (blob: Uint8Array) => git.writeBlob({ fs: repo.fs, dir: repo.dir, blob })
        const tree = await git.writeTree({
            fs: repo.fs,
            dir: repo.dir,
            tree: [
                { mode: '100644', path: 'app_hu.ts', oid: await write(latin1('<TS>\nk\xe9k\n</TS>\n')), type: 'blob' },
                { mode: '100644', path: 'b.t', oid: await write(latin1('use utf8;\n# \xe9\n')), type: 'blob' },
            ],
        })
        const signature = { name: 'Ann', email: 'ann@example.com', timestamp: 1_704_300_000, timezoneOffset: 0 }
        const c1 = await git.commit({
            fs: repo.fs,
            dir: repo.dir,
            message: 'latin1',
            tree,
            parent: [],
            author: signature,
            ref: 'refs/heads/latin1',
        })
        const result = await analyzeLocalRepo(makeLocalRepo(repo, c1))
        expect(result.days[0].languages).toEqual({
            translations: { total: 3 },
            perl: { total: 2, prod: 0, test: 2 },
        })
    })
})

describe('same-second commits', () => {
    let repo: Repo

    afterEach(() => repo.cleanup())

    it('rolls on to the same result as a full run when a later merge reaches them in another order', async () => {
        repo = createRepo()
        await repo.init()
        const root = await repo.commit({ files: { 'a.ts': lines(1) }, date: '2024-01-01', parents: [] })
        const authors = ['Ann', 'Bob', 'Cy', 'Dee']
        const sides: string[] = []
        for (const [i, author] of authors.entries()) {
            const files = { 'a.ts': lines(1), [`${author}.ts`]: lines(i + 2) }
            sides.push(await repo.commit({ files, date: '2024-01-02', parents: [root], author }))
        }
        const files = Object.fromEntries(authors.map((author, i) => [`${author}.ts`, lines(i + 2)]))
        const c1 = await repo.commit({ files, date: '2024-01-04', parents: sides })
        const cached = await analyzeLocalRepo(makeLocalRepo(repo, c1))
        const c2 = await repo.commit({ files, date: '2024-01-06', parents: [...sides].reverse().concat(c1) })

        const full = await analyzeLocalRepo(makeLocalRepo(repo, c2))
        const events: ProgressEvent[] = []
        const rolled = await rollOnAnalysis(makeLocalRepo(repo, c2, events), cached)
        expect(withoutTimestamp(rolled)).toEqual(withoutTimestamp(full))
        // Rolled on for real: 2024-01-05 and 2024-01-06
        expect(countProcessedDays(events)).toBe(2)
    })
})
