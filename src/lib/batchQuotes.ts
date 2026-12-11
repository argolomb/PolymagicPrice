import type { QuoteData } from "@/types/quote";
import { sumCarbonRecords } from "@/lib/carbon/carbonCalculator";

export function totalBatchQuotes(batchItems: readonly QuoteData[]) {
    return batchItems.reduce(
        (acc, item) => {
            const qty = item.quantity || 1;
            // Enforce a $100M ceiling on any cumulative batch value to prevent numerical noise/UI-breakage
            const CLAMP = 100000000;

            // IMPORTANT: every stored *Cost field is ALREADY multiplied by the item's quantity
            // (see calculateFDMQuote/calculateResinQuote). Multiplying by qty again here made
            // each component qty-times too large while grandTotal — which sums the already
            // multiplied totalPrice — stayed correct, so the batch never reconciled.
            const num = (value: number | undefined) => (Number.isFinite(value) ? (value as number) : 0);

            return {
                totalItems: Math.min(acc.totalItems + 1, 1000000),
                totalQuantity: Math.min(acc.totalQuantity + qty, 10000000),
                totalMaterialCost: Math.min(acc.totalMaterialCost + num(item.materialCost), CLAMP),
                totalMachineTimeCost: Math.min(acc.totalMachineTimeCost + num(item.machineTimeCost), CLAMP),
                totalElectricityCost: Math.min(acc.totalElectricityCost + num(item.electricityCost), CLAMP),
                totalLaborCost: Math.min(acc.totalLaborCost + num(item.laborCost), CLAMP),
                totalOverheadCost: Math.min(acc.totalOverheadCost + num(item.overheadCost), CLAMP),
                totalPaintingCost: Math.min(acc.totalPaintingCost + num(item.paintingCost), CLAMP),
                totalConsumablesCost: Math.min(
                    acc.totalConsumablesCost + num(item.parameters?.consumablesTotal as number | undefined) * qty,
                    CLAMP
                ),
                totalMarkup: Math.min(acc.totalMarkup + num(item.markup), CLAMP),
                totalMinimumTopUp: Math.min(acc.totalMinimumTopUp + num(item.minimumTopUp), CLAMP),
                totalDiscount: Math.min(acc.totalDiscount + num(item.discountAmount), CLAMP),
                totalShipping: Math.min(acc.totalShipping + num(item.shippingCost), CLAMP),
                grandTotal: Math.min(acc.grandTotal + num(item.totalPrice), CLAMP),
            };
        },
        {
            totalItems: 0,
            totalQuantity: 0,
            totalMaterialCost: 0,
            totalMachineTimeCost: 0,
            totalElectricityCost: 0,
            totalLaborCost: 0,
            totalOverheadCost: 0,
            totalPaintingCost: 0,
            totalConsumablesCost: 0,
            totalMarkup: 0,
            totalMinimumTopUp: 0,
            totalDiscount: 0,
            totalShipping: 0,
            grandTotal: 0,
        }
    );
}

export function buildBatchQuote(
    batchItems: readonly QuoteData[],
    projectName?: string,
    batchTotals = totalBatchQuotes(batchItems),
): QuoteData {
    // Sums of two-decimal figures carry float debris (37.650000000000006); the master is
    // stored the way every other quote is, to the cent.
    const cents = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;
    const sumOf = (pick: (i: QuoteData) => number | undefined) =>
        batchItems.reduce((acc, i) => acc + (Number.isFinite(pick(i)) ? (pick(i) as number) : 0), 0);
    if (batchItems.length === 0) {
        throw new Error("No items in batch to save");
    }

    // Aggregate everything into a master quote
    const mergedProjectNames = batchItems.map(i => i.projectName).join(' and ');
    const masterWeight = projectName || mergedProjectNames;

    const masterQuote: QuoteData = {
        projectName: masterWeight,
        clientName: batchItems[0]?.clientName || "Valued Customer",
        printType: batchItems.every(i => i.printType === batchItems[0].printType) ? batchItems[0].printType : "FDM", // Default to FDM if mixed
        printColour: batchItems.length === 1 ? batchItems[0].printColour : "Multiple",
        materialCost: cents(batchTotals.totalMaterialCost),
        machineTimeCost: cents(batchTotals.totalMachineTimeCost),
        electricityCost: cents(batchTotals.totalElectricityCost),
        laborCost: cents(batchTotals.totalLaborCost),
        overheadCost: cents(batchTotals.totalOverheadCost),
        markup: cents(batchTotals.totalMarkup),
        paintingCost: cents(batchTotals.totalPaintingCost),
        // Painting and consumables were missing here, so the master quote's subtotal
        // did not account for costs that were already inside each item's total.
        subtotal: cents(batchTotals.totalMaterialCost
            + batchTotals.totalMachineTimeCost
            + batchTotals.totalElectricityCost
            + batchTotals.totalLaborCost
            + batchTotals.totalPaintingCost
            + batchTotals.totalConsumablesCost
            + batchTotals.totalOverheadCost),
        ...(batchTotals.totalMinimumTopUp > 0 ? { minimumTopUp: cents(batchTotals.totalMinimumTopUp) } : {}),
        ...(batchTotals.totalDiscount > 0 ? { discountAmount: cents(batchTotals.totalDiscount) } : {}),
        ...(batchTotals.totalShipping > 0 ? { shippingCost: cents(batchTotals.totalShipping) } : {}),
        totalPrice: cents(batchTotals.grandTotal),
        quantity: 1, // The batch itself is 1 order
        unitPrice: cents(batchTotals.grandTotal),
        // The master's footprint is the sum of its items'. Without it every batch was
        // invisible to the carbon dashboard until production finished each child.
        carbon: sumCarbonRecords(batchItems.map(i => i.carbon)),
        failedUnits: sumOf(i => i.failedUnits) || undefined,
        parameters: {
            materialName: "Batch Consists of Multiple Materials",
            machineName: "Multiple Machines",
            // summariseQuote reads consumables from here, and every summary of a batch was
            // therefore short by exactly this figure while the quote's own `subtotal` above
            // included it. The master's quantity is 1, so this is the whole batch's total.
            consumablesTotal: batchTotals.totalConsumablesCost,
        },
        isBatch: true,
        batchItems: [...batchItems],
        status: 'PENDING',
        priority: 'Medium',
    };

    return masterQuote;
}
