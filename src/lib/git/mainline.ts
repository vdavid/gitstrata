import git, { type FsClient } from 'isomorphic-git'
import { formatDate, yieldToEventLoop } from './history'

/** A commit that was the tip of the default branch at some point. Times are unix seconds. */
export interface MainlineCommit {
    oid: string
    authoredAt: number
    committedAt: number
}

interface BranchIdentity {
    defaultBranch: string
    repoUrl: string
}

const mergeMessagePattern = /^Merge (remote-tracking )?branch '([^']+)'(?: of (\S+))?(?: into (?:'([^']+)'|(\S+)))?$/

/**
 * Whether a merge commit brought the default branch into another one. If such a merge ends up on the default branch
 * (a fast-forward, or a `git pull` before a push), its SECOND parent is where the default branch was until then.
 * Git's own merge messages are the only record of that; anything else means "follow the first parent", as usual.
 */
export const isDefaultBranchMergedIn = (message: string, { defaultBranch, repoUrl }: BranchIdentity): boolean => {
    const match = mergeMessagePattern.exec(message.split('\n', 1)[0].trim())
    if (!match) return false
    const [, remoteTracking, sourceRef, sourceUrl, quotedTarget, plainTarget] = match

    // Many repos renamed their default branch, and old messages keep the old name
    const commonNames = ['main', 'master']
    const names = commonNames.includes(defaultBranch) ? commonNames : [defaultBranch]
    const source = remoteTracking ? sourceRef.replace(/^origin\//, '') : sourceRef
    if (!names.includes(source)) return false
    const target = quotedTarget ?? plainTarget

    if (remoteTracking || sourceUrl) {
        // A pull. Another repo's branch isn't ours, even if it has the same name.
        const isOurs = remoteTracking ? sourceRef.startsWith('origin/') : isSameRepo(sourceUrl, repoUrl)
        return isOurs && (target === undefined || target === source || !names.includes(target))
    }
    // Git leaves out the target when it's `master` or `main`
    return !names.includes(target ?? 'master')
}

/** Compare `owner/repo`, since the same repo has HTTPS and SSH URLs. */
const isSameRepo = (urlA: string, urlB: string): boolean => {
    const toPath = (url: string) =>
        url
            .toLowerCase()
            .replace(/\/$/, '')
            .replace(/\.git$/, '')
            .split(/[/:]/)
            .slice(-2)
            .join('/')
    return toPath(urlA) === toPath(urlB)
}

/** List the commits that were the tip of the default branch, oldest first, ending with `headOid`. */
export const readMainline = async (
    options: BranchIdentity & {
        fs: FsClient
        dir: string
        headOid: string
        gitCache?: object
        signal?: AbortSignal
    },
): Promise<MainlineCommit[]> => {
    const { fs, dir, headOid, gitCache, signal } = options
    const mainline: MainlineCommit[] = []
    let oid: string | undefined = headOid
    while (oid !== undefined) {
        const { commit } = await git.readCommit({ fs, dir, oid, cache: gitCache })
        mainline.push({ oid, authoredAt: commit.author.timestamp, committedAt: commit.committer.timestamp })
        const isSwapped = commit.parent.length === 2 && isDefaultBranchMergedIn(commit.message, options)
        oid = commit.parent[isSwapped ? 1 : 0]

        if (mainline.length % 5000 === 0) {
            await yieldToEventLoop()
            if (signal?.aborted) throw new Error('Cancelled')
        }
    }
    return mainline.reverse()
}

/**
 * Map each UTC day on which the default branch moved to its tip at the end of that day, in chronological order.
 *
 * A commit lands at its committer date, or earlier if a later commit in the chain has an earlier date: chain order
 * wins over clocks. The last entry is always HEAD.
 */
export const computeDayToTipMap = (mainline: MainlineCommit[]): Map<string, string> => {
    const landedAt = mainline.map((commit) => commit.committedAt)
    for (let i = landedAt.length - 2; i >= 0; i--) landedAt[i] = Math.min(landedAt[i], landedAt[i + 1])

    // Nothing was there for the root commit to land on. When it's committed on a later day than written, someone
    // rewrote the history from the start, which resets committer dates. Until the first commit that was committed on the
    // day it was written, author dates (in chain order) say more.
    let previous = -Infinity
    for (const [i, { authoredAt, committedAt }] of mainline.entries()) {
        if (formatDate(authoredAt) >= formatDate(committedAt)) break
        landedAt[i] = Math.min(landedAt[i], Math.max(previous, authoredAt))
        previous = landedAt[i]
    }

    return new Map(mainline.map((commit, i) => [formatDate(landedAt[i]), commit.oid]))
}
