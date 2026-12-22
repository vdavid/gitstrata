<script lang="ts">
    import { browser } from '$app/env'
    import { goto } from '$app/navigation'
    import { resolve } from '$app/paths'
    import { page } from '$app/state'
    import { PUBLIC_CORS_PROXY_URL } from '$app/env/public'
    import { parseRepoUrl, parseRepoFromPathname } from '#lib/url.js'
    import { isSelfHostedProxy } from '#lib/cors-proxy.js'
    import { githubTokenState } from '#lib/github-token.svelte.js'
    import { formatBytes, getResult, listCachedRepos, saveResult } from '#lib/cache.js'
    import { saveVisit } from '#lib/recent-repos.js'
    import { fetchServerResult, uploadServerResult } from '#lib/server-cache.js'
    import { countingEngineVersion } from '#lib/engine-version.js'
    import { pickRefreshPlan } from '#lib/refresh-plan.js'
    import { createAnalyzer, type AnalyzerHandle } from '#lib/worker/analyzer.api.js'
    import { repoLabel, trackEvent } from '#lib/analytics.js'
    import type { AnalysisResult, DayStats, ErrorKind, ProgressEvent } from '#lib/types.js'
    import GithubKeyForm from '#lib/components/GithubKeyForm.svelte'
    import RepoInput from '#lib/components/RepoInput.svelte'
    import PipelineProgress from '#lib/components/PipelineProgress.svelte'
    import ResultsChart from '#lib/components/ResultsChart.svelte'
    import ResultsSummary from '#lib/components/ResultsSummary.svelte'
    import ResultsTable from '#lib/components/ResultsTable.svelte'
    import TigGitLogo from '#lib/components/TigGitLogo.svelte'

    const corsProxy = PUBLIC_CORS_PROXY_URL || 'https://cors.isomorphic-git.org'

    // A stored GitHub token is only sent for github.com, and only through a self-hosted proxy
    // (never a third-party one). It authenticates clones of the user's own private repos.
    const tokenForHost = (host: string): string | undefined =>
        host === 'github.com' && isSelfHostedProxy(corsProxy) ? githubTokenState.current?.token : undefined

    type Phase = 'idle' | 'cloning' | 'processing' | 'done' | 'error'

    let phase = $state<Phase>('idle')
    let errorMessage = $state('')
    let errorKind = $state<ErrorKind>('unknown')
    let hasCachedRepos = $state(false)

    // Clone progress
    let clonePhase = $state('')
    let cloneLoaded = $state(0)
    let cloneTotal = $state(0)
    let cloneStartTime = $state(0)
    let cloneElapsed = $state(0)

    // Process progress
    let processCurrent = $state(0)
    let processTotal = $state(0)
    let processDate = $state('')
    let processStartTime = $state(0)
    let processElapsed = $state(0)

    // Results (progressive and final)
    let streamingDays = $state<DayStats[]>([])
    let streamingLanguages = $state<string[]>([])
    let result = $state<AnalysisResult | undefined>()
    let cachedResult = $state<AnalysisResult | undefined>()
    let fromServerCache = $state(false)

    // Roll-on: bringing the shown result up to date while its chart stays visible
    let rollingOn = $state(false)
    // Background (automatic) roll-ons fail quietly: the shown result is still valid, just not the newest
    let rollOnSilent = false
    // Refresh is asking the remote and the shared cache which way to go
    let refreshChecking = $state(false)

    // Analytics: what started the running analysis, and when
    let runSource: 'fresh' | 'refresh' | 'auto-roll-on' = 'fresh'
    let runStartedAt = 0

    const trackRunStart = (repoUrl: string, source: typeof runSource) => {
        runSource = source
        runStartedAt = Date.now()
        trackEvent('analysis-start', { repo: repoLabel(repoUrl), source })
    }

    const trackRunDone = (done: AnalysisResult, uploaded: boolean) => {
        const isGapDay = (d: DayStats) => d.comments.length === 1 && d.comments[0] === '-'
        trackEvent('analysis-done', {
            repo: repoLabel(done.repoUrl),
            mode: runSource === 'fresh' ? 'full' : 'roll-on',
            seconds: Math.round((Date.now() - runStartedAt) / 1000),
            days: done.days.length,
            commits: done.days.reduce((sum, d) => sum + (isGapDay(d) ? 0 : d.comments.length), 0),
            uploaded,
        })
    }

    const trackRunError = (kind: string) => {
        trackEvent('analysis-error', { repo: repoLabel(result?.repoUrl ?? lastRepoInput), kind })
    }

    // Timer interval
    let timerInterval = $state<ReturnType<typeof setInterval> | undefined>()

    // Streaming day-result buffer — flushed to streamingDays every 2s to avoid chart thrashing
    let dayBuffer: DayStats[] = []
    let dayFlushTimeout: ReturnType<typeof setTimeout> | undefined

    // Worker handle
    let analyzer = $state<AnalyzerHandle | undefined>()

    /** Cancel the worker, await HTTP cleanup, then terminate. */
    const cancelAndTerminate = async (handle: AnalyzerHandle) => {
        await handle.cancel()
        handle.terminate()
    }

    // Terminate the worker on component unmount to prevent zombie workers
    $effect(() => {
        return () => {
            if (analyzer) void cancelAndTerminate(analyzer)
        }
    })

    // Share link feedback
    let shareCopied = $state(false)

    const hostToForgeNameMap: Record<string, string> = {
        'github.com': 'GitHub',
        'gitlab.com': 'GitLab',
        'bitbucket.org': 'Bitbucket',
    }

    const forgeName = (repoUrl: string): string => {
        try {
            const host = new URL(repoUrl).hostname.toLowerCase()
            return hostToForgeNameMap[host] ?? host
        } catch {
            return 'repo'
        }
    }

    // Focus management: reference to progress area
    let progressAreaEl: HTMLDivElement | undefined = $state()
    let repoInputEl = $state<{ focus: () => void }>()

    /** Return to the input and focus it — used when dismissing an error or the size gate. */
    const dismissToInput = () => {
        phase = 'idle'
        requestAnimationFrame(() => repoInputEl?.focus())
    }

    // Last repo input for retry
    let lastRepoInput = $state('')

    // Size warning (during clone, from worker)
    let sizeWarningBytes = $state(0)
    let showSizeWarning = $state(false)

    // Pre-clone size gate (from forge API)
    const sizeGateThresholdBytes = 500 * 1024 * 1024
    let sizeGateBytes = $state(0)

    // Repo size for display in summary (from forge API, null if unavailable)
    let repoSizeBytes: number | null = $state(null)

    // Read repo from URL pathname (e.g. /github.com/owner/repo)
    const initialRepo = $derived.by(() => {
        if (!browser) return ''
        const parsed = parseRepoFromPathname(page.url.pathname)
        return parsed ? parsed.url : ''
    })

    // Auto-start from URL on initial page load only (e.g. shared links).
    // Must not re-trigger on programmatic goto — goto is async, so comparing
    // the URL-derived initialRepo with a stored string races and can start the wrong repo.
    // Intentionally NOT $state — must not trigger the effect. The effect must only
    // fire when initialRepo changes (URL navigation). If suppressedRepo were reactive,
    // changing it in startAnalysis would re-trigger the effect while initialRepo still
    // holds the OLD URL (goto is async) → race condition.
    let suppressedRepo = ''

    $effect(() => {
        if (browser && initialRepo && initialRepo !== suppressedRepo) {
            suppressedRepo = initialRepo
            void startAnalysis(initialRepo)
        }
    })

    // Generation counter: incremented on each startAnalysis call so stale async
    // flows (cache lookups, fire-and-forget fetches) bail out when superseded.
    let analysisGeneration = 0

    const startTimer = (kind: 'clone' | 'process') => {
        stopTimer()
        const startTime = Date.now()
        if (kind === 'clone') {
            cloneStartTime = startTime
        } else {
            processStartTime = startTime
        }
        timerInterval = setInterval(() => {
            if (kind === 'clone') {
                cloneElapsed = Date.now() - cloneStartTime
            } else {
                processElapsed = Date.now() - processStartTime
            }
        }, 250)
    }

    const stopTimer = () => {
        if (timerInterval) {
            clearInterval(timerInterval)
            timerInterval = undefined
        }
    }

    const flushDayBuffer = () => {
        if (dayBuffer.length === 0) return
        streamingDays = [...streamingDays, ...dayBuffer]
        updateStreamingLanguages(dayBuffer[dayBuffer.length - 1])
        dayBuffer = []
        dayFlushTimeout = undefined
    }

    const resetState = () => {
        phase = 'idle'
        errorMessage = ''
        errorKind = 'unknown'
        clonePhase = ''
        cloneLoaded = 0
        cloneTotal = 0
        cloneElapsed = 0
        processCurrent = 0
        processTotal = 0
        processDate = ''
        processElapsed = 0
        streamingDays = []
        streamingLanguages = []
        dayBuffer = []
        if (dayFlushTimeout) clearTimeout(dayFlushTimeout)
        dayFlushTimeout = undefined
        result = undefined
        cachedResult = undefined
        fromServerCache = false
        rollingOn = false
        sizeWarningBytes = 0
        showSizeWarning = false
        sizeGateBytes = 0
        repoSizeBytes = null
        stopTimer()
    }

    const updateUrl = (repo: string) => {
        if (!repo) {
            goto(resolve('/'), { replace: true, reset: false })
            return
        }
        try {
            const parsed = parseRepoUrl(repo)
            const targetPath = `${resolve('/')}${parsed.host}/${parsed.owner}/${parsed.repo}`
            // Push a new history entry when navigating to a different repo, but replace when
            // confirming the current URL (initial load, back button) or canonicalizing /owner/repo
            const isSamePath = parseRepoFromPathname(page.url.pathname)?.url === parsed.url
            // eslint-disable-next-line svelte/no-navigation-without-resolve -- resolve('/') is embedded in template
            goto(targetPath, {
                replace: isSamePath,
                reset: false,
            })
        } catch {
            goto(resolve('/'), { replace: true, reset: false })
        }
    }

    /** "Manage cache" leads to a section that only exists when there's something to delete */
    const checkForCachedRepos = async () => {
        hasCachedRepos = await listCachedRepos().then(
            (repos) => repos.length > 0,
            () => false,
        )
    }

    const handleProgress = (event: ProgressEvent) => {
        // Ignore stale events that arrive after cancel (the worker may still send
        // an abort-triggered error before terminate() kills it)
        if (!analyzer) return

        switch (event.type) {
            case 'clone':
                phase = 'cloning'
                clonePhase = event.phase
                cloneLoaded = event.loaded
                cloneTotal = event.total
                break
            case 'process':
                if (phase !== 'processing') {
                    phase = 'processing'
                    stopTimer()
                    startTimer('process')
                }
                processCurrent = event.current
                processTotal = event.total
                processDate = event.date
                break
            case 'day-result':
                dayBuffer.push(event.day)
                if (!dayFlushTimeout) {
                    dayFlushTimeout = setTimeout(flushDayBuffer, 2000)
                }
                break
            case 'done':
                stopTimer()
                if (dayFlushTimeout) clearTimeout(dayFlushTimeout)
                flushDayBuffer()
                if (repoSizeBytes != null) event.result.repoSizeBytes = repoSizeBytes
                result = event.result
                cachedResult = event.result
                fromServerCache = false
                phase = 'done'
                void saveResult(event.result)
                void uploadServerResult(event.result, {
                    usedGithubToken: tokenForHost(new URL(event.result.repoUrl).hostname) !== undefined,
                }).then((uploaded) => trackRunDone(event.result, uploaded))
                break
            case 'error':
                stopTimer()
                if (dayFlushTimeout) clearTimeout(dayFlushTimeout)
                dayBuffer = []
                trackRunError(event.kind)
                if (rollingOn && rollOnSilent) {
                    phase = 'done'
                    break
                }
                phase = 'error'
                errorMessage = event.message
                errorKind = event.kind
                if (event.kind === 'indexeddb-full') void checkForCachedRepos()
                break
            case 'size-warning':
                sizeWarningBytes = event.estimatedBytes
                showSizeWarning = true
                break
        }
    }

    const updateStreamingLanguages = (day: DayStats) => {
        const seen: Record<string, true> = {}
        for (const langId of streamingLanguages) {
            seen[langId] = true
        }
        for (const langId of Object.keys(day.languages)) {
            seen[langId] = true
        }
        // Sort by line count in latest day (desc)
        const langTotals: Record<string, number> = {}
        for (const d of streamingDays) {
            for (const [id, lc] of Object.entries(d.languages)) {
                langTotals[id] = lc.total
            }
        }
        streamingLanguages = Object.keys(seen).sort((a, b) => (langTotals[b] ?? 0) - (langTotals[a] ?? 0))
    }

    /** Fetch repo size in bytes from the forge API. Returns null if unavailable. */
    const fetchRepoSizeBytes = async (host: string, owner: string, repo: string): Promise<number | null> => {
        try {
            if (host === 'github.com') {
                const resp = await fetch(`https://api.github.com/repos/${owner}/${repo}`, {
                    signal: AbortSignal.timeout(5000),
                })
                if (!resp.ok) return null
                const data = await resp.json()
                return typeof data.size === 'number' ? data.size * 1024 : null
            }
            // GitLab/Bitbucket: size not reliably available without auth
            return null
        } catch {
            return null
        }
    }

    const formatGb = (bytes: number): string => (bytes / 1024 ** 3).toFixed(1)

    const startAnalysis = async (repoInput: string, force = false) => {
        // Cancel any running analysis
        cancel()
        resetState()
        lastRepoInput = repoInput
        const generation = ++analysisGeneration

        try {
            const parsed = parseRepoUrl(repoInput)
            suppressedRepo = parsed.url // Prevent the URL-watching effect from re-triggering
            updateUrl(repoInput)
            saveVisit(parsed.url)

            // Fetch repo size for display (fire-and-forget, non-blocking).
            // Guarded by generation to avoid setting size for the wrong repo.
            void fetchRepoSizeBytes(parsed.host, parsed.owner, parsed.repo).then((size) => {
                if (generation === analysisGeneration) repoSizeBytes = size
            })

            // Check local cache first
            const cached = await getResult(parsed.url)
            if (generation !== analysisGeneration) return
            if (cached) {
                cachedResult = cached
                result = cached
                repoSizeBytes = cached.repoSizeBytes ?? null
                phase = 'done'
                trackEvent('cache-hit', { repo: repoLabel(parsed.url), source: 'local' })
                void checkForNewCommits(cached, generation)
                return
            }

            // Check shared server cache on local miss
            const serverEntry = await fetchServerResult(parsed.url)
            if (generation !== analysisGeneration) return
            if (serverEntry) {
                cachedResult = serverEntry.result
                result = serverEntry.result
                repoSizeBytes = serverEntry.result.repoSizeBytes ?? null
                fromServerCache = true
                phase = 'done'
                trackEvent('cache-hit', { repo: repoLabel(parsed.url), source: 'shared' })
                void saveResult(serverEntry.result)
                return
            }

            // Pre-clone size gate (GitHub only, skipped on force or API failure)
            if (!force) {
                const sizeBytes = await fetchRepoSizeBytes(parsed.host, parsed.owner, parsed.repo)
                if (generation !== analysisGeneration) return
                if (sizeBytes !== null && sizeBytes > sizeGateThresholdBytes) {
                    sizeGateBytes = sizeBytes
                    trackEvent('size-gate', { repo: repoLabel(parsed.url) })
                    return
                }
            }

            // Wait for any previous worker's HTTP cleanup before opening new connections
            if (cancelCleanup) {
                await cancelCleanup
                cancelCleanup = undefined
            }
            if (generation !== analysisGeneration) return

            phase = 'cloning'
            startTimer('clone')

            analyzer = createAnalyzer()
            trackRunStart(parsed.url, 'fresh')

            // Move focus to progress area for screen readers
            requestAnimationFrame(() => {
                progressAreaEl?.focus()
            })

            await analyzer.analyze(repoInput, corsProxy, tokenForHost(parsed.host), handleProgress)
        } catch (e) {
            if (generation !== analysisGeneration) return
            stopTimer()
            if (phase !== 'error') {
                phase = 'error'
                errorMessage = e instanceof Error ? e.message : 'Analysis failed'
                errorKind = 'unknown'
                trackRunError('unknown')
            }
        }
    }

    const forceAnalysis = () => {
        void startAnalysis(lastRepoInput, true)
    }

    const dismissSizeGate = () => {
        sizeGateBytes = 0
        updateUrl('')
        requestAnimationFrame(() => repoInputEl?.focus())
    }

    let cancelCleanup: Promise<void> | undefined

    const cancel = () => {
        stopTimer()
        if (analyzer) {
            cancelCleanup = cancelAndTerminate(analyzer)
            analyzer = undefined
        }
        phase = 'idle'
    }

    /** User-facing cancel: also resets URL so stale repo path doesn't linger. */
    const handleUserCancel = () => {
        trackEvent('analysis-cancel', { repo: repoLabel(lastRepoInput) })
        cancel()
        updateUrl('')
    }

    const retry = () => {
        if (lastRepoInput) {
            startAnalysis(lastRepoInput)
        }
    }

    /**
     * Bring `base` up to the remote's HEAD while its chart stays visible. The worker fetches into the persisted clone
     * (or clones when this device has none) and recounts only the days new commits affect.
     */
    const startRollOn = async (base: AnalysisResult, silent: boolean) => {
        const isBusy = () => phase === 'cloning' || phase === 'processing'
        if (isBusy()) return
        const generation = analysisGeneration
        if (cancelCleanup) {
            await cancelCleanup
            cancelCleanup = undefined
        }
        if (generation !== analysisGeneration || isBusy()) return
        // A finished full analysis leaves its idle worker around; replace it
        if (analyzer) {
            analyzer.terminate()
            analyzer = undefined
        }

        rollingOn = true
        rollOnSilent = silent
        phase = 'cloning'
        startTimer('clone')
        const handle = createAnalyzer()
        analyzer = handle
        trackRunStart(base.repoUrl, silent ? 'auto-roll-on' : 'refresh')
        try {
            const host = parseRepoUrl(base.repoUrl).host
            await handle.analyzeIncremental(
                base.repoUrl,
                corsProxy,
                tokenForHost(host),
                $state.snapshot(base),
                handleProgress,
            )
        } catch (e) {
            if (generation !== analysisGeneration) return
            stopTimer()
            // handleProgress may have already reported (and tracked) a classified error
            if (silent) {
                phase = 'done'
            } else if ((phase as Phase) !== 'error') {
                trackRunError('unknown')
                phase = 'error'
                errorMessage = e instanceof Error ? e.message : 'Refresh failed'
                errorKind = 'unknown'
            }
        } finally {
            if (generation === analysisGeneration) rollingOn = false
            if (analyzer === handle) {
                analyzer = undefined
                handle.terminate()
            }
        }
    }

    /** The remote branch's HEAD OID, or undefined when the check fails. One cheap `listServerRefs` request. */
    const fetchRemoteHead = async (shown: AnalysisResult): Promise<string | undefined> => {
        const checker = createAnalyzer()
        try {
            const host = parseRepoUrl(shown.repoUrl).host
            return await checker.getRemoteHead(shown.repoUrl, corsProxy, tokenForHost(host), shown.defaultBranch)
        } catch {
            return undefined
        } finally {
            checker.terminate()
        }
    }

    /**
     * Bring the shown result up to `remoteHead` the cheapest way: adopt a shared result that another device already
     * brought there, else roll on locally from the fresher of (shown, shared).
     */
    const refreshFromBestSource = async (
        shown: AnalysisResult,
        remoteHead: string | undefined,
        silent: boolean,
        generation: number,
    ) => {
        const serverEntry = await fetchServerResult(shown.repoUrl)
        if (generation !== analysisGeneration) return
        const server = serverEntry?.result
        const plan = pickRefreshPlan({ local: shown, server, remoteHead, engineVersion: countingEngineVersion })
        if (plan === 'adopt-server' && server) {
            result = server
            cachedResult = server
            repoSizeBytes = server.repoSizeBytes ?? repoSizeBytes
            fromServerCache = true
            void saveResult(server)
            trackEvent('shared-adopt', { repo: repoLabel(server.repoUrl) })
        } else if (plan === 'up-to-date') {
            if (silent) return
            // Nothing new: record that the shown result was confirmed current just now
            const confirmed = { ...$state.snapshot(shown), analyzedAt: new Date().toISOString() }
            result = confirmed
            cachedResult = confirmed
            void saveResult(confirmed)
        } else {
            await startRollOn(plan === 'roll-on-from-server' && server ? server : shown, silent)
        }
    }

    /** On a local cache hit, ask the remote for its HEAD and bring the result up to date when it moved. */
    const checkForNewCommits = async (cached: AnalysisResult, generation: number) => {
        try {
            const remoteHead = await fetchRemoteHead(cached)
            if (generation !== analysisGeneration || !remoteHead || remoteHead === cached.headCommit) return
            await refreshFromBestSource(cached, remoteHead, true, generation)
        } catch {
            // Best-effort: the cached result stays on screen
        }
    }

    /** Stop a roll-on and keep showing the result it started from. */
    const cancelRollOn = () => {
        trackEvent('analysis-cancel', { repo: repoLabel(result?.repoUrl ?? lastRepoInput) })
        analysisGeneration++
        cancel()
        rollingOn = false
        phase = 'done'
    }

    const refresh = async () => {
        if (!result || refreshChecking) return
        const shown = result
        const generation = analysisGeneration
        refreshChecking = true
        try {
            const remoteHead = await fetchRemoteHead(shown)
            if (generation !== analysisGeneration) return
            await refreshFromBestSource(shown, remoteHead, false, generation)
        } finally {
            refreshChecking = false
        }
    }

    const copyShareLink = async () => {
        await navigator.clipboard.writeText(window.location.href)
        shareCopied = true
        setTimeout(() => (shareCopied = false), 2000)
    }

    /** Whether the error kind supports a retry button */
    const retryable = $derived(
        errorKind === 'cors-proxy-down' ||
            errorKind === 'network-lost' ||
            errorKind === 'indexeddb-full' ||
            errorKind === 'unknown',
    )

    const displayDays = $derived(result?.days ?? streamingDays)
    const displayLanguages = $derived(result?.detectedLanguages ?? streamingLanguages)
    const isStreaming = $derived(phase === 'processing' && !result)
    let chartHighlightDate = $state<string | null>(null)

    /** Only days with actual commits (excludes gap-filled carry-forward days) */
    const commitDays = $derived(displayDays.filter((d) => d.comments.length === 0 || d.comments[0] !== '-'))
    const totalCommitCount = $derived(commitDays.reduce((sum, d) => sum + d.comments.length, 0))

    const displayRepoSlug = $derived.by(() => {
        const input = result?.repoUrl ?? lastRepoInput
        if (!input) return ''
        try {
            const parsed = parseRepoUrl(input)
            return `${parsed.owner}/${parsed.repo}`
        } catch {
            return ''
        }
    })

    const dismissSizeWarning = () => {
        showSizeWarning = false
    }

    /** Relative date label: "today", "yesterday", "3 days ago", "2 weeks ago", etc. */
    const relativeDate = (iso: string): string => {
        const then = new Date(iso.slice(0, 10) + 'T00:00:00')
        const now = new Date()
        const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
        const diffMs = today.getTime() - then.getTime()
        const diffDays = Math.round(diffMs / (1000 * 60 * 60 * 24))

        if (diffDays <= 0) return 'today'
        if (diffDays === 1) return 'yesterday'
        if (diffDays < 14) return `${diffDays} days ago`
        const weeks = Math.round(diffDays / 7)
        if (weeks < 8) return `${weeks} weeks ago`
        const months = Math.round(diffDays / 30)
        if (months < 12) return `${months} months ago`
        const years = Math.round(diffDays / 365)
        return `${years} ${years === 1 ? 'year' : 'years'} ago`
    }
</script>

<svelte:head>
    <title>git strata -- stratigraphy for your code</title>
</svelte:head>

<div class="space-y-8 sm:space-y-10">
    <!-- Hero section -->
    <div class="relative py-4 text-center sm:py-6">
        <div class="strata-hero-lines"></div>
        <div class="relative">
            <TigGitLogo />
            <p
                class="mx-auto mt-4 max-w-lg text-sm leading-relaxed text-foreground-secondary sm:text-base"
                style="font-family: var(--font-sans);"
            >
                Visualize how any public git repo grew over time, broken down by language. Runs in your browser.
            </p>
        </div>
    </div>

    <!-- Input -->
    <div class="mx-auto max-w-2xl">
        <RepoInput
            bind:this={repoInputEl}
            onsubmit={startAnalysis}
            disabled={phase === 'cloning' || phase === 'processing'}
            initialValue={initialRepo}
        />
    </div>

    <!-- Error -->
    {#if phase === 'error'}
        <div class="strata-card strata-fade-in mx-auto max-w-2xl border-error p-4" role="alert">
            <div class="flex items-start gap-3">
                <svg
                    width="18"
                    height="18"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="var(--color-error)"
                    stroke-width="2"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    class="mt-1 shrink-0"
                    aria-hidden="true"
                >
                    <circle cx="12" cy="12" r="10" />
                    <line x1="15" y1="9" x2="9" y2="15" />
                    <line x1="9" y1="9" x2="15" y2="15" />
                </svg>
                <div class="min-w-0 flex-1">
                    <p class="text-sm text-error">{errorMessage}</p>
                    {#if errorKind === 'auth-required'}
                        <div class="mt-3 border-t border-border pt-3">
                            <GithubKeyForm onsaved={() => startAnalysis(lastRepoInput, true)} />
                        </div>
                    {/if}
                    <div class="mt-3 flex items-center gap-3">
                        {#if retryable}
                            <button onclick={retry} class="btn-primary text-sm">
                                {errorKind === 'network-lost' ? 'Retry (resumes)' : 'Retry'}
                            </button>
                        {/if}
                        {#if errorKind === 'indexeddb-full' && hasCachedRepos}
                            <button
                                onclick={() => {
                                    const el = document.getElementById('cache-manager')
                                    if (el) {
                                        el.scrollIntoView({ behavior: 'smooth' })
                                    }
                                }}
                                class="btn-ghost text-sm"
                            >
                                Manage cache
                            </button>
                        {/if}
                        <button onclick={dismissToInput} class="btn-link text-sm">
                            {retryable ? 'Cancel' : 'Try another repo'}
                        </button>
                    </div>
                </div>
            </div>
        </div>
    {/if}

    <!-- Size gate -->
    {#if sizeGateBytes > 0 && phase === 'idle'}
        <div class="strata-card strata-fade-in mx-auto max-w-2xl border-warning p-4">
            <div class="flex items-start gap-3">
                <svg
                    width="18"
                    height="18"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="var(--color-warning)"
                    stroke-width="2"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    class="mt-1 shrink-0"
                    aria-hidden="true"
                >
                    <path
                        d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"
                    />
                    <line x1="12" y1="9" x2="12" y2="13" />
                    <line x1="12" y1="17" x2="12.01" y2="17" />
                </svg>
                <div class="min-w-0 flex-1">
                    <p class="text-sm text-foreground">
                        This repo is ~{formatGb(sizeGateBytes)} GB. You probably don't want to load that in your browser.
                        But if you insist, it'll probably work &mdash; it'll just take a looong time and a few gigs of RAM.
                    </p>
                    <div class="mt-3 flex items-center gap-3">
                        <button onclick={forceAnalysis} class="btn-primary text-sm"> Load anyway </button>
                        <button onclick={dismissSizeGate} class="btn-link text-sm"> Try another repo </button>
                    </div>
                </div>
            </div>
        </div>
    {/if}

    <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
    <!-- Focus management: this live region receives programmatic focus (via requestAnimationFrame)
	     when analysis starts, so screen readers announce updates. tabindex={-1} allows programmatic
	     focus without adding to tab order. WCAG 4.1.3 compliant. -->
    <div
        bind:this={progressAreaEl}
        tabindex={-1}
        class="focus-visible:outline-none focus-visible:shadow-none"
        role="status"
        aria-live="polite"
        aria-atomic="false"
    >
        <!-- Pipeline progress -->
        {#if phase === 'cloning' || phase === 'processing'}
            <div class="mx-auto max-w-2xl strata-fade-in relative z-20">
                <PipelineProgress
                    repoSlug={displayRepoSlug}
                    {phase}
                    {clonePhase}
                    {cloneLoaded}
                    {cloneTotal}
                    cloneElapsedMs={cloneElapsed}
                    {processCurrent}
                    {processTotal}
                    {processDate}
                    processElapsedMs={processElapsed}
                    {repoSizeBytes}
                    oncancel={rollingOn ? cancelRollOn : handleUserCancel}
                />
            </div>
        {/if}

        <!-- Size warning -->
        {#if showSizeWarning && phase === 'cloning'}
            <div class="strata-card strata-fade-in mx-auto max-w-2xl border-warning p-4 mt-4" role="alert">
                <div class="flex items-start gap-3">
                    <svg
                        width="18"
                        height="18"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="var(--color-warning)"
                        stroke-width="2"
                        stroke-linecap="round"
                        stroke-linejoin="round"
                        class="mt-1 shrink-0"
                        aria-hidden="true"
                    >
                        <path
                            d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"
                        />
                        <line x1="12" y1="9" x2="12" y2="13" />
                        <line x1="12" y1="17" x2="12.01" y2="17" />
                    </svg>
                    <div class="min-w-0 flex-1">
                        <p class="text-sm text-foreground">
                            This repository is large (~{formatBytes(sizeWarningBytes)}). Downloading may take a while
                            and use significant storage.
                        </p>
                        <div class="mt-3 flex items-center gap-3">
                            <button onclick={dismissSizeWarning} class="btn-primary text-sm"> Continue </button>
                            <button onclick={handleUserCancel} class="btn-link text-sm"> Cancel </button>
                        </div>
                    </div>
                </div>
            </div>
        {/if}
    </div>

    <!-- Results -->
    {#if displayDays.length > 0}
        <div class="space-y-8">
            {#if displayRepoSlug}
                <h2
                    class="strata-fade-in text-center text-sm text-foreground-tertiary"
                    style="font-family: var(--font-mono); font-weight: 400; letter-spacing: 0.02em;"
                >
                    <span class="text-accent">{displayRepoSlug}</span>
                </h2>
            {/if}

            <!-- Cached badge + refresh + share -->
            {#if result}
                <div class="flex flex-wrap items-center justify-center gap-3 strata-fade-in">
                    {#if cachedResult}
                        <span class="strata-badge">
                            <svg
                                width="12"
                                height="12"
                                viewBox="0 0 24 24"
                                fill="none"
                                stroke="currentColor"
                                stroke-width="2"
                                stroke-linecap="round"
                                stroke-linejoin="round"
                                aria-hidden="true"
                            >
                                <circle cx="12" cy="12" r="10" />
                                <polyline points="12 6 12 12 16 14" />
                            </svg>
                            {fromServerCache ? 'Shared result' : 'Last analyzed'}: {cachedResult.analyzedAt.slice(
                                0,
                                10,
                            )} ({relativeDate(cachedResult.analyzedAt)})
                        </span>
                        {#if !rollingOn}
                            <button
                                onclick={refresh}
                                disabled={refreshChecking}
                                aria-label="Refresh analysis with latest commits"
                                class="btn-link"
                            >
                                Refresh
                            </button>
                        {/if}
                    {/if}
                    <div class="flex items-center gap-3">
                        <button
                            onclick={copyShareLink}
                            aria-label={shareCopied
                                ? 'Repository link copied to clipboard'
                                : 'Copy repository link to clipboard'}
                            class="btn-ghost"
                        >
                            <svg
                                width="14"
                                height="14"
                                viewBox="0 0 24 24"
                                fill="none"
                                stroke="currentColor"
                                stroke-width="2"
                                stroke-linecap="round"
                                stroke-linejoin="round"
                                aria-hidden="true"
                            >
                                <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
                                <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
                            </svg>
                            {shareCopied ? 'Copied!' : 'Copy link'}
                        </button>
                        <!-- eslint-disable svelte/no-navigation-without-resolve -- external URL, not a SvelteKit route -->
                        <a
                            href={result.repoUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            class="btn-ghost"
                            aria-label="Open repository on {forgeName(result.repoUrl)}"
                        >
                            <svg
                                width="14"
                                height="14"
                                viewBox="0 0 24 24"
                                fill="none"
                                stroke="currentColor"
                                stroke-width="2"
                                stroke-linecap="round"
                                stroke-linejoin="round"
                                aria-hidden="true"
                            >
                                <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
                                <polyline points="15 3 21 3 21 9" />
                                <line x1="10" y1="14" x2="21" y2="3" />
                            </svg>
                            Open on {forgeName(result.repoUrl)}
                        </a>
                        <!-- eslint-enable svelte/no-navigation-without-resolve -->
                    </div>
                </div>
            {/if}

            <!-- Summary stats -->
            <ResultsSummary
                days={displayDays}
                detectedLanguages={displayLanguages}
                {repoSizeBytes}
                onHighlightDate={(d) => (chartHighlightDate = d)}
            />

            <!-- Chart -->
            <ResultsChart
                days={displayDays}
                detectedLanguages={displayLanguages}
                live={isStreaming}
                highlightDate={chartHighlightDate}
            />

            <!-- Data table (collapsible, collapsed by default) -->
            {#if result}
                <details class="group">
                    <summary
                        class="cursor-pointer select-none py-2 text-sm text-foreground-secondary hover:text-foreground transition-colors"
                        style="font-family: var(--font-mono); font-size: 0.875rem; letter-spacing: 0.02em; transition-duration: var(--duration-fast);"
                    >
                        Data table ({commitDays.length}
                        {commitDays.length === 1 ? 'day' : 'days'}, data from {totalCommitCount}
                        {totalCommitCount === 1 ? 'commit' : 'commits'})
                    </summary>
                    <div class="mt-4">
                        <ResultsTable days={commitDays} repoUrl={result?.repoUrl} />
                    </div>
                </details>
            {/if}
        </div>
    {/if}
</div>
