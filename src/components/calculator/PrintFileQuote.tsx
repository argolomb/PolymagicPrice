import { useEffect, useMemo, useRef, useState } from "react";
import { Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ClientSelector } from "@/components/shared/ClientSelector";
import { useCurrency } from "@/hooks/useCurrency";
import { useCalculatorData } from "@/hooks/useCalculatorData";
import { importDiagnostic, usePrintFileImport, type ImportDestination } from "@/hooks/usePrintFileImport";
import { consolidatePrintFiles, defaultPrintFileSettings, makePrintFileDraft, requiredPrintRuns } from "@/lib/printFileQuotes";
import { PRINT_FILE_ACCEPT, type ImportedPrintData } from "@/lib/parsers/printFileImport";
import { isFlatConsumable } from "@/lib/quoteCalculations";
import type { PrintFileDraft, PrintFileSettings, QuoteData } from "@/types/quote";
import { AdjustmentsFields } from "./AdjustmentsFields";
import { ConsumablesSelector } from "./ConsumablesSelector";
import { FormFieldRow, SelectField, TextField } from "./FormField";

interface Props {
    initialQuote?: QuoteData;
    onQuote: (quote: QuoteData | undefined, hasFiles: boolean) => void;
    onSingleFile: (data: ImportedPrintData) => void;
}

type TextProps = {
    id: string;
    label: string;
    value: string;
    onChange: (value: string) => void;
    number?: boolean;
    placeholder?: string;
};

function Field({ id, label, value, onChange, number, placeholder }: TextProps) {
    return (
        <FormFieldRow label={label} htmlFor={id}>
            <TextField id={id} name={id} type={number ? "number" : "text"} min={number ? 0 : undefined}
                step={number ? "any" : undefined} value={value} onChange={onChange} placeholder={placeholder} />
        </FormFieldRow>
    );
}

export function PrintFileQuote({ initialQuote, onQuote, onSingleFile }: Props) {
    const fdm = useCalculatorData({ printType: "FDM" });
    const resin = useCalculatorData({ printType: "Resin" });
    const { formatPrice, inputSymbol } = useCurrency();
    const inventory = useMemo(() => ({
        materials: [...fdm.materials, ...resin.materials],
        machines: [...fdm.machines, ...resin.machines],
        constants: fdm.allConstants,
    }), [fdm.materials, resin.materials, fdm.machines, resin.machines, fdm.allConstants]);
    const consumables = useMemo(() => inventory.constants.filter(item => item.is_visible !== false && isFlatConsumable(item)).map(item => ({ ...item, unit: item.unit ?? "" })), [inventory.constants]);

    const [files, setFiles] = useState<PrintFileDraft[]>(() => initialQuote?.batchItems?.flatMap(item => item.printFile ? [item.printFile] : []) ?? []);
    const [settings, setSettings] = useState<PrintFileSettings | undefined>(initialQuote?.printFileSettings);
    const [expanded, setExpanded] = useState<string>();
    const [selectionError, setSelectionError] = useState("");
    const [dragging, setDragging] = useState(false);
    const container = useRef<HTMLDivElement>(null);
    const input = useRef<HTMLInputElement>(null);
    const picker = useRef<ImportDestination | undefined>();
    const dragDepth = useRef(0);

    const { statuses, cancel, enqueue } = usePrintFileImport((filename, result, destination, path) => {
        if (destination.kind === "legacy") {
            onSingleFile(result.printType === "FDM"
                ? { ...result, metadata: { ...result.metadata, fileName: filename.replace(/\.[^.]+$/, ""), filePath: path } }
                : { ...result, metadata: { ...result.metadata, fileName: filename, filePath: path } });
            return;
        }

        const draft = makePrintFileDraft(
            destination.kind === "replace" ? destination.id : crypto.randomUUID(),
            filename, result, inventory.materials, inventory.machines, path,
        );
        setFiles(current => destination.kind === "replace"
            ? current.map(file => file.id === destination.id ? draft : file)
            : [...current, draft]);
        if (destination.kind === "add") {
            const defaults = defaultPrintFileSettings(fdm.findConstantValue("markup") ?? 20, fdm.findConstantValue("overhead"));
            setSettings(current => current ?? { ...defaults, projectName: draft.name.replace(/\.[^.]+$/, "") || draft.name });
        }
        setExpanded(draft.id);
    });

    const busy = statuses.some(status => status.phase === "Pending" || status.phase === "Reading" || status.phase === "Parsing");
    useEffect(() => {
        if (!import.meta.env.DEV || !busy || typeof PerformanceObserver === "undefined" ||
            !PerformanceObserver.supportedEntryTypes?.includes("longtask")) return;
        const observer = new PerformanceObserver(list => {
            for (const entry of list.getEntries()) importDiagnostic("long task", {
                durationMs: entry.duration, startedAtMs: entry.startTime, thread: "main",
            });
        });
        observer.observe({ type: "longtask" });
        return () => observer.disconnect();
    }, [busy]);

    const composition = useMemo(() => {
        if (!settings || !files.length) return undefined;
        const started = performance.now();
        const result = consolidatePrintFiles(files, settings, inventory);
        importDiagnostic("consolidated", { files: files.length, durationMs: performance.now() - started, thread: "main" });
        return result;
    }, [files, settings, inventory]);
    useEffect(() => {
        onQuote(busy ? undefined : composition?.quote, files.length > 0 || !!initialQuote);
    }, [composition, files.length, initialQuote, onQuote, busy]);

    useEffect(() => {
        const element = input.current;
        const onCancel = () => {
            picker.current = undefined;
            importDiagnostic("picker cancelled");
        };
        element?.addEventListener("cancel", onCancel);
        return () => element?.removeEventListener("cancel", onCancel);
    }, []);

    useEffect(() => {
        if (initialQuote) container.current?.scrollIntoView({ block: "start" });
    }, [initialQuote]);

    const queueSelection = (selected: File[], destination: ImportDestination) => {
        setSelectionError(enqueue(selected, destination) ?? "");
    };

    const openPicker = (destination: ImportDestination) => {
        const element = input.current;
        if (!element || picker.current) return;
        picker.current = destination;
        element.value = "";
        importDiagnostic("picker opened", { mode: destination.kind });
        try {
            if (typeof element.showPicker === "function") element.showPicker();
            else element.click();
        } catch (error) {
            picker.current = undefined;
            importDiagnostic("picker failed", { message: error instanceof Error ? error.message : undefined });
            setSelectionError("The file picker could not open. Try dropping the files here.");
        }
    };

    function updateSettings<K extends keyof PrintFileSettings>(key: K, value: PrintFileSettings[K]) {
        setSettings(previous => previous && ({ ...previous, [key]: value }));
    }

    function updateFile(id: string, update: Partial<PrintFileDraft>) {
        setFiles(previous => previous.map(file => file.id === id ? { ...file, ...update } : file));
    }

    const totals = composition?.quote?.printFileTotals;
    return (
        <Card ref={container} className="space-y-4 p-4 sm:p-6">
            <section className={`space-y-3 rounded-md border border-dashed p-4 ${dragging ? "border-primary bg-primary/5" : ""}`}
                aria-label="Print file drop zone"
                onDragEnter={event => {
                    if (!event.dataTransfer.types.includes("Files")) return;
                    event.preventDefault();
                    dragDepth.current++;
                    setDragging(true);
                }}
                onDragOver={event => { if (event.dataTransfer.types.includes("Files")) event.preventDefault(); }}
                onDragLeave={() => { dragDepth.current = Math.max(0, dragDepth.current - 1); if (!dragDepth.current) setDragging(false); }}
                onDrop={event => {
                    event.preventDefault();
                    dragDepth.current = 0;
                    setDragging(false);
                    queueSelection(Array.from(event.dataTransfer.files), { kind: "add" });
                }}>
                <h2 className="font-semibold">{initialQuote ? "Edit Print Files" : "Print Files"}</h2>
                <p className="text-sm text-muted-foreground">Drop sliced files here or add them to the same quote. Each file describes one print run.</p>
                <input ref={input} type="file" multiple accept={PRINT_FILE_ACCEPT} hidden aria-label="Select print files"
                    onChange={event => {
                        const destination = picker.current ?? { kind: "add" };
                        picker.current = undefined;
                        const selected = Array.from(event.currentTarget.files ?? []);
                        event.currentTarget.value = "";
                        importDiagnostic("picker confirmed", { files: selected.map(file => ({ name: file.name, bytes: file.size })) });
                        if (selected.length) queueSelection(selected, destination);
                    }} />
                <div className="flex flex-wrap gap-2">
                    <Button variant="outline" onClick={() => openPicker({ kind: "add" })}><Upload className="size-4" /> Add Print File</Button>
                    {!files.length && !initialQuote && (
                        <Button variant="ghost" onClick={() => openPicker({ kind: "legacy" })} disabled={busy}>
                            Import into single-file calculator
                        </Button>
                    )}
                </div>
                {selectionError && <p role="alert" className="text-sm text-destructive">{selectionError}</p>}
            </section>
            {!!statuses.length && (
                <ul className="space-y-1 text-sm" aria-label="Import queue" aria-live="polite">
                    {statuses.map(item => {
                        const inProgress = item.phase === "Pending" || item.phase === "Reading" || item.phase === "Parsing";
                        return (
                            <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 rounded border px-3 py-1">
                                <span className="break-all">{item.name} · {item.phase}{item.error ? ` · ${item.error}` : ""}</span>
                                {inProgress && <Button size="sm" variant="ghost" onClick={() => cancel(item.id)} aria-label={`Cancel ${item.name}`}>Cancel</Button>}
                            </li>
                        );
                    })}
                </ul>
            )}
            {settings && (files.length > 0 || initialQuote) && (
                <>
                    <div className="grid gap-3 sm:grid-cols-2">
                        <Field id="print-file-project" label="Project name" value={settings.projectName} onChange={value => updateSettings("projectName", value)} />
                        <Field id="print-file-sets" label="Commercial sets" number value={settings.setQuantity} onChange={value => updateSettings("setQuantity", value)} />
                    </div>
                    <p className="text-sm text-muted-foreground">{files.length} print {files.length === 1 ? "file" : "files"} · One component from each file per commercial set.</p>
                    {files.map((file, index) => {
                        const id = `print-file-${file.id}`;
                        const isOpen = expanded === file.id;
                        const result = composition?.lines[index];
                        const priced = result && "quote" in result ? result.quote : undefined;
                        const set = file.printType === "FDM" ? fdm : resin;
                        const unit = file.printType === "FDM" ? "g" : "mL";
                        const required = requiredPrintRuns(settings.setQuantity, file.partsPerRun);
                        return (
                            <section key={file.id} className="space-y-3 rounded-md border p-3" aria-label={file.name}>
                                <div className="flex flex-wrap items-start justify-between gap-2">
                                    <div className="min-w-0">
                                        <h3 className="break-all font-medium">{file.name}</h3>
                                        <p className="text-sm text-muted-foreground">
                                            {set.machines.find(machine => machine.id === file.machineId)?.name || "Select machine"}
                                            {" · "}{file.printTime || "—"} h/run
                                            {" · "}{file.materials.reduce((sum, row) => sum + (Number(row.amount) || 0), 0)} {unit}/run
                                            {" · "}{file.runs || required || "—"} runs
                                            {" · "}{file.partsPerRun || "—"} parts/run
                                            {priced ? ` · ${formatPrice(priced.totalPrice)}` : ""}
                                            {" · "}Completed
                                        </p>
                                    </div>
                                    <div className="flex flex-wrap gap-1">
                                        <Button size="sm" variant="outline" onClick={() => setExpanded(isOpen ? undefined : file.id)}
                                            aria-expanded={isOpen} aria-controls={id}>{isOpen ? "Hide details" : "Edit"}</Button>
                                        <Button size="sm" variant="outline" onClick={() => openPicker({ kind: "replace", id: file.id })}>Replace</Button>
                                        <Button size="sm" variant="ghost" onClick={() => setFiles(previous => previous.filter(item => item.id !== file.id))}>Remove</Button>
                                    </div>
                                </div>
                                {result && "error" in result && <p className="text-sm text-destructive">{result.error}</p>}
                                {isOpen && (
                                    <div id={id} className="space-y-3">
                                        <div className="grid gap-3 sm:grid-cols-2">
                                            <Field id={id + "-name"} label="File display name" value={file.name} onChange={name => updateFile(file.id, { name })} />
                                            <FormFieldRow label="Printer" htmlFor={id + "-machine"}>
                                                <SelectField id={id + "-machine"} name="printer" value={file.machineId}
                                                    onChange={machineId => updateFile(file.id, { machineId })} placeholder="Select machine"
                                                    options={set.machines.map(machine => ({ id: machine.id, label: machine.name }))} />
                                            </FormFieldRow>
                                            <Field id={id + "-time"} label="Print time per run (hours or H:MM)" value={file.printTime} onChange={printTime => updateFile(file.id, { printTime })} />
                                            <Field id={id + "-parts"} label="Parts per run" number value={file.partsPerRun} onChange={partsPerRun => updateFile(file.id, { partsPerRun })} />
                                            <Field id={id + "-runs"} label="Print runs" number placeholder={required ? `${required} (automatic)` : "Automatic"} value={file.runs} onChange={runs => updateFile(file.id, { runs })} />
                                            <Field id={id + "-labor"} label="Labor per run (hours)" number value={file.laborHours} onChange={laborHours => updateFile(file.id, { laborHours })} />
                                            <Field id={id + "-waste"} label="Additional waste per run (%)" number value={file.additionalWastePercent}
                                                onChange={additionalWastePercent => updateFile(file.id, { additionalWastePercent })} />
                                            {file.printType === "Resin" && (
                                                <>
                                                    <Field id={id + "-wash"} label="Wash per run (minutes)" number value={file.washingTime} onChange={washingTime => updateFile(file.id, { washingTime })} />
                                                    <Field id={id + "-cure"} label="Cure per run (minutes)" number value={file.curingTime} onChange={curingTime => updateFile(file.id, { curingTime })} />
                                                    <Field id={id + "-ipa"} label="Isopropyl per run" number value={file.isopropylCost} onChange={isopropylCost => updateFile(file.id, { isopropylCost })} />
                                                </>
                                            )}
                                        </div>
                                        <p className="text-xs text-muted-foreground">Slicer totals already include any purge and supports reported as part of total consumption.</p>
                                        {file.estimatedWeight && <p className="text-xs text-muted-foreground">The slicer reported length. Review the estimated weight for your filament.</p>}
                                        {file.featureWeights?.waste !== undefined && (
                                            <p className="text-sm">Included waste per run · {file.featureWeights.waste} g</p>
                                        )}
                                        {file.materials.map((row, materialIndex) => {
                                            const materialId = `${id}-material-${materialIndex}`;
                                            const updateMaterial = (change: Partial<typeof row>) => updateFile(file.id, {
                                                materials: file.materials.map((item, current) => current === materialIndex ? { ...item, ...change } : item),
                                            });
                                            return (
                                                <div key={materialId} className="grid items-start gap-2 rounded border p-2 sm:grid-cols-3">
                                                    <FormFieldRow label={`Material ${materialIndex + 1}`} htmlFor={materialId}>
                                                        <SelectField id={materialId} name="material" value={row.materialId} placeholder="Select material"
                                                            onChange={material => updateMaterial({ materialId: material })}
                                                            options={set.materials.map(item => ({ id: item.id, label: item.name }))} />
                                                    </FormFieldRow>
                                                    <Field id={materialId + "-color"} label="Color" value={row.colour} onChange={colour => updateMaterial({ colour })} />
                                                    <Field id={materialId + "-amount"} label={`Per run (${unit})`} number value={row.amount} onChange={amount => updateMaterial({ amount })} />
                                                    {file.materials.length > 1 && (
                                                        <Button size="sm" variant="ghost" onClick={() => updateFile(file.id, {
                                                            materials: file.materials.filter((_, current) => current !== materialIndex),
                                                        })}>Remove material</Button>
                                                    )}
                                                </div>
                                            );
                                        })}
                                        {file.printType === "FDM" && file.materials.length < 32 && (
                                            <Button size="sm" variant="outline" onClick={() => updateFile(file.id, {
                                                materials: [...file.materials, { materialId: set.materials[0]?.id ?? "", colour: "", amount: "" }],
                                            })}>Add filament</Button>
                                        )}
                                        <FormFieldRow label="Consumables per run" htmlFor={id + "-consumables"}>
                                            <ConsumablesSelector id={id + "-consumables"} items={consumables} selectedIds={file.consumableIds.filter(selected => consumables.some(item => item.id === selected))}
                                                onChange={consumableIds => updateFile(file.id, { consumableIds })} />
                                        </FormFieldRow>
                                        {priced && <p className="text-sm text-muted-foreground">
                                            Material {formatPrice(priced.materialCost)} · Machine {formatPrice(priced.machineTimeCost)} · Electricity {formatPrice(priced.electricityCost)}
                                            {" · "}Labor {formatPrice(priced.laborCost)} · Consumables {formatPrice((priced.parameters.consumablesTotal ?? 0) * priced.quantity)}
                                        </p>}
                                    </div>
                                )}
                            </section>
                        );
                    })}
                    <details className="space-y-3 rounded-md border p-3">
                        <summary className="cursor-pointer font-medium">Order pricing</summary>
                        <ClientSelector value={settings.customerId} onSelect={customer => setSettings(previous => previous && ({
                            ...previous, customerId: customer?.id, clientName: customer?.name,
                        }))} />
                        <Field id="print-file-order-labor" label="Assembly labor per set (hours)" number value={settings.laborHours} onChange={value => updateSettings("laborHours", value)} />
                        <FormFieldRow label="Order consumables per set" htmlFor="print-file-order-consumables">
                            <ConsumablesSelector id="print-file-order-consumables" items={consumables} selectedIds={settings.consumableIds.filter(selected => consumables.some(item => item.id === selected))}
                                onChange={value => updateSettings("consumableIds", value)} />
                        </FormFieldRow>
                        <Field id="print-file-order-overhead" label="Order overhead (%)" number value={settings.overheadPercentage} onChange={value => updateSettings("overheadPercentage", value)} />
                        <AdjustmentsFields idPrefix="print-file-order" formData={settings} onChange={updateSettings} currencySymbol={inputSymbol} />
                    </details>
                    {totals && composition.quote && (
                        <section className="space-y-2 rounded-md border bg-muted/30 p-3 text-sm" aria-label="Print file totals">
                            <p>{totals.printerHours.toLocaleString(undefined, { maximumFractionDigits: 2 })} printer-hours (combined machine time) · {totals.energyKWh.toLocaleString(undefined, { maximumFractionDigits: 3 })} kWh estimated for pricing</p>
                            <p>Production cost per set {formatPrice(composition.quote.subtotal / composition.quote.quantity)} · Profit {formatPrice(composition.quote.totalPrice - (composition.quote.shippingCost ?? 0) - composition.quote.subtotal)}
                                {" · "}Margin {composition.quote.totalPrice > (composition.quote.shippingCost ?? 0)
                                    ? `${((1 - composition.quote.subtotal / (composition.quote.totalPrice - (composition.quote.shippingCost ?? 0))) * 100).toFixed(1)}%`
                                    : "—"}</p>
                            <p className="text-muted-foreground">Machine cost uses each printer’s hourly rate, including depreciation and maintenance added to that rate.</p>
                            {totals.includedWasteCost !== undefined && <p>Estimated waste cost already included · {formatPrice(totals.includedWasteCost)}</p>}
                            <ul className="space-y-1">
                                {totals.materials.map(row => <li key={JSON.stringify([row.name, row.colour, row.unit])}>{row.name}{row.colour ? ` · ${row.colour}` : ""} · {row.amount.toLocaleString(undefined, { maximumFractionDigits: 2 })} {row.unit}</li>)}
                            </ul>
                        </section>
                    )}
                    {!composition?.quote && !busy && files.length > 0 && <p className="text-sm text-muted-foreground">Complete the file and order settings to calculate the quote.</p>}
                </>
            )}
        </Card>
    );
}
