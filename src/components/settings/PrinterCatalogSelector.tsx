import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { getPrinterCatalog, PRINTER_CATALOG_SOURCE, updatePrinterCatalog, type PrinterCatalog } from "@/lib/printerCatalog";
import { catalogMachineFields, searchPrinterCatalog, type PrinterCatalogEntry } from "@/lib/printerCatalog/normalize";

const ALL = "all";
const FILTER_PREFIX = "filter:";

interface CatalogFilterProps {
    id: string;
    label: string;
    value: string;
    options: string[];
    onChange: (value: string) => void;
}

function CatalogFilter({ id, label, value, options, onChange }: CatalogFilterProps) {
    return (
        <div className="min-w-0 space-y-1">
            <Label htmlFor={id}>{label}</Label>
            <Select value={value} onValueChange={onChange}>
                <SelectTrigger id={id}><SelectValue /></SelectTrigger>
                <SelectContent>
                    <SelectItem value={ALL}>All</SelectItem>
                    {options.map(option => <SelectItem key={option} value={`${FILTER_PREFIX}${option}`}>{option}</SelectItem>)}
                </SelectContent>
            </Select>
        </div>
    );
}

function buildSize(entry: PrinterCatalogEntry) {
    const { x, y, z } = entry.dimensionsMm;
    if (x !== undefined && y !== undefined && z !== undefined) return `${x} × ${y} × ${z} mm`;
    if (entry.reportedVolumeCm3 !== undefined) return `${entry.reportedVolumeCm3.toLocaleString()} cm³ reported`;
    return undefined;
}

function specification(label: string, amount: number | undefined, unit: string) {
    return amount === undefined ? null : (
        <div key={`${label}:${unit}`}>
            <dt className="text-muted-foreground">{label}</dt>
            <dd>{amount.toLocaleString(undefined, { maximumFractionDigits: 3 })} {unit}</dd>
        </div>
    );
}

export function PrinterCatalogReference({ entry }: { entry: PrinterCatalogEntry }) {
    const { specs, dimensionsMm } = entry;
    const volume = entry.calculatedVolumeCm3 ?? entry.reportedVolumeCm3;
    return (
        <section aria-label="Catalog specifications" className="space-y-2 rounded-md border bg-muted/30 p-3 text-sm">
            <h3 className="font-medium">Catalog reference · {entry.fullName}</h3>
            <p className="text-muted-foreground">{[entry.manufacturer, entry.model, entry.technology, entry.status, entry.releaseYear].filter(Boolean).join(" · ")}</p>
            <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {specification("Build X", dimensionsMm.x, "mm")}
                {specification("Build Y", dimensionsMm.y, "mm")}
                {specification("Build Z", dimensionsMm.z, "mm")}
                {specification(entry.calculatedVolumeCm3 === undefined ? "Reported volume" : "Calculated volume", volume, "cm³")}
                {specification("Nozzle diameter", specs.nozzleDiameterMm, "mm")}
                {specification("Maximum print speed", specs.maxSpeedMmPerSecond, "mm/s")}
                {specification("Typical nozzle temperature", specs.typicalNozzleTempC, "°C")}
                {specification("Typical bed temperature", specs.typicalBedTempC, "°C")}
                {specification("Horizontal resolution", specs.resolutionXPx, "px")}
                {specification("Vertical resolution", specs.resolutionYPx, "px")}
                {specification("Pixel size", specs.pixelSizeUm, "µm")}
                {specification("Reference power", specs.referencePowerW, "W")}
                {specification("Heater power", specs.heaterPowerW, "W")}
                {specification("Reference price", entry.referencePrice.USD, "USD")}
                {specification("Reference price", entry.referencePrice.EUR, "EUR")}
                {specification("Estimated annual maintenance", entry.annualMaintenance.EUR, "EUR/year")}
            </dl>
            {entry.sources.length > 0 && <p className="break-words text-xs text-muted-foreground">Data sources · {entry.sources.join(", ")}</p>}
            <p className="text-xs text-muted-foreground">
                Enter your own average draw for pricing. Use the measured field if you measured it. Catalog prices and maintenance figures are reference values in their original currency.
            </p>
        </section>
    );
}

interface PrinterCatalogSelectorProps {
    onSelect: (entry: PrinterCatalogEntry) => void;
    onAddManually: () => void;
}

export function PrinterCatalogSelector({ onSelect, onAddManually }: PrinterCatalogSelectorProps) {
    const [catalog, setCatalog] = useState<PrinterCatalog>();
    const [query, setQuery] = useState("");
    const [manufacturer, setManufacturer] = useState(ALL);
    const [technology, setTechnology] = useState(ALL);
    const [updating, setUpdating] = useState(false);
    const [status, setStatus] = useState("");
    const [error, setError] = useState("");

    useEffect(() => {
        let active = true;
        void getPrinterCatalog().then(
            loaded => { if (active) setCatalog(loaded); },
            () => { if (active) setError("The printer catalog could not be loaded."); },
        );
        return () => { active = false; };
    }, []);

    async function refresh() {
        setUpdating(true);
        setStatus("");
        setError("");
        try {
            setCatalog(await updatePrinterCatalog());
            setManufacturer(ALL);
            setTechnology(ALL);
            setStatus("Printer catalog updated.");
        } catch (failure) {
            setError(failure instanceof Error ? failure.message : "Printer catalog update failed.");
        } finally {
            setUpdating(false);
        }
    }

    const entries = catalog?.entries ?? [];
    const manufacturers = [...new Set(entries.map(entry => entry.manufacturer))].sort((a, b) => a.localeCompare(b));
    const technologies = [...new Set(entries.map(entry => entry.technology))].sort();
    const results = searchPrinterCatalog(entries, {
        query,
        manufacturer: manufacturer === ALL ? undefined : manufacturer.slice(FILTER_PREFIX.length),
        technology: technology === ALL ? undefined : technology.slice(FILTER_PREFIX.length),
    });

    return (
        <div className="min-w-0 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3 rounded-md border p-3">
                <div className="text-sm">
                    <a href={PRINTER_CATALOG_SOURCE.repository} target="_blank" rel="noreferrer" className="font-medium underline underline-offset-2">
                        {PRINTER_CATALOG_SOURCE.name}
                    </a>
                    {catalog && (
                        <p className="text-xs text-muted-foreground">
                            {catalog.entries.length} {catalog.entries.length === 1 ? "model" : "models"} · {catalog.isBundled ? "Bundled copy" : "Last updated"}{" "}
                            <time dateTime={catalog.importedAt}>
                                {new Date(catalog.importedAt).toLocaleDateString(undefined, catalog.isBundled ? { timeZone: "UTC" } : undefined)}
                            </time>
                        </p>
                    )}
                    <a href={`${import.meta.env.BASE_URL}THIRD_PARTY_NOTICES.md`} target="_blank" rel="noreferrer" className="text-xs text-muted-foreground underline">
                        Data licenses and attribution
                    </a>
                </div>
                <Button type="button" variant="outline" size="sm" onClick={() => void refresh()} disabled={updating || (!catalog && !error)}>
                    {updating ? "Updating catalog…" : "Update Printer Catalog"}
                </Button>
            </div>
            {status && <p role="status" className="text-sm text-muted-foreground">{status}</p>}
            {error && <p role="alert" className="text-sm text-destructive">{error}{catalog && " The previous catalog is still available."}</p>}
            {!catalog && !error && <p role="status" className="text-sm">Loading printer catalog…</p>}
            {catalog && (
                <>
                    <div className="space-y-1">
                        <Label htmlFor="catalog-search">Search by manufacturer or model</Label>
                        <Input id="catalog-search" type="search" value={query} onChange={event => setQuery(event.target.value)} />
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                        <CatalogFilter id="catalog-manufacturer" label="Manufacturer" value={manufacturer} options={manufacturers} onChange={setManufacturer} />
                        <CatalogFilter id="catalog-technology" label="Technology" value={technology} options={technologies} onChange={setTechnology} />
                    </div>
                    <p role="status" className="text-sm text-muted-foreground">
                        {results.length === 0 ? "0 results. Try another search or add the machine manually." : `${results.length} ${results.length === 1 ? "result" : "results"}`}
                    </p>
                    <ul className="max-h-[35dvh] divide-y overflow-y-auto rounded-md border empty:hidden" aria-label="Printer models">
                        {results.map(entry => {
                            const available = !!catalogMachineFields(entry);
                            return (
                                <li key={entry.id} className="flex items-center justify-between gap-3 p-3">
                                    <div>
                                        <p className="text-sm font-medium">{entry.fullName}</p>
                                        <p className="text-xs text-muted-foreground">
                                            {[entry.technology, buildSize(entry), entry.specs.referencePowerW === undefined ? undefined : `${entry.specs.referencePowerW} W reference`].filter(Boolean).join(" · ")}
                                        </p>
                                    </div>
                                    {available ? (
                                        <Button type="button" size="sm" variant="outline" aria-label={`Select ${entry.fullName}`} onClick={() => onSelect(entry)}>
                                            Select
                                        </Button>
                                    ) : (
                                        <span className="text-right text-xs text-muted-foreground">Unsupported technology</span>
                                    )}
                                </li>
                            );
                        })}
                    </ul>
                </>
            )}
            <div className="flex justify-end">
                <Button type="button" variant="outline" onClick={onAddManually}>Add Manually</Button>
            </div>
        </div>
    );
}
