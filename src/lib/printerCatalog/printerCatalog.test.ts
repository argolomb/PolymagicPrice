import { afterEach, describe, expect, it, vi } from "vitest";
import { getPrinterCatalog, updatePrinterCatalog } from "./index";
import { catalogMachineFields, normalizePrinterCatalog, searchPrinterCatalog } from "./normalize";
import { effectiveWatts } from "@/lib/quoteCalculations";
import { exportAllSettings, getMachines, getSpecsByMachineName, importAllSettings, saveMachine } from "@/lib/core/sessionStorage";

const fdmFixture = {
    full_name: "Example Printer One",
    manufacturer: "Example",
    model: "Printer One",
    technology: "fdm",
    released: "2025",
    status: "current",
    specs: {
        build_volume_mm: { x: 100, y: 120, z: 200 },
        nozzle_diameter_mm: 0.4,
        max_speed_mm_s: 150,
        power_w: 450,
        heater_power_w: 300,
    },
    temperatures: { typical_bed_temp: 65, typical_nozzle_temp: 230 },
    cost: { typical_price_usd: 700, typical_price_eur: 650, maintenance_eur_year: 70 },
    sources: ["Local test fixture"],
    contributed_by: "fixture-author",
};

const resinFixture = {
    full_name: "Example Resin Two",
    manufacturer: "Example",
    model: "Resin Two",
    technology: "MSLA",
    specs: {
        build_volume_mm: { x: 144.5, y: 100, z: 100 },
        resolution_x: 3840,
        resolution_y: 2400,
        pixel_size_um: 50.5,
    },
};

type CatalogStore = NonNullable<Parameters<typeof updatePrinterCatalog>[0]>;
type Snapshot = Awaited<ReturnType<CatalogStore["read"]>>;

function memoryCatalogStore() {
    let snapshot: Snapshot;
    return {
        read: vi.fn(async () => snapshot),
        replace: vi.fn(async (next: NonNullable<Snapshot>) => { snapshot = next; }),
    };
}

const responseWith = (rows: unknown, revision = '"fixture-revision"') =>
    new Response(JSON.stringify(rows), { headers: { ETag: revision } });

afterEach(() => {
    localStorage.clear();
    vi.useRealTimers();
    vi.restoreAllMocks();
});

describe("printer catalog normalization", () => {
    it("maps the nested aggregate and preserves units, temperatures and currencies", () => {
        const { entries, duplicateCount } = normalizePrinterCatalog([fdmFixture, resinFixture]);
        expect(duplicateCount).toBe(0);
        expect(entries[0]).toMatchObject({
            id: "FDM:example printer one",
            releaseYear: 2025,
            status: "current",
            calculatedVolumeCm3: 2400,
            dimensionsMm: { x: 100, y: 120, z: 200 },
            specs: {
                referencePowerW: 450, heaterPowerW: 300, nozzleDiameterMm: 0.4, maxSpeedMmPerSecond: 150,
                typicalBedTempC: 65, typicalNozzleTempC: 230,
            },
            referencePrice: { USD: 700, EUR: 650 },
            annualMaintenance: { EUR: 70 },
            sources: ["Local test fixture"],
            contributors: ["fixture-author"],
        });
        expect(entries[1].specs).toMatchObject({ resolutionXPx: 3840, resolutionYPx: 2400, pixelSizeUm: 50.5 });
        expect(catalogMachineFields(entries[1])).toMatchObject({ print_type: "Resin", buildVolume: "144.5 x 100 x 100 mm" });
    });

    it("preserves incomplete records and only calculates volume from three dimensions", () => {
        const { entries: [entry] } = normalizePrinterCatalog([{
            manufacturer: "Ex", full_name: "Ex Small", model: "", technology: "FDM",
            specs: { power_w: null, build_volume_cm3: 2_000, build_volume_mm: { x: 100, z: null } },
        }]);
        expect(entry.model).toBeUndefined();
        expect(entry.specs.referencePowerW).toBeUndefined();
        expect(entry.dimensionsMm).toEqual({ x: 100, y: undefined, z: undefined });
        expect(entry.calculatedVolumeCm3).toBeUndefined();
        expect(entry.reportedVolumeCm3).toBe(2_000);
        expect(entry.referencePrice.EUR).toBeUndefined();
        expect(catalogMachineFields(entry)?.buildVolume).toBe("");
    });

    it.each([
        null, { printers: [fdmFixture] }, [], [null], [{ ...fdmFixture, manufacturer: "" }],
        [{ ...fdmFixture, specs: [] }], [{ ...fdmFixture, specs: { power_w: "450" } }],
        [{ ...fdmFixture, specs: { build_volume_mm: { z: -1 } } }],
        [{ ...fdmFixture, cost: { typical_price_eur: Infinity } }],
        [{ ...fdmFixture, sources: "invalid" }],
    ])("rejects invalid input %#", input => {
        expect(() => normalizePrinterCatalog(input)).toThrow();
    });

    it("searches manufacturer and model fragments regardless of case and combines filters", () => {
        const { entries } = normalizePrinterCatalog([fdmFixture, resinFixture, {
            ...fdmFixture, manufacturer: "Different", model: "Printer One", full_name: "Different Printer One",
        }]);
        expect(searchPrinterCatalog(entries, { query: "EXamp PRI" }).map(x => x.fullName)).toEqual(["Example Printer One"]);
        expect(searchPrinterCatalog(entries, { query: "one", manufacturer: "Different" }).map(x => x.manufacturer)).toEqual(["Different"]);
        expect(searchPrinterCatalog(entries, { manufacturer: "Example", technology: "MSLA" }).map(x => x.fullName))
            .toEqual(["Example Resin Two"]);
        expect(searchPrinterCatalog(entries, { query: "missing" })).toEqual([]);
    });

    it("combines compatible aliases, rejects conflicting duplicates and keeps commercial variants", () => {
        const alias = {
            ...fdmFixture, manufacturer: "Example Printers", full_name: "example printer one",
            specs: { build_volume_mm: { x: 100, z: 200 } }, sources: ["Alias"], cost: null,
        };
        const combo = { ...fdmFixture, full_name: "Example Printer One Combo", model: "Printer One Combo" };
        const { entries, duplicateCount } = normalizePrinterCatalog([alias, combo, fdmFixture]);
        expect(duplicateCount).toBe(1);
        expect(entries.map(x => x.fullName)).toEqual(["Example Printer One", "Example Printer One Combo"]);
        expect(entries[0].sources).toEqual(["Local test fixture", "Alias"]);
        expect(entries[0].specs.referencePowerW).toBe(450);
        expect(() => normalizePrinterCatalog([fdmFixture, { ...alias, specs: { power_w: 500 } }])).toThrow(/conflicting duplicate/i);
        expect(() => normalizePrinterCatalog([{ ...fdmFixture, id: "same" }, { ...combo, id: "same" }])).toThrow(/duplicate source ID/i);
    });

    it("validates the distribution snapshot and verifies the requested Creality models", async () => {
        const bundled = await getPrinterCatalog(memoryCatalogStore());
        expect(bundled).toMatchObject({ isBundled: true, duplicateCount: 12 });
        expect(bundled.entries).toHaveLength(345);
        expect(bundled.entries.some(entry => ["Creality Hi", "Creality Hi Combo"].includes(entry.fullName))).toBe(false);
        expect(searchPrinterCatalog(bundled.entries, { query: "Creality Hi" })).toContainEqual(expect.objectContaining({
            fullName: "Creality Ender 3 Hi", reportedVolumeCm3: 12_100, specs: expect.objectContaining({ referencePowerW: 350 }),
        }));
        const k1Max = bundled.entries.find(entry => entry.fullName === "Creality K1 Max")!;
        expect(k1Max).toMatchObject({
            manufacturer: "Creality K1", model: "Max", technology: "FDM", reportedVolumeCm3: 27_000,
            specs: { referencePowerW: 450, heaterPowerW: 320, typicalBedTempC: 65, typicalNozzleTempC: 230 },
            referencePrice: { EUR: 599 }, annualMaintenance: { EUR: 80 },
        });
        expect(catalogMachineFields(k1Max)?.buildVolume).toBe("");
        expect(catalogMachineFields(bundled.entries.find(entry => entry.technology === "SLS")!)).toBeUndefined();
    });
});

describe("local catalog refresh", () => {
    it("starts offline and stores a successful update and its metadata with one replacement", async () => {
        const store = memoryCatalogStore();
        expect((await getPrinterCatalog(store)).isBundled).toBe(true);
        expect(store.replace).not.toHaveBeenCalled();

        const fetchCatalog = vi.fn(async () => responseWith([fdmFixture]));
        const updated = await updatePrinterCatalog(store, fetchCatalog);
        expect(fetchCatalog).toHaveBeenCalledWith(
            "https://raw.githubusercontent.com/swordlab/open-3d-printer-database/main/catalog.json",
            expect.objectContaining({ credentials: "omit", redirect: "error", referrerPolicy: "no-referrer" }),
        );
        expect(store.replace).toHaveBeenCalledTimes(1);
        expect(updated).toMatchObject({ isBundled: false, revision: '"fixture-revision"', source: { license: "CC BY 4.0" } });
        expect(Number.isNaN(Date.parse(updated.importedAt))).toBe(false);
        expect(await getPrinterCatalog(store)).toEqual(updated);
    });

    it("keeps the previous rows and timestamp after network, HTTP, JSON, validation or write errors", async () => {
        const store = memoryCatalogStore();
        const previous = await updatePrinterCatalog(store, async () => responseWith([fdmFixture]));

        await expect(updatePrinterCatalog(store, async () => { throw new TypeError("offline"); })).rejects.toThrow(/connection/);
        await expect(updatePrinterCatalog(store, async () => new Response(null, { status: 503 }))).rejects.toThrow(/503/);
        await expect(updatePrinterCatalog(store, async () => new Response("{"))).rejects.toThrow(/invalid JSON/);
        await expect(updatePrinterCatalog(store, async () => responseWith([]))).rejects.toThrow(/non-empty/);
        await expect(updatePrinterCatalog(store, async () => new Response("[]", {
            headers: { "Content-Length": "5000000" },
        }))).rejects.toThrow(/size limit/);
        expect(store.replace).toHaveBeenCalledTimes(1);

        store.replace.mockRejectedValueOnce(new Error("quota"));
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        await expect(updatePrinterCatalog(store, async () => responseWith([resinFixture]))).rejects.toThrow(/could not be saved/);
        expect(await getPrinterCatalog(store)).toEqual(previous);
    });

    it("times out a hanging request and keeps the bundled catalog available", async () => {
        vi.useFakeTimers();
        const store = memoryCatalogStore();
        const download = updatePrinterCatalog(store, async (_url, options) => new Promise<Response>((_resolve, reject) => {
            options?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
        }));
        const rejection = expect(download).rejects.toThrow(/timed out/);
        await vi.runAllTimersAsync();
        await rejection;
        expect(store.replace).not.toHaveBeenCalled();
        expect((await getPrinterCatalog(store)).isBundled).toBe(true);
    });

    it("recovers from an unreadable local copy using the bundled version", async () => {
        const store = memoryCatalogStore();
        store.read.mockResolvedValueOnce({ json: "{", importedAt: "2026-01-01" });
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        expect((await getPrinterCatalog(store)).isBundled).toBe(true);
    });
});

describe("machine registration from a catalog", () => {
    it("copies only editable machine fields, retains edits and leaves installed machines alone on updates", async () => {
        const store = memoryCatalogStore();
        const { entries: [entry] } = await updatePrinterCatalog(store, async () => responseWith([fdmFixture]));
        const draft = catalogMachineFields(entry)!;
        expect(draft).toEqual({
            name: "Example Printer One", print_type: "FDM", buildVolume: "100 x 120 x 200 mm",
            catalogEntryId: entry.id,
        });
        expect(getMachines()).toEqual([]);

        const first = saveMachine({
            ...draft, name: "Shop printer A", buildVolume: "105 x 120 x 200 mm", hourly_cost: 2,
            power_consumption_watts: 95, measuredWatts: 85.5,
            acquisitionCost: 300, annualMaintenanceCost: 40, lifespanHours: 5_000, annualUsageHours: 800,
        });
        const second = saveMachine({
            ...draft, name: "Shop printer B", hourly_cost: 3, power_consumption_watts: null,
            acquisitionCost: 350, annualMaintenanceCost: 20, lifespanHours: 6_000, annualUsageHours: 1100,
        });
        expect(first.id).not.toBe(second.id);
        expect(first.catalogEntryId).toBe(second.catalogEntryId);
        expect(effectiveWatts(first)).toBe(85.5);
        expect(second.power_consumption_watts).toBeNull();
        expect(second.measuredWatts).toBeUndefined();

        const installed = getMachines();
        await updatePrinterCatalog(store, async () => responseWith([{ ...fdmFixture, specs: { power_w: 950 } }]));
        expect(getMachines()).toEqual(installed);

        const backup = exportAllSettings();
        localStorage.clear();
        expect(importAllSettings(backup).success).toBe(true);
        expect(getMachines()).toEqual(installed);
    });

    it("allows manual registration and works with older records and backups without provenance", () => {
        expect(getSpecsByMachineName("Creality Hi", { exact: true })).toBeNull();
        const manual = saveMachine({ name: "Creality Hi", hourly_cost: 4, print_type: "FDM", power_consumption_watts: null });
        const backup = exportAllSettings();
        localStorage.clear();
        expect(importAllSettings(backup).success).toBe(true);
        expect(getMachines().find(machine => machine.id === manual.id)).toMatchObject({
            name: "Creality Hi", hourly_cost: 4, print_type: "FDM", power_consumption_watts: null,
        });
        expect(getMachines()[0].catalogEntryId).toBeUndefined();
    });
});
