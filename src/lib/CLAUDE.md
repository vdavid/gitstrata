# src/lib — Core pipeline

This directory contains the browser-based git analysis pipeline. All git operations and line counting run client-side in
a Web Worker.

## Module overview

- `types.ts` — Shared interfaces: LanguageDefinition, LanguageCount, TreeSize (what one tree holds), DayStats (see "What
  a day means"), AnalysisResult (includes `headCommit` for freshness checking, optional `totalContributors`, and the
  roll-on guards `mailmapOid` (root `.mailmap` blob OID, `''` when absent) and `engineVersion`), SharedCacheEntry,
  ProgressEvent
- `upgrade-result.ts` — `upgradeResult` brings results stored before engine version 5 to today's `DayStats` shape
  (commit messages in `comments` → `commitCount`, cumulative `contributors` → `contributorAdded`/`contributorRemoved`).
  `cache.ts` and `server-cache.ts` call it on every read, so nothing else knows the old shape.
- `contributors.ts` — Cumulative lines per author, derived from the per-day added and removed lines.
- `active-days.ts` — `listActiveDays`: the rows of the data table and CSV (commits written, or the size changed).
- `languages.ts` — Language registry (~70 entries) and detection. `detectLanguageByPath` tries, in order: exact filename
  (`Makefile`, `CMakeLists.txt`), extension, the name under a wrapper suffix (`config.h.in`, `.env.example`), then
  filename patterns (`Dockerfile.dev`, `LICENSE-MIT`, any other dotfile is config). `detectLanguageByContent` reads the
  shebang, only for files whose path says nothing. Whatever is left counts under `unrecognizedLanguageId` (`'other'`).
  `.h` is C, or C++ when the CURRENT commit tree holds a `.cpp`/`.cc`/`.cxx` file
  (`resolveHeaderLanguage(treeHasCppSources)` returns one of two prebuilt maps). Languages can set `noTestSplit: true`
  to skip prod/test breakdown (HTML, CSS, SQL, Shell, Svelte, Docs, Config, build files, templates, and so on).
    - Ambiguous extensions stay out on purpose: `.inc`, `.def`, `.d`, `.v`, `.l`, `.y` mean different things in
      different repos, and a wrong name is worse than "Unrecognized files".
    - `detectLanguage` has the final say once the content is read. For the few extensions that unrelated kinds of files
      share, it checks content: `.ts` is Translations when it opens as Qt Linguist XML (Bitcoin had 30% "TypeScript"),
      and `.t` is Perl only with Perl syntax, else Cram tests when it has `  $ command` lines (Dune had 29% "Perl"),
      else unrecognized. Content that isn't valid UTF-8 gets checked as Latin-1. The result depends on the path and blob
      alone, so `blobCache` keys and roll-on stay exact.
- `language-bands.ts` — The one place that decides what the chart, table, and CSV show by name (`computeLanguageBands`)
  and what "Other" holds (`explainOther`). A language gets its own band when its PEAK line count is at least 1% of the
  chart's highest total, up to eight bands. Unrecognized files never get a band: they're always part of "Other", so the
  UI never shows two "others". A lone small language keeps its name instead of becoming an "Other" of one.
    - Decision/Why: the rule used to be 5% of the last day. That hid 150k lines of Go in Cmdr's repo, and languages
      rewritten away before the last day vanished from the chart's history altogether. Eight is where the palette stops
      being easy to tell apart (`docs/visual-language.md`).
- `url.ts` — Repo URL parsing and normalization (GitHub/GitLab/Bitbucket). Input accepts full URLs, `host/owner/repo`
  without a protocol (a leading `www.` is dropped), and `owner/repo` (GitHub). Page paths accept `/host/owner/repo` and
  `/owner/repo` (GitHub, exactly two segments); `+page.svelte` replaces a short path with the canonical one.
- `recent-repos.ts` — "Recent favorite" ranking for the input's `recent:` row (`RepoInput.svelte`, replaces the featured
  `try:` row once the browser has cached results). Frecency with exponential decay: each visit adds 1, the score halves
  every 3 days, and visits within an hour of the last one don't count (so 1,000 reopens in an afternoon weigh like one).
  Visits live in localStorage `gitstrata-repo-visits`, recorded in `startAnalysis`; the listed repos are the ones in the
  `results-meta` store, so evicted or deleted repos drop out, and repos cached before visit tracking count as one visit
  at their `lastAccessed`. Tests: `tests/recent-repos.test.ts`.
- `github-token.ts` — Pure (non-reactive) GitHub personal access token storage and verification. localStorage under
  `gitstrata-github-token` (`{ token, account, addedAt }`). `verifyGithubToken` hits `api.github.com/user` directly
  (CORS-enabled, no proxy) to confirm the token and capture the login. `maskToken` for display. The token is stored only
  on the device; it is sent to GitHub through the CORS proxy solely to authenticate private-repo clones.
- `github-token.svelte.ts` — Reactive singleton (`$state`) wrapping `github-token.ts`. Components read
  `githubTokenState.current`; `saveGithubToken`/`deleteGithubToken` mutate it. The worker can't read localStorage, so
  `+page.svelte` reads the token here and passes it into `analyze`. `Date` is constructed in the pure module
  (`makeTokenEntry`) to avoid the `svelte/prefer-svelte-reactivity` lint in `.svelte.ts`.
- `cors-proxy.ts` — `isSelfHostedProxy(corsProxy)` gates private-repo auth: a token is only sent when the deployment
  runs its own proxy (a configured `PUBLIC_CORS_PROXY_URL`), never through the shared public `publicProxyUrl` default.
- `cache.ts` — IndexedDB results cache using `idb`, with size tracking, LRU eviction (500 MB limit), and `formatBytes`
  helper. Uses a separate `results-meta` store for lightweight metadata (`repoUrl`, `analyzedAt`, `lastAccessed`,
  `sizeBytes`) so eviction, size checks, and listing never deserialize full results. The heavy `results` store is only
  read by `getResult`. DB version 2 added the meta store with a thin backfill migration. Writes are wrapped in try/catch
  to handle QuotaExceededError gracefully (caching is best-effort).
- `server-cache.ts` — Shared server cache client. Opt-in via `PUBLIC_SHARED_CACHE_URL` env var; all functions no-op when
  unset. Exports `fetchServerResult(repoUrl)` (anyone reads) and `uploadServerResult(result, { usedGithubToken })`,
  which only uploads from a trusted device (a write key is stored, see `write-key.ts`) and never when the analysis used
  a GitHub token (may be a private repo). The upload sends `Authorization: Bearer <write key>`, `X-Repo-Url`, and
  `X-Head-Commit` headers plus the gzip body: the proxy never parses the body (free-plan CPU budget, see
  `cors-proxy/CLAUDE.md`), so the headers are what it checks. Errors are caught internally and never propagate. Uses
  SHA-256 for repo URL hashing and CompressionStream for gzip upload. The upload resolves to whether the proxy stored it
  (feeds the `uploaded` analytics prop).
- `write-key.ts` — Pure storage for the personal shared-cache write key (localStorage `gitstrata-write-key`, every
  storage access in try/catch) and `takeWriteKeyFromHash`, which parses a `#write-key=KEY` handoff link.
  `write-key.svelte.ts` is the reactive wrapper (`writeKeyState.current`, `deleteWriteKey`, `adoptWriteKeyFromUrl`).
  `+layout.svelte` calls `adoptWriteKeyFromUrl` on mount: it saves the key and strips it from the URL with
  `history.replaceState`. `GithubKeyManager.svelte` shows a "Sharing key: on" row with **Remove** when a key is set.
- `git/clone.ts` — Clone/fetch using isomorphic-git + lightning-fs, default branch detection via `listServerRefs`
  (protocol v2), abortable HTTP wrapper for signal support, size-warning emission for repos >1 GB. A `StalenessMonitor`
  wraps the external abort signal with an adaptive timeout: 5 min base, extended to 20 min once 10+ MB of data has been
  received (GitHub sends large packs in bursts). The UI detects silence internally via `PipelineProgress`. An optional
  `githubToken` threads through `detectDefaultBranch`/`cloneRepo`/`fetchRepo` (and the worker
  `analyze`/`analyzeIncremental`) into isomorphic-git's `onAuth`, which fires on a 401 and retries with Basic auth
  (`{ username: token, password: 'x-oauth-basic' }`) to clone private repos.
- `git/repo-fs.ts` — `openRepoFs`, the only way to open a repo's LightningFS. It plugs in a storage backend
  (`createRepoStorage`) that splits files above 16 MiB into parts and turns every IndexedDB failure into an error that
  `isStorageError` recognizes. Tests: `tests/repo-fs.test.ts`, with an in-memory `KeyValueStore`.
    - Gotcha/Why: browsers cap one stored value separately from the quota. Chromium's private windows refuse values
      above 127 MiB with gigabytes free, so a big repo's pack couldn't be stored in one piece. Don't tune the part size
      to a repo; it only has to stay far below any browser's cap.
    - Gotcha/Why: an aborted IndexedDB transaction can have a `null` error. isomorphic-git sets `err.caller` on whatever
      it catches, so a raw rejection surfaced as "Cannot set properties of null". Never let one through unwrapped.
    - Files up to the part size are stored as LightningFS itself would, and one-piece large files from before the split
      still read fine, so old clones keep working.
- `worker/classify-error.ts` — Maps a pipeline failure to the user-facing message and `ErrorKind`. Storage errors are
  recognized by name first, since their details can hold numbers that look like HTTP statuses. Pages can't tell whether
  a window is private, so the messages only suggest it.
- `git/history.ts` — Commits grouped by UTC author date (`getCommitsByDate`), and `buildTimeline`, which lists every
  calendar day with the commits written that day and the default branch's tip at the end of it. `CommitEntry` stores
  per-commit metadata (hash, author, timestamp, parentOids). `DailyCommit` holds the `commits` of one date and their
  deduplicated `authors` (`"Name <email>"`), oldest-first. `getCommitsByDate` accepts an optional
  `normalizeAuthor(name, email)` callback for mailmap normalization.
    - Walk: `walkHistory` visits every commit reachable from the ref once. It pops an OID off a frontier stack, reads
      that one commit with `git.readCommit`, and pushes all its unseen parents. Memory stays bounded because only OIDs
      are held: the frontier, and a `CompactOidSet` (20-byte binary values in a flat Uint8Array-backed hash set, ~4x
      smaller than `Set<string>`). Every `batchSize` commits (5,000, injectable for tests) it reports `onProgress`,
      yields a macrotask so the worker can receive a cancel, and checks `signal`. `collectAncestorOids` shares the walk
      and returns the set (roll-on uses it to find new commits).
    - Gotcha/Why: don't page through history with `git.log({ depth })`. It returns no frontier, so continuing from one
      unvisited parent loses whatever is only reachable through the others (12,236 of 17,812 commits on Cmdr's repo),
      and restarting from each frontier tip rereads shared ancestors. The walk ignores `.git/shallow`; our clones are
      always full. Regression anchor: `tests/history-walk.test.ts`.
    - Decision/Why: order within a day is by author timestamp, then OID. Only the order of `authors` depends on it, but
      it must not depend on the walk: roll-on keeps cached days that a walk from an older head produced.
- `git/mainline.ts` — Which commit was the tip of the default branch on each day. See "What a day means".
- `git/mailmap.ts` — Lightweight .mailmap parser supporting all 4 forms (name-only, email-only, both by email, both by
  name+email). Exports `parseMailmap(content)`, `createMailmapLookup(entries)` (returns normalized "Name <email>" with
  most-specific-form-wins priority), and `readMailmapFromRepo(fs, dir, headRef, gitCache?)` which reads `.mailmap` from
  the repo root tree (returns `[]` if not found). `readMailmapOid` returns the blob OID (`''` if none). Both resolve
  `headRef` first. Gotcha/Why: `git.readCommit` takes an OID only, so passing a branch name used to throw inside the try
  and silently disable `.mailmap`.
- `git/count.ts` — Line counting per commit tree, prod/test classification, blob dedup caching. Also exports `LruMap`, a
  Map subclass with LRU eviction used to bound cache memory. Unrecognized files are counted under `'other'` (with
  test-dir detection), and `DayStats.unrecognized` keeps their top five extensions (or filenames) by lines.
  Decision/Why: it's stored on every day, so it's capped; it adds 0.1–2.3% to a result (under 0.5% gzipped). Symlinks
  are dropped at tree-read time: their blob is a path, not code. Blob reads are parallelized with a concurrency limit of
  8 using an inline `createLimiter` utility (no external dependency). Both `countLinesForCommit` (full tree walk) and
  `countLinesForCommitIncremental` (diff-based) process files in parallel via `processFile`, then aggregate results
  sequentially. Supports diff-based incremental processing via `countLinesForCommitIncremental`, which uses custom tree
  traversal with `git.readTree` + an in-memory `treeCache` (`LruMap<treeOid, TreeEntry[]>`, 10K cap) to diff trees
  between consecutive commits. A shared `FileState` map tracks per-file OID, language, and line counts across commits.
  Skip logic: `shouldSkip` filters individual files (lock files, minified output, protobuf/codegen, autotools
  boilerplate, binary and text-based image extensions) and `shouldSkipDir` filters vendored directories (`vendor`,
  `node_modules`, `Pods`, `bower_components`, `__pycache__`) at tree-walk time, avoiding recursion into entire subtrees.
  Both are exported for testing. `diffTreesDetailed` recursively diffs two tree OIDs and returns a discriminated union
  of diff entries (added/modified/deleted) with path and relevant OIDs. `countLinesForCommitIncremental` delegates to
  `diffTreesDetailed` internally. `computeCommitContribution` (exported) computes per-language lines added/removed for a
  single commit vs its git parent (not the previous commit in timestamp order), returning `languageAdded`,
  `languageRemoved`, and totals. It classifies BOTH diff sides with the `.h` mapping of the commit's own tree, so a
  C/C++ flip alone never shows up as activity. `hasCppSources` finds that mapping, only for diffs that touch a header,
  and remembers the answer per subtree OID (`cppTreeCache`).
- Classification is a pure function of each commit's tree (regression anchor: `tests/roll-on.test.ts` "C/C++ header
  classification"). `TreeLanguageState.cppSourceCount` counts `.cpp`/`.cc`/`.cxx` paths in the current tree: set by the
  full count, then kept in step with `fileStateMap` by the incremental diff (added +1, deleted −1). When the count
  crosses zero, `countLinesForCommitIncremental` reclassifies every unchanged `.h` entry through `processFile` (rare, so
  re-reading blobs is fine). Decision/Why: an earlier accumulated-across-history extension set plus a language-blind
  `blobCache` made a day's counts depend on processing order and cache pressure, so roll-on could disagree with a full
  run.
- `git/pipeline.ts` — Analysis of an already cloned repo on any `FsClient` (node fs in tests, LightningFS in the
  worker). `analyzeLocalRepo` runs the full history; `rollOnAnalysis` rolls a cached result forward (see "Roll-on
  refresh" below). Both share one `processDays`: for each day, `createTreeCounter` counts the tip's tree (a diff against
  the previous tip) and `measureActivity` diffs each commit written that day against its git parent. The two are
  independent, and no day depends on the numbers of another. Merge commits (>1 parent) add no activity. Reads `.mailmap`
  via `readMailmapFromRepo` and passes a `normalizeAuthor` callback to `getCommitsByDate`. `countingEngineVersion` (from
  `engine-version.ts`) is stored on every result. Tests: `tests/roll-on.test.ts`.
- `worker/analyzer.worker.ts` — Web Worker entry point (Comlink): network and LightningFS around `git/pipeline.ts`.
  `analyze` detects the branch, clones, then `analyzeLocalRepo`. `analyzeIncremental` fetches into the persisted clone
  (or clones when this device has none), moves the local branch ref to the fetched `refs/remotes/origin/<branch>`
  (`git.fetch` alone only moves the remote-tracking ref), then `rollOnAnalysis`. `getRemoteHead` is the cheap freshness
  check (`getRemoteBranchHead` in `clone.ts`: one `listServerRefs` request).
- `worker/analyzer.api.ts` — Comlink wrapper for main thread consumption

## What a day means

A `DayStats` row holds two kinds of facts, with different dates behind them. All days are UTC.

- **Size** (`total`, `languages`, `unrecognized`): what the default branch held at the end of that day.
- **Activity** (`commitCount`, `authors`, `languageAdded`/`languageRemoved`, `contributorAdded`/`contributorRemoved`):
  commits by AUTHOR date, so work counts on the day it was written, even if it landed months later.

Consequences:

- Size can change on a day with `commitCount: 0` (old work landed), and a day can have commits but an unchanged size.
  Growth, peak day, and "last active" in the summary cards go by size. Commit counts and contributors go by activity.
- In velocity mode, languages and contributors show activity. Everything split into prod and test ("Prod vs test", and
  the test layers in "All") is the difference between two days' sizes.
- The range runs from the first commit written or landed to the last one (`buildTimeline`). Days before anything landed
  have `total: 0` (an older project merged into a younger repo). The last day always equals HEAD's tree.

How we find the tip of the default branch at the end of a day (`git/mainline.ts`):

- `readMainline` walks from HEAD along first parents, except through merges that brought the default branch INTO another
  one (`isDefaultBranchMergedIn`): there the second parent is the default branch's past. Such merges end up on the
  default branch through a fast-forward, or a `git pull` before a push. Git's standard merge message is the only trace,
  so custom messages fall back to the first parent. `main` and `master` count as the same name, because of renames.
    - Decision/Why: plain first-parent is wrong for a common workflow. 14 of 17 public repos we looked at have such
      merges. Express developed 5.x on a branch for ten years, then made it `master`: by first parents, `master` held
      5.0 betas in 2022, while 4.18 was what it really had. Requests, Flask, Bottle, and Rails have `git pull` merges.
- `computeDayToTipMap` dates each of these commits by COMMITTER date (rebasing, `git am`, and forge merges set it when
  the work lands). A commit can't have landed after its successors, so chain order wins over odd clocks.
    - Decision/Why: this used to be the day's last commit by AUTHOR date, from any branch. Rebased and late-merged
      commits then showed later code on earlier days: Mocha had 78 spikes that reversed within three days, now zero.
    - A root commit committed on a later day than written means that somebody rewrote history from the start, which
      resets committer dates. Until the first commit written and committed on the same day, author dates are used, in
      chain order. Otherwise, years of history would sit on the day of the rewrite.
    - Known limit: one mainline commit with a far too old committer date (1970) pulls everything before it to that day.
      The worst we saw in public repos is 24 days (Bitcoin).
- Tests: `tests/end-of-day.test.ts`, each with roll-on.

## Key patterns

- `FsClient` from isomorphic-git is the filesystem type (lightning-fs implements it)
- isomorphic-git object cache: A shared `gitCache` object (`{}`) is created once per analysis run and passed via
  `cache:` to every `git.readCommit`, `git.readTree`, and `git.readBlob` call. This lets isomorphic-git cache parsed
  pack-file objects in memory, avoiding repeated IndexedDB reads. The `gitCache` operates at the low level (raw git
  object reads), while our custom `treeCache` and `blobCache`/`contentCache` operate at higher levels (parsed tree
  entries, line counts). All layers are complementary.
- Blob dedup: `contentCache` (OID -> decoded UTF-8 content) avoids redundant reads within a single commit — cleared
  after each commit to bound memory. `blobCache` (`LruMap`, 100K cap, OID+path -> result) avoids redundant
  classification across commits; its key includes the language ID because the same `.h` blob is C in one tree and C++ in
  another. `treeCache` (`LruMap`, 10K cap) bounds parsed tree entry storage. These Maps are safe for concurrent async
  access because JavaScript is single-threaded (Map operations are atomic between await points).
- Non-UTF-8 handling: `processFile` uses `TextDecoder('utf-8', { fatal: true })`. On decode failure, line counts are
  computed from raw bytes (0x0A counting) and inline test detection is skipped.
- Diff-based processing: After the first tip (full tree walk via `listFilesAtCommitCached`), subsequent tips use
  `diffTreesDetailed` for recursive tree diffing with `git.readTree` against the previous tip. The `treeCache` (`LruMap`
  with 10K cap) shared across all commits reduces redundant IndexedDB reads — once a tree object is read, it is served
  from memory (evicting least-recently-used entries when full). Unchanged subtrees (same tree OID) are skipped instantly
  via OID comparison. A `fileStateMap` (path -> FileState) tracks current state and is updated incrementally.
  `computeDayStatsFromFileState` aggregates the map into DayStats.
- `noTestSplit` languages have no prod/test split (LanguageCount.prod/test stay undefined). All other languages get test
  directory detection via `defaultTestDirPatterns`, even without explicit heuristics.
- `classifyFile` order: noTestSplit → test dir → test file pattern → inline detection → default prod
- Roll-on refresh (`rollOnAnalysis`), exact by design (equals a full analysis of the new history):
    - Same HEAD as cached: return the cached result (new `analyzedAt`).
    - Full recompute from the local clone (no re-clone) when `engineVersion` differs or is missing, the cached HEAD is
      not an ancestor of the new HEAD (force push, or missing objects), or `mailmapOid` differs or is missing (a
      `.mailmap` change rewrites past authors).
    - It's also a full recompute when the default branch's name differs (it decides which merges are swapped).
    - Otherwise, find the first affected day: it isn't in the cached result, a commit written that day is new (reachable
      from new HEAD but not from cached HEAD), or the default branch's tip at the end of it differs between the
      mainlines of the two HEADs (a swapped merge can replace the recent past). Cached days before it are kept verbatim,
      `createTreeCounter` is seeded with a full count of the last kept day's tip, and `processDays` recounts the rest.
      Because classification depends only on the current tree, the seed count matches the full run's state exactly.
- `+page.svelte` wiring: On a local cache hit, the page checks the remote HEAD in the background (`getRemoteHead`); when
  it moved, it goes through `refreshFromBestSource`, as does the Refresh button (which fetches the remote HEAD first).
  That fetches the shared entry and asks `pickRefreshPlan` (`refresh-plan.ts`, pure, tested in
  `tests/refresh-plan.test.ts`): adopt a shared result already at the remote HEAD with the current `engineVersion` (show
  it, save locally, no roll-on, no upload), else roll on (`analyzeIncremental`) from the fresher of (shown, shared),
  preferring a current-engine base. Decision/Why: a phone with an old local copy used to roll on itself, often with a
  full clone, while the laptop had already uploaded the fresh result. A server hit on a local miss shows the entry
  without auto-cloning even when it's stale; Refresh then rolls it on. During a roll-on the chart stays visible with
  `PipelineProgress` above it, silent failures keep the cached chart, and the `done` event saves to IndexedDB and
  uploads to the shared cache like a full run.
- `analytics.ts` — `trackEvent(name, props)`, a typed no-throw wrapper around Umami's `window.umami?.track`, and
  `repoLabel(repoUrl)`. The event list lives in `functions/CLAUDE.md` § Custom events.
- Result size: Decision/Why: `DayStats` stores no commit messages (only their count was used) and no cumulative lines
  per author (every past author repeated on every day). Together they were 78–99% of a gzipped result, and pushed Jekyll
  (72 MB), Flask (30 MB), and Requests (18 MB) over the shared cache's 10 MB cap. Now it's under 0.2 MB for every repo
  we measured. Shared cache entries have `version: 2` since then, so open tabs running an older build treat them as a
  miss.
- `engine-version.ts` — `countingEngineVersion` (bump whenever counting rules change). Separate from `git/pipeline.ts`
  so the page reads it without bundling isomorphic-git.

## Components

- `components/ResultsChart.svelte` — Chart.js stacked area chart with a two-row toolbar. Row 1 has primary tabs
  (Languages / Contributors) using `strata-tab` + a Velocity toggle chip (in row 2 below 640px, where it doesn't fit).
  Row 2 has sub-mode chips that work in both cumulative and velocity modes: Languages tab shows All / Prod vs test /
  Languages only; Contributors tab shows All contributors / Top 10. A `buildContributorDatasets` function creates
  stacked areas per contributor (using the same mineral color palette by rank), with `computeVisibleContributors`
  filtering by >= 5% of total (all-contributors mode) or top 10. Contributor values are clamped to `Math.max(0, ...)`.
  The Contributors tab is disabled when `DayStats.contributorAdded` data is unavailable. Velocity mode
  (`buildVelocityDatasets`) respects language sub-modes: "All" splits per-language velocity into prod/test layers
  (derived from consecutive cumulative values), "Prod vs test" shows two aggregate stacks (Production/Test velocity),
  and "Languages only" shows per-language activity (`Math.max(added, removed)`). When velocity fields (`languageAdded`,
  `languageRemoved`) are absent (old cached data), it falls back to a monochrome daily change line dataset. The Y-axis
  uses `stacked: true` + `beginAtZero: true` for stacked velocity, and `stacked: false` for monochrome fallback
  velocity. An "Era markers" toggle (persisted to localStorage under `gitstrata-era-markers`) controls the
  `eraMarkersPlugin`. Pattern fills are hidden when velocity is enabled or contributors tab is active.
    - "Other" in the Languages tab is `bands.rest` from `language-bands.ts`; the Contributors tab says "Other
      contributors". A test layer splits off only for languages that peak at 5%+ of the chart.
    - Picking a day: hover, tap (stays until a tap outside the card), or arrow keys / PageUp / PageDown / Home / End on
      the focused plot, which is a `role="slider"`. `selectDay` moves the crosshair, the strip, and the breakdown.
      Escape goes back to the last day.
    - The strip sits in the page flow above the canvas and doubles as the legend below 640px. Gotcha/Why: as an overlay
      it covered the plot on phones, where it and the Chart.js legend left about 40px for the data.
- `components/OtherBreakdown.svelte` — "What's in "Other"" panel under the chart for the selected day: the biggest seven
  or eight languages, the rest as one line, and unrecognized files with their top extensions. Its height is reserved for
  the fullest day, so moving along the chart doesn't shift the page. Open by default, remembered in localStorage
  (`gitstrata-other-breakdown`). In velocity mode it shows lines changed, without extensions.
- `components/chart-era-markers-plugin.ts` — Chart.js plugin that draws vertical dashed lines at AI-era milestones
  (Copilot GA '22, Agentic era '25, each Opus release from 4.5 on). Only renders markers within the repo's date range.
  Reads CSS variables for colors and font. Gotcha/Why: position markers with the scale's `parse` (local time). UTC
  dropped a marker on the repo's last day in every time zone east of Greenwich.
- `components/era-markers.ts` — The marker list, `getEraMarkersBetween` (feeds the plugin and the visually hidden list
  that `ResultsChart.svelte` renders for screen readers), and the pure label layout (`layoutEraMarkerLabels`), tested in
  `tests/era-markers.test.ts`. Labels that would collide go to a second row or nudge left a little, then the closest
  Opus releases merge into a range ("Opus 4.6–4.8"), and a label is left out only when neither helps. Zooming in splits
  ranges again. `chartTopPadding` in `ResultsChart.svelte` reserves the height for both rows. To add an Opus release,
  take the date from Anthropic's release notes (linked in the file) and extend the list in the test.
- `components/ResultsSummary.svelte` — 6 summary stat cards: Total lines, Prod/test split, Average growth, Age, Peak
  day, Contributors. The Age card includes a "last active" line that appears when the last meaningful code change (>10
  non-meta lines delta) differs from the last commit date by >30 days. The Contributors card aggregates unique authors
  from `DayStats.authors` and shows top-N commit-day concentration.
