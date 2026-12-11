import bundledCatalog from "./catalog.json?raw";
import { normalizePrinterCatalog } from "./normalize";

export const PRINTER_CATALOG_SOURCE = {
    name: "Open 3D Printer Database",
    repository: "https://github.com/swordlab/open-3d-printer-database",
    license: "CC BY 4.0",
    licenseUrl: "https://creativecommons.org/licenses/by/4.0/",
} as const;

const CATALOG_URL = "https://raw.githubusercontent.com/swordlab/open-3d-printer-database/main/catalog.json";
const DOWNLOAD_TIMEOUT_MS = 12_000;
const MAX_DOWNLOAD_BYTES = 2 * 1024 * 1024;
const DB_NAME = "polymagic-printer-catalog";
const STORE_NAME = "catalog";
const SNAPSHOT_KEY = "latest";

interface CatalogSnapshot {
    json: string;
    importedAt: string;
    revision?: string;
}

interface CatalogStore {
    read(): Promise<CatalogSnapshot | undefined>;
    replace(snapshot: CatalogSnapshot): Promise<void>;
}

export interface PrinterCatalog extends ReturnType<typeof normalizePrinterCatalog> {
    importedAt: string;
    revision?: string;
    isBundled: boolean;
    source: typeof PRINTER_CATALOG_SOURCE;
}

function readSnapshot(snapshot: CatalogSnapshot, isBundled: boolean): PrinterCatalog {
    if (typeof snapshot?.json !== "string" || typeof snapshot.importedAt !== "string" ||
        !Number.isFinite(Date.parse(snapshot.importedAt))) {
        throw new Error("Invalid catalog snapshot.");
    }
    return {
        ...normalizePrinterCatalog(JSON.parse(snapshot.json)),
        importedAt: snapshot.importedAt,
        revision: typeof snapshot.revision === "string" ? snapshot.revision : undefined,
        isBundled,
        source: PRINTER_CATALOG_SOURCE,
    };
}

let initialCatalog: PrinterCatalog | undefined;

function getBundledCatalog(): PrinterCatalog {
    return initialCatalog ??= readSnapshot({
        json: bundledCatalog,
        importedAt: "2026-12-11",
        revision: "09ccf52d8a09a33d6652a852aa7c61ae1e7909b0",
    }, true);
}

function openCatalogDb(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
        if (typeof indexedDB === "undefined") {
            reject(new Error("Catalog storage is unavailable in this browser."));
            return;
        }
        const request = indexedDB.open(DB_NAME, 1);
        request.onupgradeneeded = () => request.result.createObjectStore(STORE_NAME);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}

async function withCatalogStore<T>(
    mode: IDBTransactionMode,
    operation: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
    const db = await openCatalogDb();
    try {
        return await new Promise<T>((resolve, reject) => {
            const transaction = db.transaction(STORE_NAME, mode);
            const request = operation(transaction.objectStore(STORE_NAME));
            // A successful put request can still roll back. Publish only after commit.
            transaction.oncomplete = () => resolve(request.result);
            transaction.onabort = () => reject(transaction.error ?? new Error("Catalog transaction was aborted."));
        });
    } finally {
        db.close();
    }
}

const browserCatalogStore: CatalogStore = {
    read: () => withCatalogStore("readonly", store => store.get(SNAPSHOT_KEY)),
    replace: async snapshot => {
        await withCatalogStore("readwrite", store => store.put(snapshot, SNAPSHOT_KEY));
    },
};

export async function getPrinterCatalog(store: CatalogStore = browserCatalogStore): Promise<PrinterCatalog> {
    try {
        const snapshot = await store.read();
        if (snapshot) return readSnapshot(snapshot, false);
    } catch (error) {
        console.warn("[Printer catalog] Could not read the downloaded copy.", error);
    }
    return getBundledCatalog();
}

async function readCatalogResponse(response: Response): Promise<string> {
    if (!response.body || Number(response.headers.get("Content-Length")) > MAX_DOWNLOAD_BYTES) {
        throw new Error("Catalog download was empty or exceeded the size limit.");
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let bytes = 0;
    let json = "";
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) return json + decoder.decode();
            bytes += value.byteLength;
            if (bytes > MAX_DOWNLOAD_BYTES) throw new Error("Catalog download exceeded the size limit.");
            json += decoder.decode(value, { stream: true });
        }
    } catch (error) {
        await reader.cancel().catch(() => undefined);
        throw error;
    } finally {
        reader.releaseLock();
    }
}

export async function updatePrinterCatalog(
    store: CatalogStore = browserCatalogStore,
    fetchCatalog: typeof fetch = fetch,
): Promise<PrinterCatalog> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS);
    let json: string;
    let revision: string | undefined;
    try {
        const response = await fetchCatalog(CATALOG_URL, {
            signal: controller.signal,
            credentials: "omit",
            referrerPolicy: "no-referrer",
            redirect: "error",
            cache: "no-cache",
        });
        if (!response.ok) throw new Error(`Catalog download failed (HTTP ${response.status}).`);
        json = await readCatalogResponse(response);
        revision = response.headers.get("ETag") ?? undefined;
    } catch (error) {
        if (controller.signal.aborted) throw new Error("Catalog download timed out.");
        if (error instanceof TypeError) throw new Error("Could not download the catalog. Check your connection and try again.");
        throw error;
    } finally {
        clearTimeout(timer);
    }

    const snapshot = { json, revision, importedAt: new Date().toISOString() };
    let catalog: PrinterCatalog;
    try {
        catalog = readSnapshot(snapshot, false);
    } catch (error) {
        if (error instanceof SyntaxError) throw new Error("The downloaded catalog contains invalid JSON.");
        throw error;
    }

    try {
        await store.replace(snapshot);
    } catch (error) {
        console.warn("[Printer catalog] Could not store the validated copy.", error);
        throw new Error("The downloaded catalog could not be saved on this device.");
    }
    return catalog;
}
