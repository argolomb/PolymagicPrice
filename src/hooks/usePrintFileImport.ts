import { useEffect, useRef, useState } from "react";
import type { ImportedPrintData, ParseMessage, ParsePhase } from "@/lib/parsers/printFileImport";

export type ImportDestination = { kind: "add" } | { kind: "replace"; id: string } | { kind: "legacy" };
type Status = "Pending" | ParsePhase | "Completed" | "Error" | "Cancelled";
interface ImportJob {
    id: string;
    file: File;
    destination: ImportDestination;
}
export interface ImportStatus {
    id: string;
    name: string;
    phase: Status;
    error?: string;
}
const IMPORT_TIMEOUT_MS = 90_000;
const MAX_QUEUED_FILES = 40;

export function importDiagnostic(stage: string, details: object = {}) {
    if (import.meta.env.DEV) console.debug("[Print file import]", stage, { time: new Date().toISOString(), atMs: performance.now(), ...details });
}

export function usePrintFileImport(
    onImported: (name: string, data: ImportedPrintData, destination: ImportDestination, path?: string) => void,
) {
    const [statuses, setStatuses] = useState<ImportStatus[]>([]);
    const queue = useRef<ImportJob[]>([]);
    const active = useRef<{ id: string; cancel: () => void }>();
    const callback = useRef(onImported);
    const generation = useRef(0);
    const running = useRef(false);
    useEffect(() => { callback.current = onImported; }, [onImported]);

    useEffect(() => () => {
        generation.current++;
        queue.current = [];
        active.current?.cancel();
    }, []);

    function changeStatus(id: string, phase: Status, error?: string) {
        setStatuses(current => current.map(item => item.id === id ? { ...item, phase, error } : item));
    }

    async function drain() {
        if (running.current) return;
        running.current = true;
        try {
            while (queue.current.length) {
                const job = queue.current.shift()!;
                const run = generation.current;
                const { id, file, destination } = job;
                changeStatus(id, "Reading");
                try {
                    const parsed = await new Promise<Extract<ParseMessage, { phase: "Completed" }>>((resolve, reject) => {
                        if (destination.kind === "legacy") {
                            // This explicit path keeps the existing thumbnail and paint-area features.
                            let cancelled = false;
                            active.current = { id, cancel: () => { cancelled = true; reject(new DOMException("Cancelled", "AbortError")); } };
                            void import("@/lib/parsers/printFileImport").then(({ parsePrintFile }) =>
                                parsePrintFile(file, phase => {
                                    if (!cancelled && generation.current === run) changeStatus(id, phase);
                                }, true),
                            ).then(result => resolve({ phase: "Completed", ...result }), reject);
                            return;
                        }
                        const worker = new Worker(new URL("../lib/parsers/printFile.worker.ts", import.meta.url), { type: "module" });
                        const finish = (reply: () => void) => {
                            clearTimeout(timer);
                            worker.terminate();
                            reply();
                        };
                        const timer = setTimeout(() => finish(() => reject(new Error("Print file processing timed out."))), IMPORT_TIMEOUT_MS);
                        active.current = { id, cancel: () => finish(() => reject(new DOMException("Cancelled", "AbortError"))) };
                        worker.onerror = () => finish(() => reject(new Error("The print file worker could not run.")));
                        worker.onmessageerror = () => finish(() => reject(new Error("The print file worker returned unreadable data.")));
                        worker.onmessage = ({ data }: MessageEvent<ParseMessage>) => {
                            if (data.phase === "Completed") finish(() => resolve(data));
                            else if (data.phase === "Error") finish(() => reject(new Error(data.message)));
                            else if (generation.current === run) changeStatus(id, data.phase);
                        };
                        worker.postMessage(file);
                    });
                    if (generation.current !== run) continue;
                    const path = (file as File & { path?: string }).path;
                    importDiagnostic("parsed", {
                        name: file.name, bytes: file.size, ...parsed.timings,
                        thread: destination.kind === "legacy" ? "main" : "worker",
                    });
                    callback.current(file.name, parsed.result, destination, path);
                    changeStatus(id, "Completed");
                } catch (error) {
                    if (generation.current !== run) continue;
                    const cancelled = error instanceof DOMException && error.name === "AbortError";
                    const message = cancelled ? undefined : error instanceof Error ? error.message : "Could not import the file.";
                    importDiagnostic(cancelled ? "cancelled" : "failed", { name: file.name, bytes: file.size, message });
                    changeStatus(id, cancelled ? "Cancelled" : "Error", message);
                } finally {
                    if (active.current?.id === id) active.current = undefined;
                }
            }
        } finally {
            running.current = false;
        }
    }

    function enqueue(files: File[], destination: ImportDestination) {
        if (!files.length) return;
        const selected = new Map<string, File>();
        for (const file of files) selected.set(JSON.stringify([file.name, file.size, file.lastModified, file.type]), file);
        const unique = [...selected.values()];
        if (destination.kind !== "add" && unique.length !== 1) return "Select exactly one file.";
        if (queue.current.length + unique.length > MAX_QUEUED_FILES) return `Select up to ${MAX_QUEUED_FILES} files at a time.`;
        const jobs = unique.map(file => ({ id: crypto.randomUUID(), file, destination }));
        queue.current.push(...jobs);
        setStatuses(previous => [
            ...previous.filter(status => status.phase === "Pending" || status.phase === "Reading" || status.phase === "Parsing"),
            ...jobs.map(({ id, file }) => ({ id, name: file.name, phase: "Pending" as const })),
        ]);
        void drain();
    }

    function cancel(id: string) {
        if (active.current?.id === id) {
            active.current.cancel();
        } else {
            queue.current = queue.current.filter(job => job.id !== id);
            changeStatus(id, "Cancelled");
        }
    }

    return { statuses, enqueue, cancel };
}
