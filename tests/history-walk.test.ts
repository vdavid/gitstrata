import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import git from 'isomorphic-git'
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as os from 'node:os'
import { collectAncestorOids, getCommitsByDate, type DailyCommit } from '#lib/git/history.js'

let dir: string
let emptyTree: string

beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'history-walk-test-'))
    await git.init({ fs, dir, defaultBranch: 'main' })
    emptyTree = await git.writeTree({ fs, dir, tree: [] })
})

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

const commit = (message: string, date: string, parents: string[], author = 'Ann'): Promise<string> => {
    const signature = {
        name: author,
        email: `${author.toLowerCase()}@example.com`,
        timestamp: Date.parse(date) / 1000,
        timezoneOffset: 0,
    }
    return git.commit({
        fs,
        dir,
        message,
        tree: emptyTree,
        parent: parents,
        author: signature,
        committer: signature,
        ref: 'refs/heads/main',
        noUpdateBranch: true,
    })
}

const listHashes = (days: DailyCommit[]): string[] => days.flatMap((day) => day.commits.map((c) => c.hash))

/** Main with a three-commit branch merged every fifth day, so several branches are open at most points of the walk. */
const buildMergyHistory = async () => {
    const all: string[] = []
    const add = async (message: string, date: Date, parents: string[]) => {
        const oid = await commit(message, date.toISOString(), parents)
        all.push(oid)
        return oid
    }
    const dayAt = (day: number, hour: number) => new Date(Date.UTC(2024, 0, day, hour))

    let main = await add('root', dayAt(1, 0), [])
    let branch: string | undefined
    for (let day = 2; day <= 31; day++) {
        const base = main
        main = await add(`main ${day}`, dayAt(day, 12), [base])
        if (day % 5 === 0) {
            if (branch) main = await add(`merge ${day}`, dayAt(day, 13), [main, branch])
            // An unrelated root, reachable through this branch alone
            const orphan = await add(`orphan ${day}`, dayAt(day, 1), [])
            branch = await add(`branch ${day}`, dayAt(day, 14), [base, orphan])
            for (const hour of [15, 16]) branch = await add(`branch ${day} ${hour}`, dayAt(day, hour), [branch])
        }
    }
    if (branch) main = await add('last merge', dayAt(31, 20), [main, branch])
    return { head: main, all }
}

describe('history walk', () => {
    it.each([1, 2, 3, 7, 5000])('visits every reachable commit once with batches of %i', async (batchSize) => {
        const { head, all } = await buildMergyHistory()
        const days = await getCommitsByDate({ fs, dir, ref: head, batchSize })
        expect(listHashes(days).sort()).toEqual([...all].sort())

        const ancestors = await collectAncestorOids({ fs, dir, ref: head, batchSize })
        expect(ancestors.size).toBe(all.length)
        expect(all.every((oid) => ancestors.has(oid))).toBe(true)
    })

    it('reports progress per batch, ending with the full count', async () => {
        const { head, all } = await buildMergyHistory()
        const reported: number[] = []
        await getCommitsByDate({ fs, dir, ref: head, batchSize: 10, onProgress: (count) => reported.push(count) })
        expect(reported.slice(0, 3)).toEqual([10, 20, 30])
        expect(reported.at(-1)).toBe(all.length)
    })

    it('stops when aborted from a separate task mid-walk', async () => {
        const { head } = await buildMergyHistory()
        const controller = new AbortController()
        const reported: number[] = []
        const walk = getCommitsByDate({
            fs,
            dir,
            ref: head,
            batchSize: 5,
            signal: controller.signal,
            onProgress: (count) => {
                reported.push(count)
                // Like a cancel message reaching the worker: it only runs if the walk yields to the event loop
                setTimeout(() => controller.abort(), 0)
            },
        })
        await expect(walk).rejects.toThrow('Cancelled')
        expect(reported).toEqual([5])
    })
})

describe('order within a day', () => {
    const noon = '2024-01-01T12:00:00Z'

    it('puts parents before children when timestamps are equal, and the last one is the hash of the day', async () => {
        const chain: string[] = []
        for (let i = 0; i < 6; i++) chain.push(await commit(`step ${i}`, noon, chain.slice(-1)))
        const [day] = await getCommitsByDate({ fs, dir, ref: chain[5] })
        expect(day.commits.map((c) => c.hash)).toEqual(chain)
        expect(day.hash).toBe(chain[5])
    })

    it('takes the latest author timestamp as the hash of the day, even when it is not the tip', async () => {
        const late = await commit('late', '2024-01-01T18:00:00Z', [])
        const tip = await commit('tip', '2024-01-01T09:00:00Z', [late])
        const [day] = await getCommitsByDate({ fs, dir, ref: tip })
        expect(day.hash).toBe(late)
        expect(day.commits.map((c) => c.hash)).toEqual([tip, late])
    })

    it('gives a day the same content whichever later commit the walk starts from', async () => {
        const root = await commit('root', '2023-12-31T12:00:00Z', [])
        const sides: string[] = []
        for (const name of ['Ann', 'Bob', 'Cy', 'Dee']) sides.push(await commit(name, noon, [root], name))
        const head1 = await commit('head 1', '2024-01-02T12:00:00Z', sides)
        const head2 = await commit('head 2', '2024-01-02T12:00:00Z', [...sides].reverse())

        const days1 = await getCommitsByDate({ fs, dir, ref: head1 })
        const days2 = await getCommitsByDate({ fs, dir, ref: head2 })
        expect(days1[1].commits).toHaveLength(4)
        expect(days2[1]).toEqual(days1[1])
    })
})
