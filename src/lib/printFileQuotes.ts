import type { CostConstant, FDMFormData, Machine, Material, PrintFileDraft, PrintFileSettings, PrintFileTotals, QuoteData } from "@/types/quote";
import { matchMaterialPreset, resolveDensity } from "./carbon/carbonFactors";
import { filamentWeightFromLength } from "./parsers/filamentGeometry";
import { buildBatchQuote, totalBatchQuotes } from "./batchQuotes";
import {
    calculateFDMQuote, calculateResinQuote, costPerBaseUnit, effectiveWatts, failureFactor, isFlatConsumable,
    pricePrintFileOrder, validateFDMForm, validateResinForm,
} from "./quoteCalculations";
import type { ImportedPrintData } from "./parsers/printFileImport";
import { sanitizeText } from "./sanitization";
import { parseTimeToHours } from "./utils/time";

const MAX_QUANTITY = 1_000_000;

export function defaultPrintFileSettings(markup: number, overhead?: number): PrintFileSettings {
    const overheadPercentage = overhead === undefined ? "" : String(overhead);
    return { projectName: "", setQuantity: "1", laborHours: "", overheadPercentage, markupPercentage: String(markup), consumableIds: [] };
}

function matchId(items: { id: string; name: string }[], hint = "") {
    const normalize = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, "");
    const target = normalize(hint);
    if (!target) return items[0]?.id ?? "";
    return items.find(item => normalize(item.name) === target)?.id
        ?? items.find(item => normalize(item.name).includes(target))?.id
        ?? items[0]?.id ?? "";
}

export function makePrintFileDraft(
    id: string,
    filename: string,
    imported: ImportedPrintData,
    materials: Material[],
    machines: Machine[],
    filePath?: string,
): PrintFileDraft {
    const isFdm = imported.printType === "FDM";
    const metadata = imported.metadata;
    const materialsOfType = materials.filter(material => material.print_type === imported.printType);
    const machinesOfType = machines.filter(machine => machine.print_type === imported.printType);
    const materialNames = isFdm ? imported.metadata.filamentSettingsId?.split(";") ?? [] : [];
    const colours = isFdm ? imported.metadata.filamentColour?.split(";") ?? [] : [];
    const amounts = isFdm
        ? imported.metadata.filamentGramsByTool ?? [imported.metadata.filamentWeightGrams]
        : [imported.metadata.resinVolumeMl];

    if (isFdm && imported.metadata.weightFromLength && imported.metadata.filamentLengthMm &&
        imported.metadata.filamentDensityGCm3 === undefined) {
        const materialId = matchId(materialsOfType, materialNames[0]);
        const material = materialsOfType.find(item => item.id === materialId);
        if (material) {
            const density = resolveDensity(material, matchMaterialPreset(material.name, "FDM"));
            amounts[0] = Math.round(filamentWeightFromLength(imported.metadata.filamentLengthMm, imported.metadata.filamentDiameterMm, density) * 10) / 10;
        }
    }

    return {
        id,
        name: sanitizeText(filename).slice(0, 100) || "Print file",
        printType: imported.printType,
        machineId: matchId(machinesOfType, metadata.printerModel),
        printTime: metadata.printTimeHours > 0 ? String(metadata.printTimeHours) : "",
        materials: amounts.map((amount, index) => ({
            materialId: matchId(materialsOfType, materialNames[index]),
            colour: amounts.length === 1 ? colours.map(colour => colour.trim()).join("; ") : colours[index]?.trim() ?? "",
            amount: amount > 0 ? String(amount) : "",
        })).filter((entry) => amounts.length === 1 || !!entry.amount),
        partsPerRun: "1",
        runs: "",
        laborHours: "",
        washingTime: "",
        curingTime: "",
        isopropylCost: "",
        consumableIds: [],
        additionalWastePercent: "",
        filePath,
        featureWeights: isFdm ? imported.metadata.featureWeights : undefined,
        estimatedWeight: isFdm ? imported.metadata.weightFromLength : undefined,
    };
}

function count(raw: string) {
    const parsed = Number(raw);
    return Number.isInteger(parsed) && parsed > 0 && parsed <= MAX_QUANTITY ? parsed : 0;
}

function inRange(raw: string | undefined, max: number) {
    const numeric = Number(raw || 0);
    return Number.isFinite(numeric) && numeric >= 0 && numeric <= max;
}

export function requiredPrintRuns(quantity: string, partsPerRun: string): number | undefined {
    const sets = count(quantity);
    const parts = count(partsPerRun);
    return sets && parts ? Math.ceil(sets / parts) : undefined;
}

interface PricingInventory {
    materials: Material[];
    machines: Machine[];
    constants: CostConstant[];
}

type LineResult = {
    quote: QuoteData;
    printerHours: number;
    energyKWh: number;
    materials: PrintFileTotals["materials"];
    includedWasteCost?: number;
} | { error: string };

function priceFile(file: PrintFileDraft, setQuantity: string, inventory: PricingInventory): LineResult {
    const required = requiredPrintRuns(setQuantity, file.partsPerRun);
    const runs = file.runs ? count(file.runs) : required;
    if (!required || !runs || runs < required) return { error: "Enter valid quantities and enough runs for the order." };

    const machine = inventory.machines.find(item => item.id === file.machineId && item.print_type === file.printType);
    if (!machine) return { error: "Select a compatible machine." };
    if (!file.materials.length || !file.materials.every(row => row.amount.trim() && inRange(row.amount, 50_000))) {
        return { error: "Enter material consumption for this print run." };
    }
    const materialRows = file.materials.flatMap(row => {
        const material = inventory.materials.find(item => item.id === row.materialId && item.print_type === file.printType);
        return material ? [{ material, colour: row.colour.trim(), amount: Number(row.amount) }] : [];
    });
    if (materialRows.length !== file.materials.length) return { error: "Select a compatible material for every row." };
    if (!inRange(file.additionalWastePercent, 50)) return { error: "Additional waste must be between 0% and 50%." };

    const primary = materialRows[0].material;
    const amount = materialRows.reduce((sum, row) => sum + row.amount, 0);
    const colour = [...new Set(materialRows.map(row => row.colour).filter(Boolean))].join(", ");
    const form: FDMFormData & { resinVolume: string; washingTime: string; curingTime: string; isopropylCost: string } = {
        projectName: file.name,
        printColour: colour,
        materialId: primary.id,
        machineId: machine.id,
        printTime: file.printTime,
        filamentWeight: String(amount),
        resinVolume: String(amount),
        quantity: String(runs),
        laborHours: file.laborHours,
        overheadPercentage: "0",
        markupPercentage: "0",
        selectedConsumableIds: file.consumableIds,
        filePath: file.filePath,
        washingTime: file.washingTime,
        curingTime: file.curingTime,
        isopropylCost: file.isopropylCost,
    };

    const isFdm = file.printType === "FDM";
    const error = isFdm ? validateFDMForm(form) : validateResinForm(form);
    if (error) return { error };

    const constant = (id: string) => inventory.constants.find(item => item.id === id)?.value;
    const inputs = {
        formData: form,
        material: primary,
        machine,
        electricityRate: constant("electricity") ?? 0,
        laborRate: constant("labor") ?? 0,
        gridGPerKWh: constant("grid_intensity"),
        failureRatePercent: constant("failRate"),
        wastePercent: Number(file.additionalWastePercent),
        consumables: inventory.constants.filter(item => isFlatConsumable(item) && file.consumableIds.includes(item.id)),
    };
    const filamentCostPerRun = materialRows.reduce((sum, row) =>
        sum + row.amount / 1000 * costPerBaseUnit(row.material, "FDM"), 0);
    const priced = isFdm ? calculateFDMQuote({ ...inputs, filamentCostPerRun }) : calculateResinQuote(inputs);
    const runningHours = parseTimeToHours(file.printTime);
    const expectedRuns = runs * failureFactor(inputs.failureRatePercent);
    const pricedHours = runningHours + (isFdm ? 0 : (Number(file.washingTime) + Number(file.curingTime)) / 60);
    const includedWaste = file.featureWeights?.waste;
    const quotedMaterials = materialRows.map(row => ({
        name: row.material.name, colour: row.colour,
        amount: row.amount * (1 + inputs.wastePercent / 100) * expectedRuns,
        unit: isFdm ? "g" as const : "mL" as const,
    }));
    return {
        quote: {
            ...priced,
            id: file.id,
            printFile: file,
            carbon: new Set(materialRows.map(row => row.material.id)).size > 1 ? undefined : priced.carbon,
            filePath: file.filePath,
            featureWeights: file.featureWeights,
        },
        printerHours: runningHours * runs,
        energyKWh: pricedHours * Math.max(0, effectiveWatts(machine)) / 1000 * expectedRuns,
        materials: quotedMaterials,
        // A mixed plate does not report which filament was purged. Use its weighted price.
        includedWasteCost: includedWaste !== undefined && includedWaste <= amount
            ? filamentCostPerRun * includedWaste / amount * expectedRuns
            : undefined,
    };
}

export function consolidatePrintFiles(files: PrintFileDraft[], settings: PrintFileSettings, inventory: PricingInventory) {
    const lines = files.map(file => priceFile(file, settings.setQuantity, inventory));
    const complete = lines.filter((line): line is Exclude<LineResult, { error: string }> => "quote" in line);
    const setQuantity = count(settings.setQuantity);
    const projectName = sanitizeText(settings.projectName);
    if (!files.length || complete.length !== files.length || !setQuantity ||
        !projectName || projectName.length > 100 ||
        !inRange(settings.laborHours, 1_000) || !inRange(settings.overheadPercentage, 1_000) ||
        !inRange(settings.markupPercentage, settings.pricingMode === "margin" ? 89.9 : 10_000) ||
        !inRange(settings.discountValue, settings.discountType === "amount" ? 100_000_000 : 100) ||
        !inRange(settings.shippingCost, 100_000_000)) {
        return { lines, quote: undefined };
    }

    const children = complete.map(line => line.quote);
    const totals = totalBatchQuotes(children);
    const master = buildBatchQuote(children, projectName, totals);
    const rates = inventory.constants;
    const extraLabor = Number(settings.laborHours || 0) * (rates.find(item => item.id === "labor")?.value ?? 0) * setQuantity;
    const orderConsumables = rates
        .filter(item => isFlatConsumable(item) && settings.consumableIds.includes(item.id))
        .map(({ name, value }) => ({ name, value }));
    const extraConsumables = orderConsumables.reduce((sum, item) => sum + item.value, 0) * setQuantity;
    const cents = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;
    const orderCost = master.subtotal + cents(extraLabor) + cents(extraConsumables);
    const pricing = pricePrintFileOrder(orderCost, setQuantity, settings, rates.find(item => item.id === "minimumCharge")?.value);
    const consumption = new Map<string, PrintFileTotals["materials"][number]>();
    for (const line of complete) {
        for (const entry of line.materials) {
            const key = JSON.stringify([entry.name, entry.colour, entry.unit]);
            const previous = consumption.get(key);
            consumption.set(key, { ...entry, amount: (previous?.amount ?? 0) + entry.amount });
        }
    }

    const quote: QuoteData = {
        ...master,
        ...pricing,
        quantity: setQuantity,
        carbon: children.every(child => !!child.carbon) ? master.carbon : undefined,
        laborCost: cents(master.laborCost + extraLabor),
        clientName: settings.clientName || master.clientName,
        customerId: settings.customerId,
        parameters: {
            ...master.parameters,
            ...(children.length === 1 ? {
                materialName: children[0].parameters.materialName,
                machineName: children[0].parameters.machineName,
            } : {}),
            consumables: orderConsumables,
            consumablesTotal: (totals.totalConsumablesCost + cents(extraConsumables)) / setQuantity,
        },
        printFileSettings: settings,
        printFileTotals: {
            printerHours: complete.reduce((sum, line) => sum + line.printerHours, 0),
            energyKWh: complete.reduce((sum, line) => sum + line.energyKWh, 0),
            materials: [...consumption.values()],
            includedWasteCost: complete.some(line => line.includedWasteCost !== undefined)
                ? cents(complete.reduce((sum, line) => sum + (line.includedWasteCost ?? 0), 0))
                : undefined,
        },
    };
    return { lines, quote };
}
