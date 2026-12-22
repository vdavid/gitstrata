import type { Chart, ChartType, Plugin } from 'chart.js'
import { eraMarkers, layoutEraMarkerLabels } from './era-markers'

interface EraMarkersOptions {
    enabled?: boolean
    firstDate?: string // YYYY-MM-DD — repo's first date
    lastDate?: string // YYYY-MM-DD — repo's last date
}

declare module 'chart.js' {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    interface PluginOptionsByType<TType extends ChartType> {
        eraMarkers: EraMarkersOptions
    }
}

const labelRowHeight = 12

const getCssVar = (name: string): string => getComputedStyle(document.documentElement).getPropertyValue(name).trim()

export const eraMarkersPlugin: Plugin<'line', EraMarkersOptions> = {
    id: 'eraMarkers',

    afterDatasetsDraw(chart: Chart<'line'>, _args, options) {
        if (options?.enabled === false) return

        const firstDate = options?.firstDate
        const lastDate = options?.lastDate
        if (!firstDate || !lastDate) return

        const firstTime = new Date(firstDate).getTime()
        const lastTime = new Date(lastDate).getTime()

        const ctx = chart.ctx
        const { top, left, right } = chart.chartArea
        if (!ctx) return

        const color = getCssVar('--color-foreground-tertiary')
        const fontFamily = getCssVar('--font-mono').split(',')[0].replace(/'/g, '')

        const placed = eraMarkers.flatMap((marker) => {
            const markerTime = new Date(marker.date).getTime()
            if (markerTime < firstTime || markerTime > lastTime) return []

            const x = chart.scales.x.getPixelForValue(markerTime)
            // Skip if outside the visible chart area
            return x < left || x > right ? [] : [{ marker, x }]
        })

        ctx.save()

        // Vertical dashed lines
        ctx.lineWidth = 1
        ctx.strokeStyle = color + '40'
        ctx.setLineDash([6, 4])
        for (const { x } of placed) {
            ctx.beginPath()
            ctx.moveTo(x, top)
            ctx.lineTo(x, chart.chartArea.bottom)
            ctx.stroke()
        }

        // Labels above the chart area
        ctx.font = `10px ${fontFamily}`
        ctx.textAlign = 'center'
        ctx.textBaseline = 'bottom'
        ctx.fillStyle = color
        const labels = layoutEraMarkerLabels(placed, (text) => ctx.measureText(text).width, {
            left: 0,
            right: chart.width,
        })
        for (const { text, x, row } of labels) {
            ctx.fillText(text, x, top - 4 - row * labelRowHeight)
        }

        ctx.restore()
    },
}
