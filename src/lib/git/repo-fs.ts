import LightningFS from '@isomorphic-git/lightning-fs'
import { openDB, type IDBPDatabase } from 'idb'

type StoreKey = string | number | [inode: number, part: number]

/** The slice of IndexedDB that repo files need, so tests can stand in for it */
export interface KeyValueStore {
    get: (key: StoreKey) => Promise<unknown>
    put: (key: StoreKey, value: unknown) => Promise<void>
    /** Delete the inode's own entry and all its parts */
    deleteFile: (inode: number) => Promise<void>
    clear: () => Promise<void>
    close: () => Promise<void>
}

/** Stored under the inode of a file that's split into parts. The parts are at `[inode, 0]`, `[inode, 1]`, and so on. */
interface PartList {
    parts: number
    size: number
}

const superblockKey = '!root'

/**
 * Browsers cap the size of one stored value, separately from the storage quota: Chromium's private windows turn down
 * anything above 127 MiB while having room for gigabytes. Pack files have no upper size, so files above this get split.
 * The value is far below any browser's cap, and it also bounds the extra memory a write needs.
 */
const defaultPartBytes = 16 * 1024 * 1024

const storageErrorName = 'StorageError'

/** Always a real `Error`: IndexedDB can abort with a `null` one, which isomorphic-git crashes on while annotating it. */
const makeStorageError = (cause: unknown): Error => {
    const error = new Error(`IndexedDB failed: ${cause ? String(cause) : 'no reason given'}`, { cause })
    error.name = storageErrorName
    return error
}

export const isStorageError = (error: unknown): error is Error =>
    error instanceof Error && error.name === storageErrorName

const wrapFailure = async <T>(run: () => Promise<T>): Promise<T> => {
    try {
        return await run()
    } catch (error) {
        throw makeStorageError(error)
    }
}

const isPartList = (value: unknown): value is PartList =>
    typeof value === 'object' && value !== null && !(value instanceof Uint8Array) && 'parts' in value

/** LightningFS storage backend that splits large files and rejects with errors that `isStorageError` recognizes */
export const createRepoStorage = (store: KeyValueStore, partBytes = defaultPartBytes) => {
    const writeInParts = async (inode: number, data: Uint8Array) => {
        await store.deleteFile(inode)
        const parts = Math.ceil(data.byteLength / partBytes)
        for (let part = 0; part < parts; part++) {
            // Copy, because storing a view stores its whole underlying buffer. (`Buffer.slice` would return a view.)
            const bytes = new Uint8Array(data.subarray(part * partBytes, (part + 1) * partBytes))
            await store.put([inode, part], bytes)
        }
        // Last, so a write that stops halfway never looks like a complete file
        await store.put(inode, { parts, size: data.byteLength } satisfies PartList)
    }

    const readParts = async (inode: number, { parts, size }: PartList): Promise<Uint8Array> => {
        const data = new Uint8Array(size)
        let offset = 0
        for (let part = 0; part < parts; part++) {
            const bytes = (await store.get([inode, part])) as Uint8Array
            data.set(bytes, offset)
            offset += bytes.byteLength
        }
        return data
    }

    return {
        saveSuperblock: (superblock: unknown) => wrapFailure(() => store.put(superblockKey, superblock)),
        loadSuperblock: () => wrapFailure(() => store.get(superblockKey)) as Promise<LightningFS.SuperBlock>,
        // LightningFS takes a missing value as "no such file", though its types don't say so
        readFile: (inode: number) =>
            wrapFailure(async () => {
                const value = await store.get(inode)
                return isPartList(value) ? readParts(inode, value) : value
            }) as Promise<Uint8Array>,
        writeFile: (inode: number, data: Uint8Array) =>
            wrapFailure(() => (data.byteLength > partBytes ? writeInParts(inode, data) : store.put(inode, data))),
        unlink: (inode: number) => wrapFailure(() => store.deleteFile(inode)),
        wipe: () => wrapFailure(() => store.clear()),
        close: () => wrapFailure(() => store.close()),
    }
}

/** Uses the database and store names LightningFS would, so clones from before this backend stay readable */
const createIdbStore = (fsName: string): KeyValueStore => {
    const storeName = `${fsName}_files`
    let connection: Promise<IDBPDatabase> | undefined

    const connect = (): Promise<IDBPDatabase> => {
        connection ??= openDB(fsName, undefined, {
            upgrade: (db) => {
                db.createObjectStore(storeName)
            },
        }).catch((error: unknown) => {
            connection = undefined
            throw error
        })
        return connection
    }

    return {
        get: async (key) => (await connect()).get(storeName, key),
        put: async (key, value) => {
            await (await connect()).put(storeName, value, key)
        },
        deleteFile: async (inode) => {
            const tx = (await connect()).transaction(storeName, 'readwrite')
            await Promise.all([
                tx.store.delete(inode),
                tx.store.delete(IDBKeyRange.bound([inode, 0], [inode, Infinity])),
                tx.done,
            ])
        },
        clear: async () => (await connect()).clear(storeName),
        close: async () => {
            if (!connection) return
            const db = await connection
            connection = undefined
            db.close()
        },
    }
}

/** The in-browser filesystem holding one repo's clone */
export const openRepoFs = (fsName: string, options: { wipe?: boolean } = {}): LightningFS =>
    new LightningFS(fsName, { ...options, db: createRepoStorage(createIdbStore(fsName)) })
