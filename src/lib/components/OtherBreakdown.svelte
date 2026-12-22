<script lang="ts">
    import { browser } from '$app/env'
    import { explainOther, formatShare } from '#lib/language-bands.js'
    import { unrecognizedLanguageId } from '#lib/languages.js'
    import type { DayStats } from '#lib/types.js'

    interface Props {
        /** The hovered or selected day, else the last one */
        day: DayStats
        /** Language ids that the chart folds into "Other" */
        rest: string[]
        measure: 'lines' | 'activity'
    }

    let { day, rest, measure }: Props = $props()

    const storageKey = 'gitstrata-other-breakdown'
    const maxLanguages = 8

    let open = $state(browser ? localStorage.getItem(storageKey) !== 'false' : true)

    $effect(() => {
        if (browser) localStorage.setItem(storageKey, String(open))
    })

    const other = $derived(explainOther(day, rest, measure, maxLanguages))
    const mayHaveUnrecognized = $derived(rest.includes(unrecognizedLanguageId))

    /** Keep the grid as tall as its fullest day, so moving along the chart doesn't shift the page */
    const cellCount = $derived(Math.min(maxLanguages, rest.filter((id) => id !== unrecognizedLanguageId).length))
    const emptyCellCount = $derived(Math.max(0, cellCount - other.languages.length - (other.more ? 1 : 0)))

    const formatNumber = (n: number): string => n.toLocaleString('en').replace(/,/g, '\u2009')
    const unit = $derived(measure === 'lines' ? 'lines' : 'lines changed')
</script>

{#snippet amount(lines: number, share: number)}
    <span class="ml-auto whitespace-nowrap text-foreground">{formatNumber(lines)}</span>
    <span class="w-12 shrink-0 text-right text-foreground-tertiary">{formatShare(share)}</span>
{/snippet}

<details class="other-breakdown border-t border-border px-4" bind:open>
    <summary class="flex min-h-11 cursor-pointer flex-wrap items-center gap-x-2 py-2 text-foreground-secondary">
        <svg
            class="chevron shrink-0"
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
            <polyline points="9 6 15 12 9 18" />
        </svg>
        <span class="inline-block h-2 w-2 shrink-0 rounded-full" style="background-color: var(--chart-other);"></span>
        <span class="font-medium text-foreground">What’s in “Other”</span>
        <span>{day.date}: {formatNumber(other.lines)} {unit} ({formatShare(other.share)})</span>
    </summary>

    <div class="pb-4">
        <p class="mb-3 text-foreground-tertiary" style="font-family: var(--font-sans);">
            Languages too small to see as their own layer{mayHaveUnrecognized ? ', plus files we don’t recognize' : ''}.
            Percentages are of
            {measure === 'lines' ? 'all lines' : 'all changed lines'} that day.
        </p>

        {#if cellCount > 0}
            <ul class="grid grid-cols-1 gap-x-8 gap-y-1 sm:grid-cols-2 lg:grid-cols-3">
                {#each other.languages as item (item.id)}
                    <li class="flex gap-2 text-foreground-secondary">
                        <span class="truncate">{item.name}</span>
                        {@render amount(item.lines, item.share)}
                    </li>
                {/each}
                {#if other.more}
                    <li class="flex gap-2 text-foreground-secondary">
                        <span class="truncate">{other.more.count} more languages</span>
                        {@render amount(other.more.lines, other.more.share)}
                    </li>
                {/if}
                {#each { length: emptyCellCount }, i (i)}
                    <li aria-hidden="true">&nbsp;</li>
                {/each}
            </ul>
        {/if}

        {#if mayHaveUnrecognized}
            <div class="min-h-14 text-foreground-secondary sm:min-h-9" class:mt-3={cellCount > 0}>
                {#if other.unrecognized}
                    <p>
                        Unrecognized files:
                        <span class="whitespace-nowrap text-foreground">{formatNumber(other.unrecognized.lines)}</span>
                        <span class="text-foreground-tertiary">{formatShare(other.unrecognized.share)}</span>
                    </p>
                    {#if other.unrecognized.kinds.length > 0}
                        <p class="break-words text-foreground-tertiary">
                            {other.unrecognized.kinds
                                .map((kind) => `${kind.key}\u00a0${formatNumber(kind.lines)}`)
                                .join(', ')}{other.unrecognized.remainingLines > 0
                                ? `, and ${formatNumber(other.unrecognized.remainingLines)} more`
                                : ''}
                        </p>
                    {/if}
                {:else}
                    <p>Unrecognized files: none {measure === 'lines' ? 'this day' : 'changed this day'}</p>
                {/if}
            </div>
        {/if}
    </div>
</details>

<style>
    .other-breakdown {
        font-family: var(--font-mono);
        font-size: 0.75rem;
        font-variant-numeric: tabular-nums;
        letter-spacing: 0.02em;
    }

    summary {
        list-style: none;
    }

    summary::-webkit-details-marker {
        display: none;
    }

    .chevron {
        transition: transform var(--duration-fast) var(--ease-out-expo);
    }

    details[open] .chevron {
        transform: rotate(90deg);
    }
</style>
