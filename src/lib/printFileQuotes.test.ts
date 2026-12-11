import { afterEach, describe, expect, it } from "vitest";
import { totalBatchQuotes } from "./batchQuotes";
import { consolidatePrintFiles, defaultPrintFileSettings, makePrintFileDraft, requiredPrintRuns } from "./printFileQuotes";
import { summariseQuote } from "./quoteCalculations";
import { exportAllSettings, getQuotes, importAllSettings, saveQuote, updateQuote } from "./core/sessionStorage";
import { buildQuoteText } from "./quoteExportRows";
import type { CostConstant, Machine, Material } from "@/types/quote";

const inventory = {
    materials: [
        { id: "pla", name: "PLA", print_type: "FDM", cost_per_unit: 20, unit: "kg" },
        { id: "petg", name: "PETG", print_type: "FDM", cost_per_unit: 30, unit: "kg" },
        { id: "resin", name: "Tough Resin", print_type: "Resin", cost_per_unit: 40, unit: "liter" },
    ] satisfies Material[],
    machines: [
        { id: "a", name: "First FDM", print_type: "FDM", hourly_cost: 2, power_consumption_watts: 100 },
        { id: "b", name: "Second FDM", print_type: "FDM", hourly_cost: 4, power_consumption_watts: 500, measuredWatts: 200 },
        { id: "c", name: "Resin", print_type: "Resin", hourly_cost: 3, power_consumption_watts: 100 },
    ] satisfies Machine[],
    constants: [
        { id: "electricity", name: "Electricity", value: 1, unit: "/kWh" },
        { id: "labor", name: "Labor", value: 10, unit: "/h" },
        { id: "pack", name: "Packaging", value: 1, unit: "flat" },
        { id: "glue", name: "Glue", value: 0.50, unit: "flat" },
        { id: "wastePercent", name: "Shop waste", value: 10, unit: "%" },
    ] satisfies CostConstant[],
};

const base = makePrintFileDraft("base", "base.gcode", {
    printType: "FDM", metadata: {
        printTimeHours: 1, filamentWeightGrams: 100, filamentGramsByTool: [60, 40],
        filamentSettingsId: "PLA; PETG", filamentColour: "Red; Blue",
        featureWeights: { supports: 10, waste: 20 },
    },
}, inventory.materials, inventory.machines);
const lid = makePrintFileDraft("lid", "lid.3mf", {
    printType: "FDM", metadata: { printTimeHours: 0.5, filamentWeightGrams: 50, printerModel: "Second FDM", filamentSettingsId: "PETG" },
}, inventory.materials, inventory.machines);
const support = makePrintFileDraft("support", "support.sl1s", {
    printType: "Resin", metadata: { printTimeHours: 0.5, resinVolumeMl: 10 },
}, inventory.materials, inventory.machines);
const settings = { ...defaultPrintFileSettings(25), projectName: "Fixture Set", setQuantity: "10" };

afterEach(() => localStorage.clear());

describe("print file quote", () => {
    it("bases runs on commercial sets and pieces per run, preserving the slicer amounts", () => {
        expect(requiredPrintRuns("10", "3")).toBe(4);
        expect(requiredPrintRuns("10", "2")).toBe(5);
        expect(requiredPrintRuns("10.5", "2")).toBeUndefined();
        expect(requiredPrintRuns("10", "0")).toBeUndefined();

        const { quote } = consolidatePrintFiles([
            { ...base, partsPerRun: "2" },
            lid,
            { ...support, partsPerRun: "3" },
        ], settings, inventory);
        expect(quote?.batchItems?.map(item => item.quantity)).toEqual([5, 10, 4]);
        expect(quote?.printFileTotals?.printerHours).toBe(12);
        expect(quote?.printFileTotals?.energyKWh).toBeCloseTo(1.7);
        expect(quote?.printFileTotals?.materials).toEqual([
            { name: "PLA", colour: "Red", amount: 300, unit: "g" },
            { name: "PETG", colour: "Blue", amount: 200, unit: "g" },
            { name: "PETG", colour: "", amount: 500, unit: "g" },
            { name: "Tough Resin", colour: "", amount: 40, unit: "mL" },
        ]);
        expect(quote?.materialCost).toBe(28.60);
        expect(quote?.printFileTotals?.includedWasteCost).toBe(2.4);
        expect(quote?.batchItems?.map(item => item.assignedMachineId)).toEqual(["a", "b", "c"]);
    });

    it("applies assembly and packaging per set, with order overhead, margin, discount and shipping once", () => {
        const { quote } = consolidatePrintFiles(
            [{ ...base, partsPerRun: "2", consumableIds: ["glue"], laborHours: "0.1" }, lid],
            { ...settings, laborHours: "0.2", consumableIds: ["pack"], overheadPercentage: "10",
              markupPercentage: "20", pricingMode: "margin", discountType: "amount", discountValue: "5", shippingCost: "3" },
            inventory,
        );
        expect(quote).toBeDefined();
        expect(quote?.quantity).toBe(10);
        expect(quote?.laborCost).toBe(25);
        expect(summariseQuote(quote!).consumablesTotal).toBe(12.5);
        expect(quote?.overheadCost).toBe(9.6);
        expect(quote?.subtotal).toBe(105.6);
        expect(quote?.markup).toBe(26.4);
        expect(quote?.discountAmount).toBe(5);
        expect(quote?.shippingCost).toBe(3);
        expect(quote?.totalPrice).toBe(130);
        expect(quote?.unitPrice).toBe(12.7);
        expect(totalBatchQuotes(quote!.batchItems!).totalQuantity).toBe(15);
    });

    it("keeps individual line settings and one persisted quote through append, editing and backup", () => {
        const initial = consolidatePrintFiles([{ ...base, partsPerRun: "2" }], settings, inventory).quote!;
        const saved = saveQuote(initial);
        const later = consolidatePrintFiles([saved.batchItems![0].printFile!, lid], settings, inventory).quote!;
        updateQuote(saved.id!, later);
        expect(getQuotes()).toHaveLength(1);
        expect(getQuotes()[0].batchItems?.[0].printFile).toEqual(baseWithTwoParts());
        expect(getQuotes()[0].batchItems?.[1].printFile?.name).toBe("lid.3mf");
        const data = exportAllSettings();
        localStorage.clear();
        expect(importAllSettings(data).success).toBe(true);
        const restored = getQuotes()[0];
        expect(restored.batchItems?.map(item => item.printFile?.name)).toEqual(["base.gcode", "lid.3mf"]);
        expect(buildQuoteText(restored, n => n.toFixed(2))).toContain("base.gcode · 5 runs · 2 parts/run");
    });

    it("permits extra runs, surfaces a line with incomplete metadata, and retains other lines", () => {
        const valid = { ...base, runs: "11", additionalWastePercent: "10" };
        const broken = { ...lid, printTime: "" };
        const result = consolidatePrintFiles([valid, broken], settings, inventory);
        expect(result.quote).toBeUndefined();
        expect(result.lines[0]).toMatchObject({ quote: { quantity: 11, materialCost: 29.04 } });
        expect(result.lines[1]).toHaveProperty("error");
        expect(consolidatePrintFiles([{ ...base, runs: "1" }], settings, inventory).quote).toBeUndefined();
    });
});

function baseWithTwoParts() {
    // JSON backups naturally omit optional undefined fields.
    return JSON.parse(JSON.stringify({ ...base, partsPerRun: "2" }));
}
