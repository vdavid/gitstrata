<script lang="ts">
    import { browser } from '$app/env'
    import {
        computeLanguageBands,
        computePeakShares,
        getLanguageActivity,
        getLanguageName as langName,
        sumLanguageLines,
    } from '#lib/language-bands.js'
    import { unrecognizedLanguageId } from '#lib/languages.js'
    import type { DayStats } from '#lib/types.js'
    import type { Chart as ChartType, ChartConfiguration, ChartDataset } from 'chart.js'
    import { areaLabelsPlugin } from './chart-area-labels-plugin'
    import { crosshairPlugin } from './chart-crosshair-plugin'
    import { eraMarkersPlugin } from './chart-era-markers-plugin'
    import { getEraMarkersBetween } from './era-markers'
    import OtherBreakdown from './OtherBreakdown.svelte'

    interface Props {
        days: DayStats[]
        /** Language ids sorted by final-day line count desc */
        detectedLanguages: string[]
        /** Whether data is still streaming in */
        live?: boolean
        /** When set, the chart highlights this date (crosshair + strip data) */
        highlightDate?: string | null
    }

    let { days, detectedLanguages, live = false, highlightDate = null }: Props = $props()

    const bands = $derived(computeLanguageBands(days))
    const peakShares = $derived(computePeakShares(days))

    type PrimaryTab = 'languages' | 'contributors'
    type LanguageSubMode = 'all' | 'prod-vs-test' | 'languages-only'
    type ContributorSubMode = 'all-contributors' | 'top-10'

    let primaryTab = $state<PrimaryTab>('languages')
    let languageSubMode = $state<LanguageSubMode>('all')
    let contributorSubMode = $state<ContributorSubMode>('all-contributors')
    let velocityEnabled = $state(false)
    let patternFills = $state(false)
    let showEraMarkers = $state(browser ? localStorage.getItem('gitstrata-era-markers') !== 'false' : true)

    const hasContributorData = $derived(days.length > 0 && days[days.length - 1].contributors !== undefined)

    $effect(() => {
        if (browser) localStorage.setItem('gitstrata-era-markers', String(showEraMarkers))
    })

    let canvasEl: HTMLCanvasElement | undefined = $state()
    let chart: ChartType | undefined = $state()
    let chartReady = $state(false)

    // --- Detail strip (replaces floating tooltip) ---
    interface StripItem {
        label: string
        value: number
        color: string
        pct: number
    }
    let hoverStripItems = $state<StripItem[]>([])
    let hoverStripDate = $state('')
    let hoverStripTotal = $state(0)
    let isHovering = $state(false)
    let hoverIndex = $state(0)
    let stripHeight = $state(0)
    /** Kept while hovering, so a day with shorter numbers doesn't pull the chart up */
    let idleStripHeight = $state(0)
    $effect(() => {
        if (!isHovering) idleStripHeight = stripHeight
    })
    let idleStripItems = $state<StripItem[]>([])
    let idleStripDate = $state('')
    let idleStripTotal = $state(0)

    /** Format a number with thin-space thousands separator */
    const formatStripNumber = (n: number): string => n.toLocaleString('en').replace(/,/g, '\u2009')

    /** Format a delta value with sign prefix */
    const formatDelta = (n: number): string => {
        const rounded = Math.round(n)
        const formatted = formatStripNumber(Math.abs(rounded))
        if (rounded > 0) return `+${formatted}`
        if (rounded < 0) return `\u2212${formatted}`
        return formatted
    }

    /** Abbreviate dataset labels for mobile (shorten prod/test suffix) */
    const abbreviateLabel = (label: string): string =>
        label.replace(/\s*\(prod\)$/, ' (p)').replace(/\s*\(test\)$/, ' (t)')

    const computeStripFromDatasets = (datasets: ChartDataset<'line'>[], dataIndex: number) => {
        const items: StripItem[] = []
        let total = 0
        for (const ds of datasets) {
            const raw = ds.data[dataIndex]
            const val = typeof raw === 'number' ? raw : 0
            total += val
            items.push({
                label: ds.label ?? '',
                value: val,
                color: typeof ds.borderColor === 'string' ? ds.borderColor : '',
                pct: 0,
            })
        }
        for (const item of items) {
            item.pct = total > 0 ? Math.round((item.value / total) * 100) : 0
        }
        return { items, total }
    }

    const activeStrip = $derived.by(() => {
        if (isHovering && hoverStripItems.length > 0) {
            return { items: hoverStripItems, total: hoverStripTotal, date: hoverStripDate, hovering: true }
        }
        if (idleStripItems.length > 0) {
            return { items: idleStripItems, total: idleStripTotal, date: idleStripDate, hovering: false }
        }
        return null
    })

    const handleExternalTooltip = (context: {
        tooltip: {
            opacity: number
            title?: string[]
            dataPoints: { dataset: ChartDataset<'line'>; dataIndex: number }[]
        }
    }) => {
        const { tooltip } = context
        if (tooltip.opacity === 0) {
            isHovering = false
            return
        }
        isHovering = true
        hoverStripDate = tooltip.title?.[0] ?? ''
        hoverIndex = tooltip.dataPoints[0]?.dataIndex ?? hoverIndex

        const items: StripItem[] = []
        let total = 0
        for (const dp of tooltip.dataPoints) {
            const raw = dp.dataset.data[dp.dataIndex]
            const val = typeof raw === 'number' ? raw : 0
            total += val
            items.push({
                label: dp.dataset.label ?? '',
                value: val,
                color: typeof dp.dataset.borderColor === 'string' ? dp.dataset.borderColor : '',
                pct: 0,
            })
        }
        for (const item of items) {
            item.pct = total > 0 ? Math.round((item.value / total) * 100) : 0
        }
        hoverStripItems = items
        hoverStripTotal = total
    }

    let cardEl: HTMLDivElement | undefined = $state()

    const setCrosshair = (x: number | undefined) => {
        if (!chart) return
        ;(chart as unknown as Record<string, unknown>).__crosshairX = x
        chart.draw()
    }

    /** The day's position on the time axis. The scale parses dates as local time, so `new Date` would be off by hours. */
    const getDayTime = (chartInstance: ChartType, day: DayStats): number =>
        Number(chartInstance.scales.x.parse(day.date))

    /** Point the crosshair, the strip, and the "Other" breakdown at one day */
    const selectDay = (index: number) => {
        if (!chart) return
        const day = days[index]
        const { items, total } = computeStripFromDatasets(chart.data.datasets as ChartDataset<'line'>[], index)
        hoverStripItems = items
        hoverStripDate = day.date
        hoverStripTotal = total
        hoverIndex = index
        isHovering = true
        setCrosshair(chart.scales.x.getPixelForValue(getDayTime(chart, day)))
    }

    const clearSelection = () => {
        isHovering = false
        setCrosshair(undefined)
    }

    const activeIndex = $derived(isHovering && hoverIndex < days.length ? hoverIndex : days.length - 1)

    /** Arrow keys move along the days, staying inside the zoomed range */
    const handlePlotKeyDown = (event: KeyboardEvent) => {
        if (!chart || days.length === 0) return
        if (event.key === 'Escape') {
            clearSelection()
            return
        }
        const currentChart = chart
        const { min, max } = currentChart.scales.x
        const isInView = (day: DayStats) => {
            const time = getDayTime(currentChart, day)
            return time >= min && time <= max
        }
        const first = days.findIndex(isInView)
        const last = days.findLastIndex(isInView)
        if (first === -1) return
        const keyToIndexMap: Record<string, number> = {
            ArrowLeft: activeIndex - 1,
            ArrowDown: activeIndex - 1,
            ArrowRight: activeIndex + 1,
            ArrowUp: activeIndex + 1,
            PageDown: activeIndex - 30,
            PageUp: activeIndex + 30,
            Home: first,
            End: last,
        }
        const target = keyToIndexMap[event.key]
        if (target === undefined || event.ctrlKey || event.metaKey || event.altKey) return
        event.preventDefault()
        selectDay(Math.min(last, Math.max(first, target)))
    }

    // A tapped day stays selected, so there's time to read the breakdown. Tapping the page outside the chart clears it.
    $effect(() => {
        const handlePointerDown = (event: PointerEvent) => {
            if (event.pointerType !== 'touch' || !isHovering) return
            if (!cardEl?.contains(event.target as Node)) clearSelection()
        }
        document.addEventListener('pointerdown', handlePointerDown)
        return () => document.removeEventListener('pointerdown', handlePointerDown)
    })

    const otherMeasure = $derived(velocityEnabled ? 'activity' : 'lines')
    const showOtherBreakdown = $derived(
        days.length > 0 &&
            primaryTab === 'languages' &&
            languageSubMode !== 'prod-vs-test' &&
            bands.rest.length > 0 &&
            (!velocityEnabled || days[0].languageAdded !== undefined),
    )

    // Track theme so the chart re-reads CSS variables on light/dark switch
    let isDark = $state(browser && document.documentElement.classList.contains('dark'))
    $effect(() => {
        if (!browser) return
        const observer = new MutationObserver(() => {
            isDark = document.documentElement.classList.contains('dark')
        })
        observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
        return () => observer.disconnect()
    })

    let isNarrow = $state(false)
    $effect(() => {
        const query = matchMedia('(max-width: 639px)')
        const update = () => (isNarrow = query.matches)
        update()
        query.addEventListener('change', update)
        return () => query.removeEventListener('change', update)
    })

    // Dynamic import to avoid SSR issues with hammerjs
    let ChartConstructor: typeof ChartType | undefined = $state()

    $effect(() => {
        if (browser && !ChartConstructor) {
            loadChart()
        }
    })

    const loadChart = async () => {
        const [chartModule, adapterModule, zoomModule] = await Promise.all([
            import('chart.js'),
            import('chartjs-adapter-date-fns'),
            import('chartjs-plugin-zoom'),
        ])
        void adapterModule // side-effect import

        const { Chart, LineController, LineElement, PointElement, Filler, LinearScale, TimeScale, Tooltip, Legend } =
            chartModule

        Chart.register(
            LineController,
            LineElement,
            PointElement,
            Filler,
            LinearScale,
            TimeScale,
            Tooltip,
            Legend,
            zoomModule.default,
            crosshairPlugin,
            areaLabelsPlugin,
            eraMarkersPlugin,
        )

        ChartConstructor = Chart
        chartReady = true
    }

    /** Read a CSS custom property from :root */
    const getCssVar = (name: string): string => {
        return getComputedStyle(document.documentElement).getPropertyValue(name).trim()
    }

    const getChartColor = (index: number): string => getCssVar(`--chart-${index + 1}`)
    const getChartTint = (index: number): string => getCssVar(`--chart-${index + 1}-tint`)

    /** Whether to split off a test layer: the language is >= 5% of the chart, and its tests >= 10% of the language */
    const shouldSplitTestLayer = (daysList: DayStats[], langId: string): boolean => {
        if (daysList.length === 0 || (peakShares.get(langId) ?? 0) < 0.05) return false
        const last = daysList[daysList.length - 1]
        const lc = last.languages[langId]
        if (!lc || lc.prod === undefined || lc.test === undefined) return false
        return lc.total > 0 && lc.test / lc.total >= 0.1
    }

    const maxChartColors = 12

    type PatternStyle = 'diagonal' | 'dots' | 'crosshatch' | 'horizontal' | 'vertical' | 'zigzag'
    const patternStyles: PatternStyle[] = ['diagonal', 'dots', 'crosshatch', 'horizontal', 'vertical', 'zigzag']

    /** Create a canvas pattern with a given style and color */
    const createPattern = (color: string, style: PatternStyle): CanvasPattern | string => {
        const size = 10
        const canvas = document.createElement('canvas')
        canvas.width = size
        canvas.height = size
        const ctx = canvas.getContext('2d')
        if (!ctx) return color

        // Fill background with semi-transparent color
        ctx.fillStyle = color
        ctx.fillRect(0, 0, size, size)

        // Draw pattern overlay in a darker version
        ctx.strokeStyle = getCssVar('--color-foreground')
        ctx.globalAlpha = 0.3
        ctx.lineWidth = 1.5

        switch (style) {
            case 'diagonal':
                ctx.beginPath()
                ctx.moveTo(0, size)
                ctx.lineTo(size, 0)
                ctx.stroke()
                ctx.beginPath()
                ctx.moveTo(-size / 2, size / 2)
                ctx.lineTo(size / 2, -size / 2)
                ctx.stroke()
                ctx.beginPath()
                ctx.moveTo(size / 2, size + size / 2)
                ctx.lineTo(size + size / 2, size / 2)
                ctx.stroke()
                break
            case 'dots':
                ctx.beginPath()
                ctx.arc(size / 2, size / 2, 2, 0, Math.PI * 2)
                ctx.fillStyle = getCssVar('--color-foreground')
                ctx.globalAlpha = 0.3
                ctx.fill()
                break
            case 'crosshatch':
                ctx.beginPath()
                ctx.moveTo(0, size)
                ctx.lineTo(size, 0)
                ctx.moveTo(0, 0)
                ctx.lineTo(size, size)
                ctx.stroke()
                break
            case 'horizontal':
                ctx.beginPath()
                ctx.moveTo(0, size / 2)
                ctx.lineTo(size, size / 2)
                ctx.stroke()
                break
            case 'vertical':
                ctx.beginPath()
                ctx.moveTo(size / 2, 0)
                ctx.lineTo(size / 2, size)
                ctx.stroke()
                break
            case 'zigzag':
                ctx.beginPath()
                ctx.moveTo(0, size * 0.75)
                ctx.lineTo(size / 2, size * 0.25)
                ctx.lineTo(size, size * 0.75)
                ctx.stroke()
                break
        }

        const pattern = canvasEl?.getContext('2d')?.createPattern(canvas, 'repeat')
        return pattern ?? color
    }

    /** Get background for a dataset: pattern if enabled, solid color otherwise */
    const getBackground = (color: string, index: number): string | CanvasPattern => {
        if (!patternFills) return color
        const style = patternStyles[index % patternStyles.length]
        return createPattern(color, style)
    }

    const buildDatasets = (
        daysList: DayStats[],
        shown: string[],
        rest: string[],
        mode: LanguageSubMode,
    ): ChartDataset<'line'>[] => {
        const datasets: ChartDataset<'line'>[] = []
        let dsIndex = 0

        if (mode === 'prod-vs-test') {
            const prodData = daysList.map((d) => {
                let prod = 0
                for (const lc of Object.values(d.languages)) {
                    prod += lc.prod ?? lc.total
                }
                return prod
            })
            const testData = daysList.map((d) => {
                let test = 0
                for (const lc of Object.values(d.languages)) {
                    test += lc.test ?? 0
                }
                return test
            })

            datasets.push({
                label: 'Production',
                data: prodData,
                backgroundColor: getBackground(getChartColor(0) + '80', dsIndex++),
                borderColor: getChartColor(0),
                borderWidth: 1.5,
                fill: 'origin',
                tension: 0.3,
                pointRadius: 0,
                pointHitRadius: 6,
            })
            datasets.push({
                label: 'Test',
                data: testData,
                backgroundColor: getBackground(getChartTint(0) + '80', dsIndex++),
                borderColor: getChartTint(0),
                borderWidth: 1.5,
                fill: '-1',
                tension: 0.3,
                pointRadius: 0,
                pointHitRadius: 6,
            })
            return datasets
        }

        shown.forEach((langId, i) => {
            const colorIdx = i % maxChartColors
            const splitTest = mode === 'all' && shouldSplitTestLayer(daysList, langId)

            if (splitTest) {
                const prodData = daysList.map((d) => {
                    const lc = d.languages[langId]
                    return lc?.prod ?? lc?.total ?? 0
                })
                datasets.push({
                    label: `${langName(langId)} (prod)`,
                    data: prodData,
                    backgroundColor: getBackground(getChartColor(colorIdx) + '80', dsIndex++),
                    borderColor: getChartColor(colorIdx),
                    borderWidth: 1.5,
                    fill: datasets.length === 0 ? 'origin' : '-1',
                    tension: 0.3,
                    pointRadius: 0,
                    pointHitRadius: 6,
                })
                const testData = daysList.map((d) => {
                    const lc = d.languages[langId]
                    return lc?.test ?? 0
                })
                datasets.push({
                    label: `${langName(langId)} (test)`,
                    data: testData,
                    backgroundColor: getBackground(getChartTint(colorIdx) + '80', dsIndex++),
                    borderColor: getChartTint(colorIdx),
                    borderWidth: 1.5,
                    fill: datasets.length === 0 ? 'origin' : '-1',
                    tension: 0.3,
                    pointRadius: 0,
                    pointHitRadius: 6,
                })
            } else {
                const totalData = daysList.map((d) => {
                    const lc = d.languages[langId]
                    return lc?.total ?? 0
                })
                datasets.push({
                    label: langName(langId),
                    data: totalData,
                    backgroundColor: getBackground(getChartColor(colorIdx) + '80', dsIndex++),
                    borderColor: getChartColor(colorIdx),
                    borderWidth: 1.5,
                    fill: datasets.length === 0 ? 'origin' : '-1',
                    tension: 0.3,
                    pointRadius: 0,
                    pointHitRadius: 6,
                })
            }
        })

        if (rest.length > 0) {
            const otherData = daysList.map((d) => sumLanguageLines(d, rest))
            datasets.push({
                label: 'Other',
                data: otherData,
                backgroundColor: getBackground(getCssVar('--chart-other') + '80', dsIndex),
                borderColor: getCssVar('--chart-other'),
                borderWidth: 1.5,
                fill: datasets.length === 0 ? 'origin' : '-1',
                tension: 0.3,
                pointRadius: 0,
                pointHitRadius: 6,
            })
        }

        return datasets
    }

    const buildVelocityDatasets = (
        daysList: DayStats[],
        tab: PrimaryTab,
        langSubMode: LanguageSubMode,
        contribSubMode: ContributorSubMode,
    ): ChartDataset<'line'>[] => {
        const hasColoredData = daysList[0]?.languageAdded !== undefined

        // Fallback: monochrome velocity (old cached data without per-language/contributor breakdown)
        if (!hasColoredData) {
            const rawDeltas = daysList.map((d, i) => (i === 0 ? d.total : d.total - daysList[i - 1].total))
            const accentColor = getCssVar('--color-accent')

            return [
                {
                    label: 'Daily change',
                    data: rawDeltas,
                    borderColor: accentColor,
                    backgroundColor: accentColor + '40',
                    borderWidth: 1.5,
                    fill: 'origin',
                    tension: 0.3,
                    pointRadius: 0,
                    pointHitRadius: 6,
                },
            ]
        }

        // Colored stacked velocity: languages tab
        if (tab === 'languages') {
            if (langSubMode === 'prod-vs-test') {
                // Two stacks: Production velocity and Test velocity (derived from cumulative data)
                const prodDeltas = daysList.map((d, idx) => {
                    let prod = 0
                    for (const lc of Object.values(d.languages)) prod += lc.prod ?? lc.total
                    if (idx === 0) return prod
                    let prevProd = 0
                    for (const lc of Object.values(daysList[idx - 1].languages)) prevProd += lc.prod ?? lc.total
                    return Math.abs(prod - prevProd)
                })
                const testDeltas = daysList.map((d, idx) => {
                    let test = 0
                    for (const lc of Object.values(d.languages)) test += lc.test ?? 0
                    if (idx === 0) return test
                    let prevTest = 0
                    for (const lc of Object.values(daysList[idx - 1].languages)) prevTest += lc.test ?? 0
                    return Math.abs(test - prevTest)
                })
                return [
                    {
                        label: 'Production',
                        data: prodDeltas,
                        backgroundColor: getChartColor(0) + '80',
                        borderColor: getChartColor(0),
                        borderWidth: 1.5,
                        fill: 'origin',
                        tension: 0.3,
                        pointRadius: 0,
                        pointHitRadius: 6,
                    },
                    {
                        label: 'Test',
                        data: testDeltas,
                        backgroundColor: getChartTint(0) + '80',
                        borderColor: getChartTint(0),
                        borderWidth: 1.5,
                        fill: '-1',
                        tension: 0.3,
                        pointRadius: 0,
                        pointHitRadius: 6,
                    },
                ]
            }

            // 'all' and 'languages-only' modes
            const { own: shown, rest } = bands
            const datasets: ChartDataset<'line'>[] = []

            for (let i = 0; i < shown.length; i++) {
                const langId = shown[i]
                const colorIdx = i % maxChartColors
                const splitTest = langSubMode === 'all' && shouldSplitTestLayer(daysList, langId)

                if (splitTest) {
                    // Prod velocity derived from cumulative prod data
                    const prodDeltas = daysList.map((d, idx) => {
                        const lc = d.languages[langId]
                        const prod = lc?.prod ?? lc?.total ?? 0
                        if (idx === 0) return prod
                        const prevLc = daysList[idx - 1].languages[langId]
                        const prevProd = prevLc?.prod ?? prevLc?.total ?? 0
                        return Math.abs(prod - prevProd)
                    })
                    datasets.push({
                        label: `${langName(langId)} (prod)`,
                        data: prodDeltas,
                        backgroundColor: getChartColor(colorIdx) + '80',
                        borderColor: getChartColor(colorIdx),
                        borderWidth: 1.5,
                        fill: datasets.length === 0 ? 'origin' : '-1',
                        tension: 0.3,
                        pointRadius: 0,
                        pointHitRadius: 6,
                    })
                    // Test velocity derived from cumulative test data
                    const testDeltas = daysList.map((d, idx) => {
                        const test = d.languages[langId]?.test ?? 0
                        if (idx === 0) return test
                        const prevTest = daysList[idx - 1].languages[langId]?.test ?? 0
                        return Math.abs(test - prevTest)
                    })
                    datasets.push({
                        label: `${langName(langId)} (test)`,
                        data: testDeltas,
                        backgroundColor: getChartTint(colorIdx) + '80',
                        borderColor: getChartTint(colorIdx),
                        borderWidth: 1.5,
                        fill: datasets.length === 0 ? 'origin' : '-1',
                        tension: 0.3,
                        pointRadius: 0,
                        pointHitRadius: 6,
                    })
                } else {
                    const rawActivity = daysList.map((d) => getLanguageActivity(d, langId))
                    datasets.push({
                        label: langName(langId),
                        data: rawActivity,
                        backgroundColor: getChartColor(colorIdx) + '80',
                        borderColor: getChartColor(colorIdx),
                        borderWidth: 1.5,
                        fill: datasets.length === 0 ? 'origin' : '-1',
                        tension: 0.3,
                        pointRadius: 0,
                        pointHitRadius: 6,
                    })
                }
            }

            if (rest.length > 0) {
                const rawActivity = daysList.map((d) => rest.reduce((sum, id) => sum + getLanguageActivity(d, id), 0))
                datasets.push({
                    label: 'Other',
                    data: rawActivity,
                    backgroundColor: getCssVar('--chart-other') + '80',
                    borderColor: getCssVar('--chart-other'),
                    borderWidth: 1.5,
                    fill: datasets.length === 0 ? 'origin' : '-1',
                    tension: 0.3,
                    pointRadius: 0,
                    pointHitRadius: 6,
                })
            }

            return datasets
        }

        // Colored stacked velocity: contributors tab
        const { shown, other: hasOther } = computeVisibleContributors(daysList, contribSubMode)
        const datasets: ChartDataset<'line'>[] = []

        for (let i = 0; i < shown.length; i++) {
            const author = shown[i]
            const colorIdx = i % maxChartColors
            const rawActivity = daysList.map((d) => {
                const added = d.contributorAdded?.[author] ?? 0
                const removed = d.contributorRemoved?.[author] ?? 0
                return Math.max(added, removed)
            })
            datasets.push({
                label: contributorDisplayName(author),
                data: rawActivity,
                backgroundColor: getChartColor(colorIdx) + '80',
                borderColor: getChartColor(colorIdx),
                borderWidth: 1.5,
                fill: datasets.length === 0 ? 'origin' : '-1',
                tension: 0.3,
                pointRadius: 0,
                pointHitRadius: 6,
            })
        }

        if (hasOther) {
            const shownSet = new Set(shown)
            const rawActivity = daysList.map((d) => {
                let addedSum = 0
                let removedSum = 0
                for (const [name, val] of Object.entries(d.contributorAdded ?? {})) {
                    if (!shownSet.has(name)) addedSum += val
                }
                for (const [name, val] of Object.entries(d.contributorRemoved ?? {})) {
                    if (!shownSet.has(name)) removedSum += val
                }
                return Math.max(addedSum, removedSum)
            })
            datasets.push({
                label: 'Other contributors',
                data: rawActivity,
                backgroundColor: getCssVar('--chart-other') + '80',
                borderColor: getCssVar('--chart-other'),
                borderWidth: 1.5,
                fill: datasets.length === 0 ? 'origin' : '-1',
                tension: 0.3,
                pointRadius: 0,
                pointHitRadius: 6,
            })
        }

        return datasets
    }

    const computeVisibleContributors = (
        daysList: DayStats[],
        mode: ContributorSubMode,
    ): { shown: string[]; other: boolean } => {
        if (daysList.length === 0) return { shown: [], other: false }
        const last = daysList[daysList.length - 1]
        if (!last.contributors) return { shown: [], other: false }

        const sorted = Object.entries(last.contributors).sort(([, a], [, b]) => b - a)

        if (mode === 'top-10') {
            const top = sorted.slice(0, 10).map(([name]) => name)
            return { shown: top, other: sorted.length > 10 }
        }

        // 'all-contributors': show >= 5% of total
        const totalAtEnd = last.total || 1
        const shown: string[] = []
        let hasOther = false
        for (const [name, lines] of sorted) {
            if (lines / totalAtEnd >= 0.05) shown.push(name)
            else hasOther = true
        }
        return { shown, other: hasOther }
    }

    const contributorDisplayName = (authorStr: string): string => {
        const match = authorStr.match(/^(.+?)\s*</)
        return match ? match[1] : authorStr
    }

    const buildContributorDatasets = (daysList: DayStats[], mode: ContributorSubMode): ChartDataset<'line'>[] => {
        const { shown, other: hasOther } = computeVisibleContributors(daysList, mode)
        const datasets: ChartDataset<'line'>[] = []
        let dsIndex = 0

        for (let i = 0; i < shown.length; i++) {
            const author = shown[i]
            const colorIdx = i % maxChartColors
            const data = daysList.map((d) => Math.max(0, d.contributors?.[author] ?? 0))
            datasets.push({
                label: contributorDisplayName(author),
                data,
                backgroundColor: getBackground(getChartColor(colorIdx) + '80', dsIndex++),
                borderColor: getChartColor(colorIdx),
                borderWidth: 1.5,
                fill: datasets.length === 0 ? 'origin' : '-1',
                tension: 0.3,
                pointRadius: 0,
                pointHitRadius: 6,
            })
        }

        if (hasOther) {
            const shownSet = new Set(shown)
            const otherData = daysList.map((d) => {
                if (!d.contributors) return 0
                let sum = 0
                for (const [name, lines] of Object.entries(d.contributors)) {
                    if (!shownSet.has(name)) sum += lines
                }
                return Math.max(0, sum)
            })
            datasets.push({
                label: 'Other contributors',
                data: otherData,
                backgroundColor: getBackground(getCssVar('--chart-other') + '80', dsIndex),
                borderColor: getCssVar('--chart-other'),
                borderWidth: 1.5,
                fill: datasets.length === 0 ? 'origin' : '-1',
                tension: 0.3,
                pointRadius: 0,
                pointHitRadius: 6,
            })
        }

        return datasets
    }

    /** Room for two rows of era marker labels */
    const chartTopPadding = 32

    const buildConfig = (
        daysList: DayStats[],
        datasets: ChartDataset<'line'>[],
        isVelocity: boolean,
        isStackedVelocity: boolean,
    ): ChartConfiguration<'line'> => {
        const labels = daysList.map((d) => d.date)
        const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches

        const formatVelocityTick = (v: number): string => {
            if (Math.abs(v) >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M/day`
            if (Math.abs(v) >= 1_000) return `${(v / 1_000).toFixed(0)}k/day`
            return `${v}/day`
        }

        const formatCumulativeTick = (v: number): string => {
            if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M`
            if (v >= 1_000) return `${(v / 1_000).toFixed(0)}K`
            return String(v)
        }

        return {
            type: 'line',
            data: { labels, datasets },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                layout: { padding: { top: chartTopPadding } },
                animation: reducedMotion ? false : { duration: 400 },
                interaction: {
                    mode: 'index',
                    intersect: false,
                },
                scales: {
                    x: {
                        type: 'time',
                        time: { unit: 'month', tooltipFormat: 'yyyy-MM-dd' },
                        grid: { color: getCssVar('--color-border-strong') + '55' },
                        ticks: {
                            color: getCssVar('--color-foreground-tertiary'),
                            maxTicksLimit: isNarrow ? 5 : 12,
                            font: { family: getCssVar('--font-mono').split(',')[0].replace(/'/g, ''), size: 12 },
                        },
                        border: { color: getCssVar('--color-border') },
                    },
                    y: {
                        stacked: !isVelocity || isStackedVelocity,
                        ...(!isVelocity || isStackedVelocity ? { beginAtZero: true } : {}),
                        grid: {
                            color: (ctx: { tick: { value: number } }) => {
                                if (isVelocity && ctx.tick.value === 0)
                                    return getCssVar('--color-foreground-tertiary') + '90'
                                return getCssVar('--color-border-strong') + '55'
                            },
                            lineWidth: (ctx: { tick: { value: number } }) =>
                                isVelocity && ctx.tick.value === 0 ? 1.5 : 1,
                        },
                        ticks: {
                            color: getCssVar('--color-foreground-tertiary'),
                            font: { family: getCssVar('--font-mono').split(',')[0].replace(/'/g, ''), size: 12 },
                            callback: (value) => {
                                const v = value as number
                                return isVelocity ? formatVelocityTick(v) : formatCumulativeTick(v)
                            },
                        },
                        border: { color: getCssVar('--color-border') },
                    },
                },
                plugins: {
                    tooltip: {
                        enabled: false,
                        external: handleExternalTooltip,
                    },
                    legend: {
                        display: !isNarrow,
                        position: 'bottom',
                        labels: {
                            color: getCssVar('--color-foreground-secondary'),
                            padding: 16,
                            usePointStyle: true,
                            pointStyle: 'rectRounded',
                            font: {
                                family: getCssVar('--font-mono').split(',')[0].replace(/'/g, ''),
                                size: 12,
                            },
                        },
                    },
                    zoom: {
                        pan: { enabled: true, mode: 'x' },
                        zoom: {
                            wheel: { enabled: true },
                            pinch: { enabled: true },
                            mode: 'x',
                        },
                    },
                    crosshair: { enabled: true },
                    areaLabels: { enabled: !isVelocity },
                    eraMarkers: {
                        enabled: showEraMarkers,
                        firstDate: daysList[0]?.date,
                        lastDate: daysList[daysList.length - 1]?.date,
                    },
                },
            },
        }
    }

    /** The canvas is invisible to screen readers, so these also go into the page as text */
    const shownEraMarkers = $derived(
        showEraMarkers ? getEraMarkersBetween(days[0]?.date, days[days.length - 1]?.date) : [],
    )

    const resetZoom = () => {
        chart?.resetZoom()
    }

    const ariaLabel = $derived.by(() => {
        if (days.length === 0) return 'Empty chart'
        const last = days[days.length - 1]
        const first = days[0]
        const totalLines =
            last.total >= 1_000_000
                ? `${(last.total / 1_000_000).toFixed(1)} million`
                : last.total >= 1_000
                  ? `${(last.total / 1_000).toFixed(0)} thousand`
                  : String(last.total)
        const langCount = detectedLanguages.filter((id) => id !== unrecognizedLanguageId).length
        return `Stacked area chart showing ${totalLines} lines of code across ${langCount} languages from ${first.date} to ${last.date}`
    })

    // Render/update chart when tabs, modes, or theme change
    $effect(() => {
        if (!canvasEl || !chartReady || !ChartConstructor) return
        // Read isDark so this effect re-runs on theme switch, re-reading CSS variables
        void isDark

        const isVelocity = velocityEnabled
        const datasets = isVelocity
            ? buildVelocityDatasets(days, primaryTab, languageSubMode, contributorSubMode)
            : primaryTab === 'contributors'
              ? buildContributorDatasets(days, contributorSubMode)
              : buildDatasets(days, bands.own, bands.rest, languageSubMode)
        const isStackedVelocity = isVelocity && days[0]?.languageAdded !== undefined
        const config = buildConfig(days, datasets, isVelocity, isStackedVelocity)

        if (chart) {
            chart.data = config.data
            if (config.options) {
                chart.options = config.options
            }
            chart.update(live ? 'none' : undefined)
        } else {
            chart = new ChartConstructor(canvasEl, config)
        }

        // The selected day's numbers belong to the previous view
        isHovering = false
        ;(chart as unknown as Record<string, unknown>).__crosshairX = undefined

        // Compute idle strip from the plain datasets array (not the proxied chart)
        const lastIdx = days.length - 1
        if (lastIdx >= 0) {
            const { items, total } = computeStripFromDatasets(datasets, lastIdx)
            idleStripItems = items
            idleStripDate = days[lastIdx].date
            idleStripTotal = total
        }
    })

    // External highlight (e.g. hovering the "Peak day" stat card)
    $effect(() => {
        if (!chart || days.length === 0) return
        if (!highlightDate) {
            clearSelection()
            return
        }
        const dataIndex = days.findIndex((d) => d.date === highlightDate)
        if (dataIndex >= 0) selectDay(dataIndex)
    })

    // Clean up on component destroy
    $effect(() => {
        return () => {
            chart?.destroy()
            chart = undefined
        }
    })
</script>

{#snippet velocityToggle()}
    <button onclick={() => (velocityEnabled = !velocityEnabled)} aria-pressed={velocityEnabled} class="strata-chip">
        Velocity
    </button>
{/snippet}

<div class="strata-card overflow-hidden" bind:this={cardEl}>
    <!-- Row 1: Primary tabs + velocity toggle -->
    <div class="flex items-center border-b border-border">
        <div role="tablist" aria-label="Chart data source" class="flex">
            <button
                role="tab"
                aria-selected={primaryTab === 'languages'}
                onclick={() => (primaryTab = 'languages')}
                class="strata-tab"
            >
                Languages
            </button>
            <button
                role="tab"
                aria-selected={primaryTab === 'contributors'}
                onclick={() => (primaryTab = 'contributors')}
                class="strata-tab"
                disabled={!hasContributorData}
            >
                Contributors
            </button>
        </div>
        <div class="flex-1"></div>
        <div class="hidden px-4 sm:block">{@render velocityToggle()}</div>
    </div>

    <!-- Row 2: Sub-mode chips + utility toggles -->
    <div
        class="flex flex-wrap items-center gap-2 border-b border-border px-4 py-3"
        role="group"
        aria-label="Chart options"
    >
        {#if primaryTab === 'languages'}
            <button
                onclick={() => (languageSubMode = 'all')}
                aria-pressed={languageSubMode === 'all'}
                class="strata-chip"
            >
                All
            </button>
            <button
                onclick={() => (languageSubMode = 'prod-vs-test')}
                aria-pressed={languageSubMode === 'prod-vs-test'}
                class="strata-chip"
            >
                Prod vs test
            </button>
            <button
                onclick={() => (languageSubMode = 'languages-only')}
                aria-pressed={languageSubMode === 'languages-only'}
                class="strata-chip"
            >
                Languages only
            </button>
        {:else}
            <button
                onclick={() => (contributorSubMode = 'all-contributors')}
                aria-pressed={contributorSubMode === 'all-contributors'}
                class="strata-chip"
            >
                All contributors
            </button>
            <button
                onclick={() => (contributorSubMode = 'top-10')}
                aria-pressed={contributorSubMode === 'top-10'}
                class="strata-chip"
            >
                Top 10
            </button>
        {/if}
        <div class="hidden flex-1 sm:block"></div>
        <!-- Next to the tabs, it wouldn't fit on phones -->
        <div class="sm:hidden">{@render velocityToggle()}</div>
        <button
            onclick={() => (showEraMarkers = !showEraMarkers)}
            aria-pressed={showEraMarkers}
            class="strata-chip"
            title="Show industry AI milestones (Copilot GA, agentic era, Opus releases) as vertical markers"
        >
            Era markers
        </button>
        {#if !velocityEnabled && primaryTab === 'languages'}
            <button
                onclick={() => (patternFills = !patternFills)}
                aria-pressed={patternFills}
                class="strata-chip"
                title="Toggle pattern fills for color blindness accessibility"
            >
                Pattern fills
            </button>
        {/if}
        <button onclick={resetZoom} class="btn-ghost"> Reset zoom </button>
    </div>

    <!-- The strip names each layer with its color and value, so on narrow screens it's also the legend -->
    <div class="w-full p-4 pt-2">
        {#if activeStrip}
            <div
                bind:offsetHeight={stripHeight}
                class="mb-2 flex flex-wrap content-start items-center gap-x-3 gap-y-1"
                role="status"
                aria-live="polite"
                aria-label="Chart data for {activeStrip.date}"
                style="font-family: var(--font-mono); font-size: 0.75rem; font-variant-numeric: tabular-nums; letter-spacing: 0.02em; min-height: {isHovering
                    ? idleStripHeight
                    : 0}px;"
            >
                <span
                    class="whitespace-nowrap font-medium"
                    style="color: var({activeStrip.hovering ? '--color-foreground' : '--color-foreground-secondary'});"
                >
                    {activeStrip.date}
                </span>

                {#each activeStrip.items as item, i (i)}
                    <span class="inline-flex items-center gap-1 whitespace-nowrap text-foreground-secondary">
                        <span
                            class="inline-block h-2 w-2 shrink-0 rounded-full"
                            style="background-color: {item.color};"
                            aria-hidden="true"
                        ></span>
                        <span class="hidden sm:inline">{item.label}:</span>
                        <span class="sm:hidden">{abbreviateLabel(item.label)}:</span>
                        <span class="text-foreground">
                            {velocityEnabled ? formatDelta(item.value) : formatStripNumber(item.value)}
                        </span>
                        {#if !velocityEnabled}
                            <span class="hidden sm:inline text-foreground-tertiary">
                                ({item.pct === 0 && item.value > 0 ? '<1' : item.pct}%)
                            </span>
                        {/if}
                    </span>
                {/each}

                {#if !velocityEnabled}
                    <span class="ml-auto whitespace-nowrap font-medium text-foreground">
                        Total: {formatStripNumber(activeStrip.total)}
                    </span>
                {/if}
            </div>
        {/if}
        <!-- A slider over days, so the keyboard reaches everything that hovering shows -->
        <div
            class="relative h-72 w-full sm:h-[22rem] lg:h-[26rem] xl:h-[30rem]"
            role="slider"
            tabindex="0"
            aria-label="{ariaLabel}. Use the arrow keys to pick a day."
            aria-valuemin={0}
            aria-valuemax={Math.max(0, days.length - 1)}
            aria-valuenow={Math.max(0, activeIndex)}
            aria-valuetext={days.length > 0
                ? `${days[activeIndex].date}: ${days[activeIndex].total.toLocaleString('en')} lines`
                : undefined}
            onkeydown={handlePlotKeyDown}
        >
            <canvas bind:this={canvasEl}></canvas>
        </div>
        <!-- Outside the slider, whose content assistive tech ignores -->
        {#if shownEraMarkers.length > 0}
            <ul class="sr-only" aria-label="Era markers on the chart">
                {#each shownEraMarkers as marker (marker.date)}
                    <li>{marker.ariaLabel}</li>
                {/each}
            </ul>
        {/if}
    </div>

    {#if showOtherBreakdown}
        <OtherBreakdown day={days[activeIndex]} rest={bands.rest} measure={otherMeasure} />
    {/if}

    {#if live}
        <div class="border-t border-border px-4 py-2">
            <p
                class="text-center text-foreground-tertiary"
                style="font-family: var(--font-mono); font-size: 0.75rem; letter-spacing: 0.02em;"
            >
                Chart updates as data streams in...
            </p>
        </div>
    {/if}
</div>
