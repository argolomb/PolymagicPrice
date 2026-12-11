import type { Machine } from "@/types/quote";

export interface PrinterCatalogEntry {
    id: string;
    originalId?: string;
    manufacturer: string;
    model?: string;
    fullName: string;
    technology: string;
    releaseYear?: number;
    status?: string;
    dimensionsMm: { x?: number; y?: number; z?: number };
    calculatedVolumeCm3?: number;
    reportedVolumeCm3?: number;
    specs: {
        nozzleDiameterMm?: number;
        maxSpeedMmPerSecond?: number;
        typicalNozzleTempC?: number;
        typicalBedTempC?: number;
        resolutionXPx?: number;
        resolutionYPx?: number;
        pixelSizeUm?: number;
        referencePowerW?: number;
        heaterPowerW?: number;
    };
    referencePrice: { USD?: number; EUR?: number };
    annualMaintenance: { EUR?: number };
    sources: string[];
    contributors: string[];
}

type JsonObject = Record<string, unknown>;

const MAX_MODELS = 10_000;
const MM3_PER_CM3 = 1_000;

function record(input: unknown, field: string, optional?: true): JsonObject {
    if (input == null && optional) return {};
    if (typeof input !== "object" || input === null || Array.isArray(input)) {
        throw new Error(`Invalid ${field}.`);
    }
    return input as JsonObject;
}

function optionalText(input: unknown, field: string): string | undefined {
    if (input == null) return undefined;
    if (typeof input !== "string") throw new Error(`Invalid ${field}.`);
    return input.trim().replace(/\s+/gu, " ") || undefined;
}

function optionalNumber(input: unknown, field: string, min: number): number | undefined {
    if (input == null) return undefined;
    if (typeof input !== "number" || !Number.isFinite(input) || input < min) {
        throw new Error(`Invalid ${field}.`);
    }
    return input;
}

function releaseYear(input: unknown): number | undefined {
    if (input == null || input === "") return undefined;
    const year = String(input).trim();
    if (!/^[1-9]\d{3}$/.test(year)) throw new Error("Invalid release year.");
    return Number(year);
}

function catalogEntry(input: unknown): PrinterCatalogEntry {
    const row = record(input, "printer record");
    const manufacturer = optionalText(row.manufacturer, "manufacturer");
    const model = optionalText(row.model, "model");
    const fullName = optionalText(row.full_name, "full name") ?? (manufacturer && model && `${manufacturer} ${model}`);
    const technology = optionalText(row.technology, "technology")?.toUpperCase();
    if (!manufacturer || !fullName || !technology || fullName.length > 100) {
        throw new Error("Missing or invalid printer identity.");
    }

    const specs = record(row.specs, "specs", true);
    const dimensions = record(specs.build_volume_mm, "build volume", true);
    const cost = record(row.cost, "cost", true);
    const temperatures = record(row.temperatures, "temperatures", true);
    const x = optionalNumber(dimensions.x, "X dimension", Number.MIN_VALUE);
    const y = optionalNumber(dimensions.y, "Y dimension", Number.MIN_VALUE);
    const z = optionalNumber(dimensions.z, "Z dimension", Number.MIN_VALUE);
    const calculatedVolumeCm3 = x !== undefined && y !== undefined && z !== undefined
        ? optionalNumber(x * y * z / MM3_PER_CM3, "calculated volume", Number.MIN_VALUE)
        : undefined;

    const sources = row.sources ?? [];
    if (!Array.isArray(sources)) throw new Error("Invalid sources.");
    const contributor = optionalText(row.contributed_by, "contributor");

    return {
        // The aggregate has no IDs today. Full names distinguish variants, including rows with an empty model.
        id: `${technology}:${fullName.toLowerCase()}`,
        originalId: optionalText(row.id, "original ID"),
        manufacturer,
        model,
        fullName,
        technology,
        releaseYear: releaseYear(row.released),
        status: optionalText(row.status, "status"),
        dimensionsMm: { x, y, z },
        calculatedVolumeCm3,
        reportedVolumeCm3: optionalNumber(specs.build_volume_cm3, "reported volume", Number.MIN_VALUE),
        specs: {
            nozzleDiameterMm: optionalNumber(specs.nozzle_diameter_mm, "nozzle diameter", Number.MIN_VALUE),
            maxSpeedMmPerSecond: optionalNumber(specs.max_speed_mm_s, "print speed", Number.MIN_VALUE),
            typicalNozzleTempC: optionalNumber(temperatures.typical_nozzle_temp, "typical nozzle temperature", 0),
            typicalBedTempC: optionalNumber(temperatures.typical_bed_temp, "typical bed temperature", 0),
            resolutionXPx: optionalNumber(specs.resolution_x, "X resolution", Number.MIN_VALUE),
            resolutionYPx: optionalNumber(specs.resolution_y, "Y resolution", Number.MIN_VALUE),
            pixelSizeUm: optionalNumber(specs.pixel_size_um, "pixel size", Number.MIN_VALUE),
            referencePowerW: optionalNumber(specs.power_w, "reference power", Number.MIN_VALUE),
            heaterPowerW: optionalNumber(specs.heater_power_w, "heater power", Number.MIN_VALUE),
        },
        referencePrice: {
            EUR: optionalNumber(cost.typical_price_eur, "EUR price", 0),
            USD: optionalNumber(cost.typical_price_usd, "USD price", 0),
        },
        annualMaintenance: { EUR: optionalNumber(cost.maintenance_eur_year, "annual maintenance", 0) },
        sources: sources.map(source => optionalText(source, "source")).filter((source): source is string => !!source),
        contributors: contributor ? [contributor] : [],
    };
}

function sameFact<T>(first: T, second: T, field: string): T {
    if (first !== undefined && second !== undefined && first !== second) {
        throw new Error(`Conflicting duplicate printer records (${field}).`);
    }
    return first ?? second;
}

function combineFacts<T extends Record<string, number | undefined>>(first: T, second: T): T {
    const combined = { ...first };
    for (const field of Object.keys(first) as (keyof T)[]) {
        combined[field] = sameFact(first[field], second[field], String(field));
    }
    return combined;
}

function combineAliases(first: PrinterCatalogEntry, second: PrinterCatalogEntry): PrinterCatalogEntry {
    const spellsFullName = ({ manufacturer, model, fullName }: PrinterCatalogEntry) =>
        `${manufacturer} ${model ?? ""}`.trim().toLowerCase() === fullName.toLowerCase();
    const preferred = spellsFullName(second) && !spellsFullName(first) ? second : first;
    const other = preferred === first ? second : first;
    const dimensionsMm = combineFacts(preferred.dimensionsMm, other.dimensionsMm);
    const { x, y, z } = dimensionsMm;
    const calculatedVolumeCm3 = x !== undefined && y !== undefined && z !== undefined
        ? optionalNumber(x * y * z / MM3_PER_CM3, "calculated volume", Number.MIN_VALUE)
        : undefined;
    return {
        ...preferred,
        originalId: sameFact(preferred.originalId, other.originalId, "source ID"),
        status: sameFact(preferred.status, other.status, "status"),
        releaseYear: sameFact(preferred.releaseYear, other.releaseYear, "release year"),
        dimensionsMm,
        calculatedVolumeCm3,
        // The source reports slightly different rounded volumes for some aliases with identical axes.
        reportedVolumeCm3: calculatedVolumeCm3 !== undefined
            ? preferred.reportedVolumeCm3 ?? other.reportedVolumeCm3
            : sameFact(preferred.reportedVolumeCm3, other.reportedVolumeCm3, "reported volume"),
        specs: combineFacts(preferred.specs, other.specs),
        referencePrice: combineFacts(preferred.referencePrice, other.referencePrice),
        annualMaintenance: combineFacts(preferred.annualMaintenance, other.annualMaintenance),
        sources: [...new Set([...preferred.sources, ...other.sources])],
        contributors: [...new Set([...preferred.contributors, ...other.contributors])],
    };
}

export function normalizePrinterCatalog(input: unknown) {
    if (!Array.isArray(input) || input.length === 0 || input.length > MAX_MODELS) {
        throw new Error("Expected a non-empty printer catalog array within the supported size.");
    }
    const entries = new Map<string, PrinterCatalogEntry>();
    const originalIds = new Map<string, string>();

    for (const [index, row] of input.entries()) {
        try {
            const entry = catalogEntry(row);
            if (entry.originalId) {
                const previousId = originalIds.get(entry.originalId);
                if (previousId !== undefined && previousId !== entry.id) throw new Error("Duplicate source ID.");
                originalIds.set(entry.originalId, entry.id);
            }
            const previous = entries.get(entry.id);
            entries.set(entry.id, previous ? combineAliases(previous, entry) : entry);
        } catch (error) {
            const message = error instanceof Error ? error.message : "Invalid printer record.";
            throw new Error(`Catalog row ${index + 1}: ${message}`);
        }
    }

    return {
        entries: [...entries.values()].sort((a, b) => a.fullName.localeCompare(b.fullName)),
        duplicateCount: input.length - entries.size,
    };
}

export function searchPrinterCatalog(
    entries: readonly PrinterCatalogEntry[],
    { query = "", manufacturer, technology }: { query?: string; manufacturer?: string; technology?: string } = {},
) {
    const terms = query.trim().toLowerCase().split(/\s+/u);
    return entries.filter(entry =>
        (!manufacturer || entry.manufacturer === manufacturer) &&
        (!technology || entry.technology === technology) &&
        terms.every(term => `${entry.fullName} ${entry.manufacturer} ${entry.model ?? ""}`.toLowerCase().includes(term)),
    );
}

export function catalogMachineFields(entry: PrinterCatalogEntry) {
    const printType: Machine["print_type"] | undefined =
        entry.technology === "FDM" ? "FDM" : ["SLA", "MSLA", "DLP"].includes(entry.technology) ? "Resin" : undefined;
    if (!printType) return undefined;
    const { x, y, z } = entry.dimensionsMm;
    return {
        name: entry.fullName,
        print_type: printType,
        buildVolume: x !== undefined && y !== undefined && z !== undefined ? `${x} x ${y} x ${z} mm` : "",
        catalogEntryId: entry.id,
    };
}
