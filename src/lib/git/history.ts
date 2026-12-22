import git, { type FsClient, type ReadCommitResult } from 'isomorphic-git'

/** A single commit with its metadata */
interface CommitEntry {
    hash: string
    author: string // "Name <email>" (mailmap-normalized)
    message: string
    timestamp: number // unix seconds, for ordering within a day
    parentOids: string[] // OIDs of parent commits (from commit.commit.parent)
}

/** All commits of one UTC author date. Every list is oldest-first, see `sortOldestFirst`. */
export interface DailyCommit {
    date: string // YYYY-MM-DD
    hash: string // OID of the latest commit that day
    messages: string[]
    authors: string[] // Deduplicated "Name <email>" strings for this day
    commits: CommitEntry[] // ALL commits this day
}

// --- Compact OID dedup set ---

/** Hex char code → nibble value lookup table */
const hexCharToNibble = new Uint8Array(128)
for (let i = 0; i < 10; i++) hexCharToNibble[0x30 + i] = i // '0'-'9'
for (let i = 0; i < 6; i++) {
    hexCharToNibble[0x41 + i] = 10 + i // 'A'-'F'
    hexCharToNibble[0x61 + i] = 10 + i // 'a'-'f'
}

const nextPowerOf2 = (n: number): number => {
    if (n <= 1) return 1
    n--
    n |= n >>> 1
    n |= n >>> 2
    n |= n >>> 4
    n |= n >>> 8
    n |= n >>> 16
    return n + 1
}

/**
 * Memory-efficient OID dedup set using binary SHA-1 values in a flat buffer.
 * ~4x smaller than Set<string> for 40-char hex OIDs (~36 MB vs ~144 MB for 1.2M entries).
 * Uses open addressing with linear probing; power-of-2 capacity for bitmask modulo.
 */
export class CompactOidSet {
    private static readonly SLOT_SIZE = 21 // 1 byte occupied flag + 20 bytes OID
    private data: Uint8Array
    private capacity: number
    private count = 0
    /** Reusable buffer for hex→binary conversion (safe: JS is single-threaded) */
    private readonly temp = new Uint8Array(20)

    constructor(initialCapacity = 4096) {
        this.capacity = nextPowerOf2(initialCapacity)
        this.data = new Uint8Array(this.capacity * CompactOidSet.SLOT_SIZE)
    }

    has(oidHex: string): boolean {
        this.hexToTemp(oidHex)
        return this.probe(this.temp, 0) >= 0
    }

    /** Returns true if the OID was newly added, false if already present. */
    add(oidHex: string): boolean {
        if (this.count >= this.capacity * 0.7) this.grow()
        this.hexToTemp(oidHex)
        return this.insert(this.temp, 0)
    }

    get size(): number {
        return this.count
    }

    private hexToTemp(hex: string): void {
        for (let i = 0; i < 20; i++) {
            this.temp[i] = (hexCharToNibble[hex.charCodeAt(i * 2)] << 4) | hexCharToNibble[hex.charCodeAt(i * 2 + 1)]
        }
    }

    /** Hash: first 4 bytes of the OID as uint32 (SHA-1 output is well-distributed) */
    private hash(bytes: Uint8Array, offset: number): number {
        return ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0
    }

    /** Returns slot index if found, -1 if not */
    private probe(bytes: Uint8Array, offset: number): number {
        const S = CompactOidSet.SLOT_SIZE
        const mask = this.capacity - 1
        let idx = this.hash(bytes, offset) & mask
        while (true) {
            const pos = idx * S
            if (this.data[pos] === 0) return -1
            if (this.match(pos + 1, bytes, offset)) return idx
            idx = (idx + 1) & mask
        }
    }

    private insert(bytes: Uint8Array, offset: number): boolean {
        const S = CompactOidSet.SLOT_SIZE
        const mask = this.capacity - 1
        let idx = this.hash(bytes, offset) & mask
        while (true) {
            const pos = idx * S
            if (this.data[pos] === 0) {
                this.data[pos] = 1
                this.data.set(bytes.subarray(offset, offset + 20), pos + 1)
                this.count++
                return true
            }
            if (this.match(pos + 1, bytes, offset)) return false
            idx = (idx + 1) & mask
        }
    }

    private match(dataOffset: number, bytes: Uint8Array, bytesOffset: number): boolean {
        for (let i = 0; i < 20; i++) {
            if (this.data[dataOffset + i] !== bytes[bytesOffset + i]) return false
        }
        return true
    }

    private grow(): void {
        const oldData = this.data
        const oldCapacity = this.capacity
        const S = CompactOidSet.SLOT_SIZE
        this.capacity = oldCapacity * 2
        this.data = new Uint8Array(this.capacity * S)
        this.count = 0
        for (let i = 0; i < oldCapacity; i++) {
            const pos = i * S
            if (oldData[pos] === 1) {
                this.insert(oldData, pos + 1)
            }
        }
    }
}

const defaultBatchSize = 5000

/** Let queued tasks run. Reads served from memory only queue microtasks, which would hold back a cancel message. */
const yieldToEventLoop = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

/**
 * Visit every commit reachable from `ref` exactly once, in no meaningful order. Returns the set of visited OIDs.
 *
 * Reads one commit at a time and keeps only OIDs for the open frontier, so peak memory stays bounded on large repos.
 * Every `batchSize` commits, it reports progress, yields to the event loop, and checks for cancellation.
 */
const walkHistory = async (options: {
    fs: FsClient
    dir: string
    ref: string
    gitCache?: object
    signal?: AbortSignal
    batchSize?: number
    onBatch?: (processedCommits: number) => void
    visit: (commit: ReadCommitResult) => void
}): Promise<CompactOidSet> => {
    const { fs, dir, ref, gitCache, signal, batchSize = defaultBatchSize, onBatch, visit } = options
    if (signal?.aborted) throw new Error('Cancelled')

    const headOid = await git.resolveRef({ fs, dir, ref })
    // OIDs are marked as seen when queued, so each one enters the frontier once
    const seenOids = new CompactOidSet()
    seenOids.add(headOid)
    const frontier = [headOid]
    let visitedCount = 0

    for (let oid = frontier.pop(); oid !== undefined; oid = frontier.pop()) {
        const commit = await git.readCommit({ fs, dir, oid, cache: gitCache })
        visit(commit)
        visitedCount++
        for (const parentOid of commit.commit.parent) {
            if (seenOids.add(parentOid)) frontier.push(parentOid)
        }

        if (visitedCount % batchSize === 0) {
            onBatch?.(visitedCount)
            await yieldToEventLoop()
            if (signal?.aborted) throw new Error('Cancelled')
        }
    }

    if (visitedCount % batchSize !== 0) onBatch?.(visitedCount)
    return seenOids
}

/** Collect the OIDs of every commit reachable from `ref` (including `ref` itself). */
export const collectAncestorOids = (options: {
    fs: FsClient
    dir: string
    ref: string
    gitCache?: object
    signal?: AbortSignal
    batchSize?: number
}): Promise<CompactOidSet> => walkHistory({ ...options, visit: () => {} })

/** Order commits that share a timestamp: parents before children, and by OID where ancestry doesn't decide. */
const orderByAncestry = (commits: CommitEntry[]): CommitEntry[] => {
    const byOid = [...commits].sort((a, b) => (a.hash < b.hash ? -1 : 1))
    const pending = new Map(byOid.map((commit) => [commit.hash, commit]))
    const ordered: CommitEntry[] = []
    for (const start of byOid) {
        if (!pending.has(start.hash)) continue
        // Explicit stack: an imported repo can have thousands of commits in one second
        const stack = [start]
        while (stack.length > 0) {
            const commit = stack[stack.length - 1]
            const parentOid = commit.parentOids.find((oid) => pending.has(oid))
            const parent = parentOid === undefined ? undefined : pending.get(parentOid)
            if (parent) {
                stack.push(parent)
            } else {
                stack.pop()
                pending.delete(commit.hash)
                ordered.push(commit)
            }
        }
    }
    return ordered
}

/**
 * Sort oldest first. The order depends only on the commits themselves, never on the walk, so a day looks the same
 * from every head that contains it. Roll-on relies on that to keep cached days.
 */
const sortOldestFirst = (commits: CommitEntry[]): CommitEntry[] => {
    const byTime = [...commits].sort((a, b) => a.timestamp - b.timestamp)
    const sorted: CommitEntry[] = []
    let start = 0
    for (let end = 1; end <= byTime.length; end++) {
        if (end < byTime.length && byTime[end].timestamp === byTime[start].timestamp) continue
        for (const commit of orderByAncestry(byTime.slice(start, end))) sorted.push(commit)
        start = end
    }
    return sorted
}

/** Get every commit reachable from `ref`, grouped by UTC author date, in chronological order (oldest first). */
export const getCommitsByDate = async (options: {
    fs: FsClient
    dir: string
    ref: string
    gitCache?: object
    signal?: AbortSignal
    batchSize?: number
    onProgress?: (processedCommits: number) => void
    normalizeAuthor?: (name: string, email: string) => string
}): Promise<DailyCommit[]> => {
    const { onProgress, normalizeAuthor = (name: string, email: string) => `${name} <${email}>`, ...walk } = options
    const dateToCommitsMap = new Map<string, CommitEntry[]>()

    await walkHistory({
        ...walk,
        onBatch: onProgress,
        visit: ({ oid, commit }) => {
            const { name, email, timestamp } = commit.author
            const entry: CommitEntry = {
                hash: oid,
                author: normalizeAuthor(name, email),
                message: commit.message.trim(),
                timestamp,
                parentOids: commit.parent,
            }
            const date = formatDate(timestamp)
            const sameDay = dateToCommitsMap.get(date)
            if (sameDay) sameDay.push(entry)
            else dateToCommitsMap.set(date, [entry])
        },
    })

    return [...dateToCommitsMap]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([date, unsorted]) => {
            const commits = sortOldestFirst(unsorted)
            return {
                date,
                hash: commits[commits.length - 1].hash,
                messages: commits.map((commit) => commit.message),
                authors: [...new Set(commits.map((commit) => commit.author))],
                commits,
            }
        })
}

/** Format a unix timestamp (seconds) to YYYY-MM-DD */
const formatDate = (timestamp: number): string => {
    const d = new Date(timestamp * 1000)
    const year = d.getUTCFullYear()
    const month = String(d.getUTCMonth() + 1).padStart(2, '0')
    const day = String(d.getUTCDate()).padStart(2, '0')
    return `${year}-${month}-${day}`
}

/**
 * Generate all consecutive dates between start and end (inclusive).
 * Ported from Go reference implementation.
 */
export const generateConsecutiveDates = (startDate: string, endDate: string): string[] => {
    const start = new Date(startDate + 'T00:00:00Z')
    const end = new Date(endDate + 'T00:00:00Z')
    const dates: string[] = []

    const current = new Date(start)
    while (current <= end) {
        const year = current.getUTCFullYear()
        const month = String(current.getUTCMonth() + 1).padStart(2, '0')
        const day = String(current.getUTCDate()).padStart(2, '0')
        dates.push(`${year}-${month}-${day}`)
        current.setUTCDate(current.getUTCDate() + 1)
    }

    return dates
}

/**
 * Fill date gaps in daily commits.
 * For dates between commits that have no data, returns undefined
 * (the caller carries forward the previous day's stats).
 */
export const fillDateGaps = (dailyCommits: DailyCommit[]): Array<{ date: string; commit: DailyCommit | undefined }> => {
    if (dailyCommits.length === 0) return []

    const firstDate = dailyCommits[0].date
    const lastDate = dailyCommits[dailyCommits.length - 1].date
    const allDates = generateConsecutiveDates(firstDate, lastDate)

    const commitMap = new Map(dailyCommits.map((c) => [c.date, c]))

    return allDates.map((date) => ({
        date,
        commit: commitMap.get(date),
    }))
}
