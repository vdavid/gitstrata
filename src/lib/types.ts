export interface LanguageCount {
    total: number
    prod?: number
    test?: number
}

/** Line counts of one commit's tree */
export interface TreeSize {
    total: number // Sum of all languages
    languages: Record<string, LanguageCount> // Keyed by language id
    /**
     * Where the unrecognized (`other`) lines come from: the biggest few extensions, or filenames when there's no
     * extension, by line count at end of day. Undefined when there are none, and for old cached results.
     */
    unrecognized?: Record<string, number>
}

/**
 * One row per calendar date (UTC). The size is what the default branch held at the end of the day. Everything else is
 * about the commits WRITTEN that day (author date), which may have landed on the default branch later.
 */
export interface DayStats extends TreeSize {
    date: string // 'YYYY-MM-DD'
    commitCount: number // Zero on days when nobody wrote a commit
    authors: string[] // Unique author identifiers for this day
    /** Per-language lines added this day, merge commits excluded. Undefined for old cached results. */
    languageAdded?: Record<string, number>
    /** Per-language lines removed this day. Undefined for old cached results. */
    languageRemoved?: Record<string, number>
    /**
     * Per-author lines added this day. Cumulative counts are derived from these (`contributors.ts`): storing them would
     * repeat every past author on every day. Undefined for old cached results.
     */
    contributorAdded?: Record<string, number>
    /** Per-author lines removed this day. Undefined for old cached results. */
    contributorRemoved?: Record<string, number>
}

/** Full analysis result, stored in cache */
export interface AnalysisResult {
    repoUrl: string
    defaultBranch: string
    /** OID of HEAD at analysis time — used for freshness checking */
    headCommit: string
    analyzedAt: string // ISO 8601
    /** Language ids that appear in this result, sorted by final-day line count descending */
    detectedLanguages: string[]
    days: DayStats[]
    /** Git repo size in bytes from the forge API (includes history). Undefined if unavailable. */
    repoSizeBytes?: number
    /** Distinct authors across all commits. Undefined for cached results from before this field existed. */
    totalContributors?: number
    /** Blob OID of the root `.mailmap` at `headCommit`, `''` when absent. A change forces a full recompute. */
    mailmapOid?: string
    /** `countingEngineVersion` that produced this result. A mismatch forces a full recompute. */
    engineVersion?: number
}

/** Payload stored in the shared server cache (R2) */
export interface SharedCacheEntry {
    /** 1: `DayStats` before `commitCount`, see `upgrade-result.ts` */
    version: 1 | 2
    repoUrl: string
    headCommit: string
    result: AnalysisResult
    updatedAt: string // ISO 8601
}

export type ErrorKind =
    | 'not-found'
    | 'auth-required'
    | 'cors-proxy-down'
    | 'network-lost'
    | 'repo-too-large'
    | 'indexeddb-full'
    | 'cancelled'
    | 'unknown'

export type ProgressEvent =
    | { type: 'clone'; phase: string; loaded: number; total: number }
    | { type: 'process'; current: number; total: number; date: string }
    | { type: 'day-result'; day: DayStats }
    | { type: 'done'; result: AnalysisResult }
    | { type: 'error'; message: string; kind: ErrorKind }
    | { type: 'size-warning'; estimatedBytes: number }

export interface LanguageDefinition {
    id: string
    name: string
    extensions: string[]
    /** Exact, case-sensitive filenames (`Makefile`). They win over extensions. */
    filenames?: string[]
    /** Shebang commands without version suffix (`python`, not `python3`) */
    interpreters?: string[]
    testFilePatterns?: string[]
    testDirPatterns?: string[]
    countInlineTestLines?: (content: string) => number
    /** If true, all lines are counted as total only — no prod/test breakdown */
    noTestSplit?: boolean
    isMeta?: boolean
}
