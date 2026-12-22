import git from 'isomorphic-git'
import * as nodeFs from 'node:fs'
import * as path from 'node:path'
import * as os from 'node:os'
import type { LocalRepo } from '#lib/git/pipeline.js'
import type { AnalysisResult, ProgressEvent } from '#lib/types.js'

export type Files = Record<string, string>

const toTimestamp = (date: string, hour = 12): number =>
    Math.floor(Date.parse(`${date}T${String(hour).padStart(2, '0')}:00:00Z`) / 1000)

export const lines = (count: number, prefix = 'line'): string =>
    Array.from({ length: count }, (_, i) => `${prefix} ${i}`).join('\n') + '\n'

/** Files whose content starts with this get committed as symlinks. */
export const symlinkMarker = 'symlink:'

/** A repo on node fs whose commits are built from in-memory snapshots, so branches and back-dated commits are easy. */
export const createRepo = () => {
    const dir = nodeFs.mkdtempSync(path.join(os.tmpdir(), 'git-strata-test-'))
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
        /** Author date */
        date: string
        hour?: number
        /** Committer date, when it differs from the author date (rebased or applied later) */
        committed?: string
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
            committer: { ...signature, timestamp: toTimestamp(options.committed ?? options.date, options.hour) },
            ref: 'refs/heads/main',
            noUpdateBranch: options.updateMain === false,
        })
    }

    const init = () => git.init({ fs, dir, defaultBranch: 'main' })
    const cleanup = () => nodeFs.rmSync(dir, { recursive: true, force: true })

    return { fs, dir, init, commit, cleanup }
}

export type Repo = ReturnType<typeof createRepo>

export const makeLocalRepo = (repo: Repo, headOid: string, events: ProgressEvent[] = []): LocalRepo => ({
    fs: repo.fs,
    dir: repo.dir,
    repoUrl: 'https://example.com/test/repo',
    defaultBranch: 'main',
    headOid,
    signal: new AbortController().signal,
    onProgress: (event) => events.push(event),
})

/** The largest `total` among per-day progress events: how many day entries the run counted. */
export const countProcessedDays = (events: ProgressEvent[]): number =>
    Math.max(0, ...events.map((e) => (e.type === 'process' ? e.total : 0)))

export const withoutTimestamp = (result: AnalysisResult) => ({ ...result, analyzedAt: '' })
