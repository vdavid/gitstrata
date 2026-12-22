import git, { type FsClient } from 'isomorphic-git'
import type { LanguageDefinition } from '../types'
import type { LanguageCount, TreeSize } from '../types'
import {
    defaultTestDirPatterns,
    detectLanguage,
    detectLanguageByPath,
    getExtension,
    getLanguages,
    isCppSourceExtension,
    isHeaderPath,
    isInTestDir,
    isTestFile,
    resolveHeaderLanguage,
    toUnrecognizedKey,
    unrecognizedLanguageId,
} from '../languages'

/**
 * Map with LRU eviction — entries beyond maxSize are evicted oldest-first.
 * Extends Map so callers that expect a Map work transparently.
 * Note: stored values must not be `undefined` (used as a miss sentinel in `get`).
 */
export class LruMap<K, V> extends Map<K, V> {
    private readonly maxSize: number

    constructor(maxSize: number) {
        super()
        this.maxSize = maxSize
    }

    override get(key: K): V | undefined {
        const val = super.get(key)
        if (val !== undefined) {
            // Move to end (most recently used)
            super.delete(key)
            super.set(key, val)
        }
        return val
    }

    override set(key: K, value: V): this {
        if (super.has(key)) {
            super.delete(key)
        } else if (this.size >= this.maxSize) {
            const oldest = this.keys().next().value
            if (oldest !== undefined) super.delete(oldest)
        }
        super.set(key, value)
        return this
    }
}

const createLimiter = (limit: number) => {
    const queue: (() => void)[] = []
    let active = 0

    return <T>(fn: () => Promise<T>): Promise<T> => {
        return new Promise<T>((resolve, reject) => {
            const run = () => {
                active++
                fn()
                    .then(resolve, reject)
                    .finally(() => {
                        active--
                        const next = queue.shift()
                        if (next) next()
                    })
            }
            if (active < limit) run()
            else queue.push(run)
        })
    }
}

/** Skip patterns for filenames/extensions that should not be counted (ported from Go) */
const skipPatterns: readonly string[] = [
    // Lock/generated files
    'pnpm-lock.yaml',
    'package-lock.json',
    '*.lock',
    '*.lockfile',
    '.terraform.lock.hcl',
    'go.sum',
    'packages.lock.json',
    'npm-shrinkwrap.json',
    'Package.resolved',
    // Autotools boilerplate, copied verbatim into repos
    'config.guess',
    'config.sub',
    'install-sh',
    'ltmain.sh',
    // Minified output
    '*.min.js',
    '*.min.css',
    '*.min.mjs',
    // Source maps
    '*.js.map',
    '*.css.map',
    '*.mjs.map',
    // Protobuf codegen
    '*.pb.go',
    '*.pb.cc',
    '*.pb.h',
    '*.pb.swift',
    '*_pb2.py',
    '*_pb2_grpc.py',
    // .NET codegen
    '*.Designer.cs',
    '*.g.cs',
    '*.g.i.cs',
    // Dart codegen
    '*.g.dart',
    '*.freezed.dart',
    // Binary extensions
    '*.png',
    '*.jpg',
    '*.jpeg',
    '*.gif',
    '*.bmp',
    '*.ico',
    '*.icns',
    '*.woff',
    '*.woff2',
    '*.ttf',
    '*.eot',
    '*.otf',
    '*.lottie',
    '*.zip',
    '*.tar',
    '*.gz',
    '*.bz2',
    '*.xz',
    '*.7z',
    '*.rar',
    '*.pdf',
    '*.exe',
    '*.dll',
    '*.so',
    '*.dylib',
    '*.wasm',
    '*.mp3',
    '*.mp4',
    '*.wav',
    '*.ogg',
    '*.webm',
    '*.webp',
    '*.svg',
    '*.avif',
    // Images stored as text
    '*.eps',
    '*.xpm',
    '*.xbm',
]

/** Vendored/generated directories to skip entirely during tree walks. */
const skipDirs = new Set(['vendor', 'node_modules', 'Pods', 'bower_components', '__pycache__'])

export const shouldSkipDir = (dirName: string): boolean => skipDirs.has(dirName)

export const shouldSkip = (filename: string): boolean => {
    const base = filename.split('/').pop() ?? filename
    for (const pattern of skipPatterns) {
        if (pattern.startsWith('*')) {
            if (base.endsWith(pattern.slice(1))) return true
        } else {
            if (base === pattern) return true
        }
    }
    return false
}

const isBinary = (content: Uint8Array): boolean => {
    const limit = Math.min(content.length, 8000)
    for (let i = 0; i < limit; i++) {
        if (content[i] === 0) return true
    }
    return false
}

/** Count newline bytes (0x0A) directly from raw bytes — encoding-independent. */
const countLinesFromBytes = (bytes: Uint8Array): number => {
    if (bytes.length === 0) return 0
    let lines = 0
    for (let i = 0; i < bytes.length; i++) {
        if (bytes[i] === 0x0a) lines++
    }
    if (bytes[bytes.length - 1] !== 0x0a) lines++
    return lines
}

export const countLines = (content: string): number => {
    if (content.length === 0) return 0
    let lines = 0
    for (let i = 0; i < content.length; i++) {
        if (content[i] === '\n') lines++
    }
    // Add one if content doesn't end with newline
    if (content[content.length - 1] !== '\n') lines++
    return lines
}

const getBasename = (path: string): string => {
    return path.split('/').pop() ?? path
}

interface BlobCacheEntry {
    lines: number
    testLines: number
    languageId: string | undefined
}

export interface FileState {
    oid: string
    languageId: string | undefined
    lines: number
    testLines: number
}

/**
 * The tree-wide facts that classification depends on, kept in step with `fileStateMap`.
 * `cppSourceCount` counts `.cpp`/`.cc`/`.cxx` paths in the current tree and decides whether `.h` is C or C++.
 */
export interface TreeLanguageState {
    cppSourceCount: number
}

const isCppSourcePath = (path: string): boolean => isCppSourceExtension(getExtension(path))

/**
 * Keyed by the language its path implies too: the same `.h` blob is C in one tree and C++ in another. What the content
 * adds (`detectLanguage`) depends on the blob alone, so the key covers it.
 */
const makeBlobCacheKey = (oid: string, filePath: string, languageId: string | undefined): string => {
    return `${oid}\0${filePath}\0${languageId ?? ''}`
}

interface FileEntry {
    path: string
    oid: string
}

interface TreeEntry {
    path: string // filename (NOT full path)
    oid: string
    type: string // 'blob' | 'tree' | 'commit'
}

const symlinkMode = '120000'

const readTreeCached = async (
    fs: FsClient,
    dir: string,
    treeOid: string,
    treeCache: Map<string, TreeEntry[]>,
    gitCache?: object,
): Promise<TreeEntry[]> => {
    const cached = treeCache.get(treeOid)
    if (cached) return cached
    const result = await git.readTree({ fs, dir, oid: treeOid, cache: gitCache })
    // A symlink's blob holds the target path, not lines of code
    const entries = result.tree
        .filter((e) => e.mode !== symlinkMode)
        .map((e) => ({ path: e.path, oid: e.oid, type: e.type }))
    treeCache.set(treeOid, entries)
    return entries
}

const listFilesAtCommitCached = async (options: {
    fs: FsClient
    dir: string
    commitOid: string
    treeCache: Map<string, TreeEntry[]>
    gitCache?: object
}): Promise<FileEntry[]> => {
    const { fs, dir, commitOid, treeCache, gitCache } = options
    const commit = await git.readCommit({ fs, dir, oid: commitOid, cache: gitCache })
    const rootTreeOid = commit.commit.tree

    const files: FileEntry[] = []

    const walkTree = async (treeOid: string, basePath: string) => {
        const entries = await readTreeCached(fs, dir, treeOid, treeCache, gitCache)
        for (const entry of entries) {
            const fullPath = basePath ? `${basePath}/${entry.path}` : entry.path
            if (entry.type === 'blob') {
                files.push({ path: fullPath, oid: entry.oid })
            } else if (entry.type === 'tree') {
                if (!shouldSkipDir(entry.path)) {
                    await walkTree(entry.oid, fullPath)
                }
            }
        }
    }

    await walkTree(rootTreeOid, '')
    return files
}

interface CountOptions {
    fs: FsClient
    dir: string
    commitOid: string
    /** Blob result cache (shared across days for dedup) */
    blobCache: Map<string, BlobCacheEntry>
    /** Raw blob content cache by OID (shared across days) */
    contentCache: Map<string, string>
    signal?: AbortSignal
    /** If provided, populated with per-file state for incremental diffing */
    fileStateMap?: Map<string, FileState>
    /** If provided, set to the counted tree's language facts for incremental diffing */
    treeLanguage?: TreeLanguageState
    /** Tree object cache: treeOid -> entries (shared across commits for massive speedup) */
    treeCache?: Map<string, TreeEntry[]>
    /** isomorphic-git object cache — pass the same object to all git calls for in-memory caching */
    gitCache?: object
}

const buildLangsWithTestHeuristics = (): Set<string> => {
    const noSplitIds = new Set(
        getLanguages()
            .filter((l) => l.noTestSplit)
            .map((l) => l.id),
    )
    const result = new Set<string>()
    result.add(unrecognizedLanguageId)
    for (const lang of getLanguages()) {
        if (!noSplitIds.has(lang.id)) {
            result.add(lang.id)
        }
    }
    return result
}

const langsWithTestHeuristics = buildLangsWithTestHeuristics()

/** Stored on every day of every cached result, so keep it small. */
const maxUnrecognizedKinds = 5

/** The biggest kinds of unrecognized files. Ties sort by name, so the result doesn't depend on file order. */
const pickTopUnrecognized = (keyToLinesMap: Map<string, number>): Record<string, number> =>
    Object.fromEntries(
        [...keyToLinesMap]
            .sort(([keyA, a], [keyB, b]) => b - a || (keyA < keyB ? -1 : 1))
            .slice(0, maxUnrecognizedKinds),
    )

const computeTreeSize = (fileStateMap: ReadonlyMap<string, FileState>): TreeSize => {
    const languages: Record<string, LanguageCount> = {}
    const unrecognized = new Map<string, number>()
    let total = 0

    for (const [path, state] of fileStateMap) {
        if (!state.languageId) continue
        if (state.lines === 0) continue

        const langId = state.languageId
        if (langId === unrecognizedLanguageId) {
            const key = toUnrecognizedKey(path)
            unrecognized.set(key, (unrecognized.get(key) ?? 0) + state.lines)
        }
        const hasSplit = langsWithTestHeuristics.has(langId)
        const existing = languages[langId]

        if (hasSplit) {
            const prod = state.lines - state.testLines
            const test = state.testLines
            const lineTotal = prod + test
            if (existing) {
                existing.total += lineTotal
                if (existing.prod !== undefined) existing.prod += prod
                if (existing.test !== undefined) existing.test += test
            } else {
                languages[langId] = { total: lineTotal, prod, test }
            }
            total += lineTotal
        } else {
            if (existing) {
                existing.total += state.lines
            } else {
                languages[langId] = { total: state.lines }
            }
            total += state.lines
        }
    }

    return {
        total,
        languages,
        ...(unrecognized.size > 0 ? { unrecognized: pickTopUnrecognized(unrecognized) } : {}),
    }
}

/** Full tree walk; uses blob dedup caches to avoid redundant reads. */
export const countLinesForCommit = async (options: CountOptions): Promise<TreeSize> => {
    const { fs, dir, commitOid, blobCache, contentCache, signal, fileStateMap, treeLanguage, treeCache, gitCache } =
        options

    const effectiveTreeCache = treeCache ?? new Map<string, TreeEntry[]>()
    const files = await listFilesAtCommitCached({
        fs,
        dir,
        commitOid,
        treeCache: effectiveTreeCache,
        gitCache,
    })

    if (signal?.aborted) {
        throw new Error('Cancelled')
    }

    // `.h` is C or C++ depending on this tree alone
    const cppSourceCount = files.filter((file) => isCppSourcePath(file.path)).length
    if (treeLanguage) treeLanguage.cppSourceCount = cppSourceCount
    const extensionMap = resolveHeaderLanguage(cppSourceCount > 0)

    // Process all files in parallel with concurrency limit
    const limit = createLimiter(8)
    const fileResults = await Promise.all(
        files.map((file) => {
            if (signal?.aborted) throw new Error('Cancelled')
            return limit(() =>
                processFile(file.path, file.oid, fs, dir, blobCache, contentCache, extensionMap, gitCache),
            )
        }),
    )

    const states = fileStateMap ?? new Map<string, FileState>()
    files.forEach((file, i) => states.set(file.path, fileResults[i]))
    return computeTreeSize(states)
}

const processFile = async (
    filePath: string,
    oid: string,
    fs: FsClient,
    dir: string,
    blobCache: Map<string, BlobCacheEntry>,
    contentCache: Map<string, string>,
    extensionMap: ReadonlyMap<string, LanguageDefinition>,
    gitCache?: object,
): Promise<FileState> => {
    if (shouldSkip(filePath)) {
        return { oid, languageId: undefined, lines: 0, testLines: 0 }
    }

    const langByPath = detectLanguageByPath(filePath, extensionMap)

    const cacheKey = makeBlobCacheKey(oid, filePath, langByPath?.id)
    const cached = blobCache.get(cacheKey)
    if (cached) {
        return { oid, languageId: cached.languageId, lines: cached.lines, testLines: cached.testLines }
    }

    let content: string | undefined = contentCache.get(oid)
    let undecodedText = ''
    let lines: number

    if (content !== undefined) {
        lines = countLines(content)
    } else {
        let blob: Uint8Array
        try {
            const result = await git.readBlob({ fs, dir, oid, cache: gitCache })
            blob = result.blob
        } catch {
            return { oid, languageId: undefined, lines: 0, testLines: 0 }
        }

        if (isBinary(blob)) {
            blobCache.set(cacheKey, { lines: 0, testLines: 0, languageId: undefined })
            return { oid, languageId: undefined, lines: 0, testLines: 0 }
        }

        try {
            content = new TextDecoder('utf-8', { fatal: true }).decode(blob)
            contentCache.set(oid, content)
            lines = countLines(content)
        } catch {
            // Non-UTF-8: count newline bytes directly, skip inline test detection
            lines = countLinesFromBytes(blob)
            content = undefined
            // Good enough to detect the language: markup and keywords are ASCII
            undecodedText = new TextDecoder('latin1').decode(blob)
        }
    }

    const basename = getBasename(filePath)

    const lang = detectLanguage(filePath, langByPath, content ?? undecodedText)

    if (!lang) {
        const testLines = isInTestDir(filePath) ? lines : 0
        blobCache.set(cacheKey, { lines, testLines, languageId: unrecognizedLanguageId })
        return { oid, languageId: unrecognizedLanguageId, lines, testLines }
    }

    const langId = lang.id
    const classification = classifyFile(filePath, basename, content, lines, lang)

    blobCache.set(cacheKey, {
        lines: classification.lines,
        testLines: classification.testLines,
        languageId: langId,
    })

    return {
        oid,
        languageId: langId,
        lines: classification.lines,
        testLines: classification.testLines,
    }
}

type DiffEntry =
    | { type: 'added'; path: string; newOid: string }
    | { type: 'modified'; path: string; oldOid: string; newOid: string }
    | { type: 'deleted'; path: string; oldOid: string }

export const diffTreesDetailed = async (options: {
    fs: FsClient
    dir: string
    prevTreeOid: string | undefined
    currTreeOid: string | undefined
    treeCache: Map<string, TreeEntry[]>
    gitCache?: object
}): Promise<DiffEntry[]> => {
    const { fs, dir, prevTreeOid, currTreeOid, treeCache, gitCache } = options
    const results: DiffEntry[] = []

    const collectDeletedBlobs = async (treeOid: string, basePath: string) => {
        const entries = await readTreeCached(fs, dir, treeOid, treeCache, gitCache)
        for (const entry of entries) {
            const fullPath = basePath ? `${basePath}/${entry.path}` : entry.path
            if (entry.type === 'blob') {
                results.push({ type: 'deleted', path: fullPath, oldOid: entry.oid })
            } else if (entry.type === 'tree') {
                if (!shouldSkipDir(entry.path)) {
                    await collectDeletedBlobs(entry.oid, fullPath)
                }
            }
        }
    }

    const walkDiff = async (prevOid: string | undefined, currOid: string | undefined, basePath: string) => {
        if (prevOid === currOid) return

        const prevEntries = prevOid ? await readTreeCached(fs, dir, prevOid, treeCache, gitCache) : []
        const currEntries = currOid ? await readTreeCached(fs, dir, currOid, treeCache, gitCache) : []

        const prevMap = new Map(prevEntries.map((e) => [e.path, e]))
        const currMap = new Map(currEntries.map((e) => [e.path, e]))

        // Process current entries (additions and modifications)
        for (const entry of currEntries) {
            const fullPath = basePath ? `${basePath}/${entry.path}` : entry.path
            const prev = prevMap.get(entry.path)

            if (entry.type === 'blob') {
                if (!prev || prev.type !== 'blob') {
                    results.push({ type: 'added', path: fullPath, newOid: entry.oid })
                } else if (prev.oid !== entry.oid) {
                    results.push({ type: 'modified', path: fullPath, oldOid: prev.oid, newOid: entry.oid })
                }
            } else if (entry.type === 'tree') {
                if (!shouldSkipDir(entry.path)) {
                    const prevSubOid = prev && prev.type === 'tree' ? prev.oid : undefined
                    await walkDiff(prevSubOid, entry.oid, fullPath)
                }
            }
        }

        // Process deletions (in prev but not in curr, or switched between file and folder)
        for (const entry of prevEntries) {
            if (currMap.get(entry.path)?.type === entry.type) continue
            const fullPath = basePath ? `${basePath}/${entry.path}` : entry.path
            if (entry.type === 'blob') {
                results.push({ type: 'deleted', path: fullPath, oldOid: entry.oid })
            } else if (entry.type === 'tree') {
                if (!shouldSkipDir(entry.path)) {
                    await collectDeletedBlobs(entry.oid, fullPath)
                }
            }
        }
    }

    await walkDiff(prevTreeOid, currTreeOid, '')
    return results
}

/** Diff-based: only processes files changed between prevCommitOid and commitOid. */
export const countLinesForCommitIncremental = async (
    options: CountOptions & { prevCommitOid: string },
    fileStateMap: Map<string, FileState>,
    treeLanguage: TreeLanguageState,
): Promise<TreeSize> => {
    const { fs, dir, commitOid, prevCommitOid, blobCache, contentCache, signal, gitCache } = options
    const treeCache = options.treeCache ?? new Map<string, TreeEntry[]>()

    // Read commit objects to get root tree OIDs
    const prevCommit = await git.readCommit({ fs, dir, oid: prevCommitOid, cache: gitCache })
    const currCommit = await git.readCommit({ fs, dir, oid: commitOid, cache: gitCache })
    const prevRootTree = prevCommit.commit.tree
    const currRootTree = currCommit.commit.tree

    // Diff trees recursively using cached tree reads
    const diffEntries = await diffTreesDetailed({
        fs,
        dir,
        prevTreeOid: prevRootTree,
        currTreeOid: currRootTree,
        treeCache,
        gitCache,
    })

    // Map DiffEntry results back into the existing added/modified/deleted arrays
    const added: FileEntry[] = []
    const modified: FileEntry[] = []
    const deleted: string[] = []

    for (const entry of diffEntries) {
        switch (entry.type) {
            case 'added':
                added.push({ path: entry.path, oid: entry.newOid })
                break
            case 'modified':
                modified.push({ path: entry.path, oid: entry.newOid })
                break
            case 'deleted':
                deleted.push(entry.path)
                break
        }
    }

    if (signal?.aborted) throw new Error('Cancelled')

    // Apply the diff to the C++-source counter (a modified file keeps its path, so it can't change the count)
    const hadCppSources = treeLanguage.cppSourceCount > 0
    for (const filepath of deleted) {
        fileStateMap.delete(filepath)
        if (isCppSourcePath(filepath)) treeLanguage.cppSourceCount--
    }
    for (const file of added) {
        if (isCppSourcePath(file.path)) treeLanguage.cppSourceCount++
    }
    const hasCppSourcesNow = treeLanguage.cppSourceCount > 0
    const extensionMap = resolveHeaderLanguage(hasCppSourcesNow)

    // When `.h` flips between C and C++, unchanged headers need reclassifying too. Flips are rare.
    const changedPaths = new Set([...added, ...modified].map((file) => file.path))
    const reclassifiedHeaders: FileEntry[] =
        hasCppSourcesNow === hadCppSources
            ? []
            : [...fileStateMap]
                  .filter(([path]) => isHeaderPath(path) && !changedPaths.has(path))
                  .map(([path, state]) => ({ path, oid: state.oid }))

    // Process added, modified, and reclassified files in parallel with concurrency limit
    const changedFiles = [...added, ...modified, ...reclassifiedHeaders]
    const limit = createLimiter(8)
    const fileResults = await Promise.all(
        changedFiles.map((file) => {
            if (signal?.aborted) throw new Error('Cancelled')
            return limit(() =>
                processFile(file.path, file.oid, fs, dir, blobCache, contentCache, extensionMap, gitCache),
            )
        }),
    )

    for (let i = 0; i < changedFiles.length; i++) {
        fileStateMap.set(changedFiles[i].path, fileResults[i])
    }

    return computeTreeSize(fileStateMap)
}

/** Whether a tree holds C++ sources, which decides if its `.h` files are C or C++. Remembers the answer per subtree. */
const hasCppSources = async (options: {
    fs: FsClient
    dir: string
    treeOid: string
    treeCache: Map<string, TreeEntry[]>
    cppTreeCache: Map<string, boolean>
    gitCache?: object
}): Promise<boolean> => {
    const { fs, dir, treeOid, treeCache, cppTreeCache, gitCache } = options
    const known = cppTreeCache.get(treeOid)
    if (known !== undefined) return known

    const entries = await readTreeCached(fs, dir, treeOid, treeCache, gitCache)
    let found = entries.some((entry) => entry.type === 'blob' && isCppSourcePath(entry.path))
    for (const entry of entries) {
        if (found) break
        if (entry.type === 'tree' && !shouldSkipDir(entry.path)) {
            found = await hasCppSources({ ...options, treeOid: entry.oid })
        }
    }
    cppTreeCache.set(treeOid, found)
    return found
}

interface CommitContribution {
    languageAdded: Record<string, number>
    languageRemoved: Record<string, number>
    totalAdded: number
    totalRemoved: number
}

/**
 * Lines a commit added and removed, compared with its parent. Both sides of the diff use the commit's own `.h` mapping,
 * so a header edit lands on one language and a C/C++ flip alone (no lines written) isn't counted as activity.
 */
export const computeCommitContribution = async (options: {
    fs: FsClient
    dir: string
    commitOid: string
    parentOid: string | undefined
    blobCache: Map<string, BlobCacheEntry>
    contentCache: Map<string, string>
    treeCache: Map<string, TreeEntry[]>
    /** Tree OID -> whether it holds C++ sources (shared across commits) */
    cppTreeCache: Map<string, boolean>
    gitCache?: object
}): Promise<CommitContribution> => {
    const { fs, dir, commitOid, parentOid, blobCache, contentCache, treeCache, cppTreeCache, gitCache } = options

    // Read commit tree OIDs
    const currCommit = await git.readCommit({ fs, dir, oid: commitOid, cache: gitCache })
    const currTreeOid = currCommit.commit.tree

    let prevTreeOid: string | undefined
    if (parentOid !== undefined) {
        const parentCommit = await git.readCommit({ fs, dir, oid: parentOid, cache: gitCache })
        prevTreeOid = parentCommit.commit.tree
    }

    // Diff the trees
    const diffEntries = await diffTreesDetailed({
        fs,
        dir,
        prevTreeOid,
        currTreeOid,
        treeCache,
        gitCache,
    })

    // Only headers depend on the rest of the tree, so most commits skip looking
    const extensionMap = resolveHeaderLanguage(
        diffEntries.some((entry) => isHeaderPath(entry.path)) &&
            (await hasCppSources({ fs, dir, treeOid: currTreeOid, treeCache, cppTreeCache, gitCache })),
    )
    const limit = createLimiter(8)

    const languageAdded: Record<string, number> = {}
    const languageRemoved: Record<string, number> = {}

    // Process all diff entries in parallel
    const entryResults = await Promise.all(
        diffEntries.map((entry) =>
            limit(async () => {
                switch (entry.type) {
                    case 'added': {
                        const state = await processFile(
                            entry.path,
                            entry.newOid,
                            fs,
                            dir,
                            blobCache,
                            contentCache,
                            extensionMap,
                            gitCache,
                        )
                        return { type: 'added' as const, langId: state.languageId, lines: state.lines }
                    }
                    case 'deleted': {
                        const state = await processFile(
                            entry.path,
                            entry.oldOid,
                            fs,
                            dir,
                            blobCache,
                            contentCache,
                            extensionMap,
                            gitCache,
                        )
                        return { type: 'deleted' as const, langId: state.languageId, lines: state.lines }
                    }
                    case 'modified': {
                        const [oldState, newState] = await Promise.all([
                            processFile(
                                entry.path,
                                entry.oldOid,
                                fs,
                                dir,
                                blobCache,
                                contentCache,
                                extensionMap,
                                gitCache,
                            ),
                            processFile(
                                entry.path,
                                entry.newOid,
                                fs,
                                dir,
                                blobCache,
                                contentCache,
                                extensionMap,
                                gitCache,
                            ),
                        ])
                        return {
                            type: 'modified' as const,
                            langId: newState.languageId,
                            oldLines: oldState.lines,
                            newLines: newState.lines,
                        }
                    }
                }
            }),
        ),
    )

    // Aggregate results
    for (const result of entryResults) {
        const langId = result.langId
        if (!langId) continue

        switch (result.type) {
            case 'added': {
                languageAdded[langId] = (languageAdded[langId] ?? 0) + result.lines
                break
            }
            case 'deleted': {
                languageRemoved[langId] = (languageRemoved[langId] ?? 0) + result.lines
                break
            }
            case 'modified': {
                const delta = result.newLines - result.oldLines
                if (delta > 0) {
                    languageAdded[langId] = (languageAdded[langId] ?? 0) + delta
                } else if (delta < 0) {
                    languageRemoved[langId] = (languageRemoved[langId] ?? 0) + -delta
                }
                break
            }
        }
    }

    let totalAdded = 0
    let totalRemoved = 0
    for (const count of Object.values(languageAdded)) {
        totalAdded += count
    }
    for (const count of Object.values(languageRemoved)) {
        totalRemoved += count
    }

    return {
        languageAdded,
        languageRemoved,
        totalAdded,
        totalRemoved,
    }
}

interface Classification {
    lines: number
    testLines: number
    hasSplit: boolean
}

const classifyFile = (
    filePath: string,
    basename: string,
    content: string | undefined,
    lines: number,
    lang: LanguageDefinition,
): Classification => {
    // 0. No prod/test split for this language
    if (lang.noTestSplit) {
        return { lines, testLines: 0, hasSplit: false }
    }

    // 1. Test directory matching (checked first so test-dir files aren't misclassified by inline detection)
    const dirPatterns = lang.testDirPatterns ?? defaultTestDirPatterns
    if (isInTestDir(filePath, dirPatterns)) {
        return { lines, testLines: lines, hasSplit: true }
    }

    // 2. Test file pattern matching
    if (lang.testFilePatterns && isTestFile(basename, lang.testFilePatterns)) {
        return { lines, testLines: lines, hasSplit: true }
    }

    // 3. Inline test detection (e.g., Rust #[cfg(test)], Zig test blocks)
    // Skipped when content is unavailable (non-UTF-8 files)
    if (content && lang.countInlineTestLines) {
        const testLines = lang.countInlineTestLines(content)
        return { lines, testLines, hasSplit: true }
    }

    // 4. Default: all prod
    return { lines, testLines: 0, hasSplit: true }
}
