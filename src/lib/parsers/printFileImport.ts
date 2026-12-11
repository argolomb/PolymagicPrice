import type { GcodeData } from "./gcodeParser";
import type { ResinFileData } from "./resinFileParser";
import { readGcodeRegions } from "./printMetadataRegions";

const FDM_EXTENSIONS = [".gcode", ".gco", ".g", ".3mf"];
const RESIN_EXTENSIONS = [".ctb", ".goo", ".photon", ".pwmo", ".fdg", ".cxdlpv4", ".sl1", ".sl1s", ".form"];
export const PRINT_FILE_ACCEPT = [...FDM_EXTENSIONS, ...RESIN_EXTENSIONS].join(",");
export const MAX_PRINT_FILE_MIB = 100;
const MAX_FILE_BYTES = MAX_PRINT_FILE_MIB * 1024 * 1024;

export type ImportedPrintData =
    | { printType: "FDM"; metadata: GcodeData }
    | { printType: "Resin"; metadata: ResinFileData };

export type ParsePhase = "Reading" | "Parsing";
export type ParseTimings = { readingMs: number; extractionMs: number; parsingMs: number };
export type ParseMessage =
    | { phase: ParsePhase }
    | { phase: "Completed"; result: ImportedPrintData; timings: ParseTimings }
    | { phase: "Error"; message: string };

export async function parsePrintFile(
    file: File,
    onPhase?: (phase: ParsePhase) => void,
    includeLegacyPreviews = false,
): Promise<{ result: ImportedPrintData; timings: ParseTimings }> {
    const extension = file.name.slice(file.name.lastIndexOf(".")).toLowerCase();
    if (!file.size) throw new Error("The file is empty.");
    if (file.size > MAX_FILE_BYTES) throw new Error(`The file exceeds ${MAX_PRINT_FILE_MIB} MiB.`);
    if (!FDM_EXTENSIONS.includes(extension) && !RESIN_EXTENSIONS.includes(extension)) {
        throw new Error("Unsupported print file format.");
    }

    onPhase?.("Reading");
    const started = performance.now();
    let readingMs = 0;
    let extractionMs = 0;
    const decoding = () => {
        readingMs = performance.now() - started;
        onPhase?.("Parsing");
    };
    const timings = () => ({ readingMs, extractionMs, parsingMs: Math.max(0, performance.now() - started - readingMs - extractionMs) });

    if (FDM_EXTENSIONS.includes(extension)) {
        const parser = await import("./gcodeParser");
        const metadata = extension === ".3mf"
            ? await parser.parse3mf(file, {
                metadataOnly: !includeLegacyPreviews,
                onArchiveLoaded: decoding,
                onExtraction: elapsed => { extractionMs += elapsed; },
            })
            : await readGcodeRegions(file).then(content => {
                decoding();
                return parser.parseGcode(content, { preview: includeLegacyPreviews });
            });
        if (!metadata.printTimeHours && !metadata.filamentWeightGrams && !metadata.printerModel &&
            !metadata.hasModelGeometry && !metadata.thumbnail && !metadata.surfaceAreaMm2) {
            throw new Error("No usable print metadata was found.");
        }
        return { result: { printType: "FDM", metadata }, timings: timings() };
    }

    const { parseResinFile } = await import("./resinFileParser");
    const metadata = await parseResinFile(file, { preview: includeLegacyPreviews, onReadingComplete: decoding });
    if (!metadata.printTimeHours && !metadata.resinVolumeMl && !metadata.printerModel && !metadata.layerCount && !metadata.thumbnail) {
        throw new Error("No usable resin print metadata was found.");
    }
    return { result: { printType: "Resin", metadata }, timings: timings() };
}
