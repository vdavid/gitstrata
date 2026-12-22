import type { Chart, ChartType, Plugin } from 'chart.js'
import { getEraMarkersBetween, layoutEraMarkerLabels } from './era-markers'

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
/** Clears the top tick label of the y-axis, which sticks out above the chart area */
const labelBottomGap = 8

const getCssVar = (name: string): string => getComputedStyle(document.documentElement).getPropertyValue(name).trim()

export const eraMarkersPlugin: Plugin<'line', EraMarkersOptions> = {
    id: 'eraMarkers',

    afterDatasetsDraw(chart: Chart<'line'>, _args, options) {
        if (options?.enabled === false) return

        const ctx = chart.ctx
        const { top, left, right } = chart.chartArea
        if (!ctx) return

        const color = getCssVar('--color-foreground-tertiary')
        const fontFamily = getCssVar('--font-mono').split(',')[0].replace(/'/g, '')

        const placed = getEraMarkersBetween(options?.firstDate, options?.lastDate).flatMap((marker) => {
            // `parse` reads the date as local time like the scale does. With UTC, a marker on the repo's last day fell
            // past the right edge anywhere east of Greenwich.
            const x = chart.scales.x.getPixelForValue(Number(chart.scales.x.parse(marker.date)))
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
            ctx.fillText(text, x, top - labelBottomGap - row * labelRowHeight)
        }

        ctx.restore()
    },
}
