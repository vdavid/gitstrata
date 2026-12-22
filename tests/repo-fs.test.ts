import { describe, expect, it } from 'vitest'
import git from 'isomorphic-git'
import LightningFS from '@isomorphic-git/lightning-fs'
import { createRepoStorage, type KeyValueStore } from '#lib/git/repo-fs.js'
import { classifyError } from '#lib/worker/classify-error.js'

const partBytes = 8

/** Like IndexedDB in a private window: works, but turns down any single value above `maxValueBytes` */
const createMemoryStore = (maxValueBytes = Infinity) => {
    const entries = new Map<string, unknown>()
    const store: KeyValueStore = {
        get: async (key) => entries.get(JSON.stringify(key)),
        put: async (key, value) => {
            // A view gets stored together with its whole underlying buffer, like structured cloning does
            if (value instanceof Uint8Array && value.buffer.byteLength > maxValueBytes) throw null
            entries.set(JSON.stringify(key), structuredClone(value))
        },
        deleteFile: async (inode) => {
            for (const key of entries.keys()) {
                const parsed: unknown = JSON.parse(key)
                if (parsed === inode || (Array.isArray(parsed) && parsed[0] === inode)) entries.delete(key)
            }
        },
        clear: async () => entries.clear(),
        close: async () => {},
    }
    return { store, entries }
}

const failWith = (error: unknown): KeyValueStore => ({
    ...createMemoryStore().store,
    put: () => Promise.reject(error),
})

const range = (length: number) => Uint8Array.from({ length }, (_, i) => i)

describe('createRepoStorage', () => {
    it.each([0, 7, 8, 9, 16, 21])(
        'reads back a file of %i bytes, never storing a value above the limit',
        async (size) => {
            const { store } = createMemoryStore(partBytes)
            const storage = createRepoStorage(store, partBytes)
            await storage.writeFile(1, range(size))
            expect(await storage.readFile(1)).toEqual(range(size))
        },
    )

    it('reads a large file that an earlier version stored in one piece', async () => {
        const { store } = createMemoryStore()
        await store.put(1, range(50))
        expect(await createRepoStorage(store, partBytes).readFile(1)).toEqual(range(50))
    })

    it('leaves nothing behind when it deletes or replaces a large file', async () => {
        const { store, entries } = createMemoryStore()
        const storage = createRepoStorage(store, partBytes)
        await storage.writeFile(1, range(30))
        await storage.writeFile(1, range(20))
        expect(await storage.readFile(1)).toEqual(range(20))
        expect(entries.size).toBe(4)
        await storage.unlink(1)
        expect(entries.size).toBe(0)
    })

    it('keeps files apart, and resolves a missing one to undefined', async () => {
        const storage = createRepoStorage(createMemoryStore().store, partBytes)
        await storage.writeFile(1, range(20))
        await storage.writeFile(2, range(30))
        await storage.unlink(1)
        expect(await storage.readFile(1)).toBeUndefined()
        expect(await storage.readFile(2)).toEqual(range(30))
    })
})

describe('storage failures behind isomorphic-git', () => {
    const failInit = async (name: string, error: unknown): Promise<unknown> => {
        const fs = new LightningFS(name, { db: createRepoStorage(failWith(error)) })
        return git.init({ fs, dir: '/repo' }).then(
            () => undefined,
            (e: unknown) => e,
        )
    }

    it('says the browser could not store the repo when IndexedDB aborts without a reason', async () => {
        const { kind, message } = classifyError(await failInit('null-abort', null))
        expect(kind).toBe('indexeddb-full')
        expect(message).toMatch(/couldn't store this repo/)
        expect(message).toMatch(/private window/)
    })

    it('says storage is full on a real quota error', async () => {
        const quotaError = new DOMException('Whatever the browser says', 'QuotaExceededError')
        const { kind, message } = classifyError(await failInit('quota', quotaError))
        expect(kind).toBe('indexeddb-full')
        expect(message).toMatch(/ran out of storage/)
    })
})

describe('classifyError', () => {
    it('does not mistake numbers in a storage error for an HTTP status', async () => {
        const storage = createRepoStorage(failWith(new Error('value too large (size=314403856 bytes)')))
        const error = await storage.writeFile(1, range(1)).catch((e: unknown) => e)
        expect(classifyError(error).kind).toBe('indexeddb-full')
    })

    it.each([
        ['HTTP Error: 404 Not Found', 'not-found'],
        ['HTTP Error: 401 Unauthorized', 'auth-required'],
        ['Failed to fetch', 'cors-proxy-down'],
        ['Connection timed out — no data received for 5 minutes.', 'repo-too-large'],
        ['Cancelled', 'cancelled'],
        ['Something else', 'unknown'],
    ])('classifies "%s" as %s', (message, kind) => {
        expect(classifyError(new Error(message)).kind).toBe(kind)
    })
})
