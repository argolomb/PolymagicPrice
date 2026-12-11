import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { parsePrintFile } from "./printFileImport";
import { readZipText } from "./boundedZip";
import { readGcodeRegions } from "./printMetadataRegions";

const printTime = "; estimated printing time (normal mode) = 1h 30m\n";
const grams = "; filament used [g] = 4, 6\n";

async function archive(entries: Record<string, string>) {
    const zip = new JSZip();
    for (const [name, content] of Object.entries(entries)) zip.file(name, content);
    return await zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE" });
}

describe("print metadata import", () => {
    it("reads a single G-code and reports its reading and parsing phases", async () => {
        const phases: string[] = [];
        const { result } = await parsePrintFile(new File([printTime, grams], "one.gcode"), phase => phases.push(phase));
        expect(result).toMatchObject({
            printType: "FDM",
            metadata: { printTimeHours: 1.5, filamentWeightGrams: 10, filamentGramsByTool: [4, 6] },
        });
        expect(phases).toEqual(["Reading", "Parsing"]);
    });

    it("reads complete metadata lines from the head and footer of a large file", async () => {
        const big = new Blob([printTime, "G1 X123 Y456\n".repeat(400_000), grams]);
        const regions = await readGcodeRegions(big);
        expect(regions.startsWith(printTime)).toBe(true);
        expect(regions.endsWith(grams)).toBe(true);
        expect(regions.length).toBeLessThan(big.size);
        const { result } = await parsePrintFile(new File([big], "large.gco"));
        expect(result.metadata).toMatchObject({ printTimeHours: 1.5, filamentWeightGrams: 10 });
    });

    it("reads 3MF metadata, ignores model and texture payloads, and supports mixed formats", async () => {
        const zipped = new File([await archive({
            "Metadata/plate_1.gcode": printTime + grams,
            "3D/3dmodel.model": "large geometry".repeat(500_000),
            "Textures/large.png": "unused texture".repeat(500_000),
        })], "plate.3mf");
        const metadata = new File([await archive({
            "Metadata/plate_1.json": JSON.stringify({ prediction: 1234, weight: 22 }),
        })], "metadata.3mf");
        const files = [new File([printTime, grams], "one.g"), zipped, metadata];
        const results = [];
        for (const file of files) results.push((await parsePrintFile(file)).result.metadata);
        expect(results[0]).toMatchObject({ printTimeHours: 1.5, filamentWeightGrams: 10 });
        expect(results[1]).toMatchObject({ printTimeHours: 1.5, filamentWeightGrams: 10, hasModelGeometry: true });
        expect(results[2]).toMatchObject({ printTimeHours: 0.34, filamentWeightGrams: 22 });
        expect(results[1]).not.toHaveProperty("surfaceAreaMm2");
    });

    it("retains resin support and rejects invalid or ambiguous files without stopping later requests", async () => {
        const resin = new File([await archive({ "config.ini": "printTime = 3600\nusedMaterial = 40\n" })], "part.sl1s");
        await expect(parsePrintFile(new File(["invalid"], "part.3mf"))).rejects.toThrow();
        await expect(parsePrintFile(new File([await archive({
            "Metadata/plate_1.gcode": printTime + grams, "Metadata/plate_2.gcode": printTime + grams,
        })], "mixed-plates.3mf"))).rejects.toThrow(/multiple sliced plates/);
        await expect(parsePrintFile(new File([grams], "part.txt"))).rejects.toThrow(/Unsupported/);
        await expect(parsePrintFile(new File([], "part.gcode"))).rejects.toThrow(/empty/);
        expect((await parsePrintFile(resin)).result).toMatchObject({ printType: "Resin", metadata: { printTimeHours: 1, resinVolumeMl: 40 } });
    });

    it("limits actual inflated bytes", async () => {
        const zip = await JSZip.loadAsync(await archive({ "meta.json": "x".repeat(10_000) }));
        await expect(readZipText(zip.files["meta.json"], 64)).rejects.toThrow(/decompression limit/);
    });
});
