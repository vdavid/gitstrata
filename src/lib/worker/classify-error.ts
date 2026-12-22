import { isStorageError } from '../git/repo-fs'
import type { ErrorKind } from '../types'

/** Browsers don't tell pages whether a window is private, so both messages only suggest it. */
const getStorageMessage = (cause: unknown): string =>
    cause instanceof Error && cause.name === 'QuotaExceededError'
        ? 'Your browser ran out of storage for this repo. Free up some disk space, then try again. In a private window? A normal one has more room.'
        : "Your browser couldn't store this repo. If this is a private window, open git strata in a normal one. Otherwise, free up some disk space and try again."

/** Turn whatever failed into a message for the user and a kind that decides which actions the error card offers */
export const classifyError = (error: unknown): { message: string; kind: ErrorKind } => {
    // First, because a storage error's details can hold numbers that read like an HTTP status below
    if (isStorageError(error)) return { message: getStorageMessage(error.cause), kind: 'indexeddb-full' }

    const raw = error instanceof Error ? error.message : String(error)
    const lower = raw.toLowerCase()

    if (lower.includes('404') || lower.includes('not found'))
        return {
            message: "Couldn't find this repository. Check the URL and make sure it's public.",
            kind: 'not-found',
        }

    if (lower.includes('401') || lower.includes('403') || lower.includes('auth'))
        return {
            message: 'This looks like a private repository. You need a GitHub token to analyze your private repos.',
            kind: 'auth-required',
        }

    if (
        lower.includes('cors') ||
        lower.includes('failed to fetch') ||
        lower.includes('load failed') ||
        lower.includes('networkerror')
    ) {
        if (lower.includes('network') || lower.includes('offline') || lower.includes('lost'))
            return {
                message: 'Network connection lost. Reconnect and try again.',
                kind: 'network-lost',
            }
        return {
            message: 'Our download proxy is temporarily unavailable. Please try again in a moment.',
            kind: 'cors-proxy-down',
        }
    }

    if (lower.includes('timed out'))
        return {
            message: 'The connection timed out — the repository may be too large to clone in the browser.',
            kind: 'repo-too-large',
        }

    // Storage that doesn't go through `repo-fs.ts`, like the lock database LightningFS uses without the Web Locks API
    if (lower.includes('quota') || lower.includes('storage') || lower.includes('indexeddb'))
        return { message: getStorageMessage(error), kind: 'indexeddb-full' }

    if (lower.includes('abort') || lower.includes('cancel'))
        return { message: 'Analysis cancelled.', kind: 'cancelled' }

    return { message: raw, kind: 'unknown' }
}
