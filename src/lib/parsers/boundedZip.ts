import type JSZip from "jszip";
import { joinGcodeRegions, METADATA_HEAD_BYTES, METADATA_TAIL_BYTES } from "./printMetadataRegions";

const MIB = 1024 * 1024;
export const ZIP_METADATA_LIMIT = 4 * MIB;
const ZIP_GCODE_LIMIT = 100 * MIB;

// JSZip exposes internalStream in browsers, but its declarations only include nodeStream.
type StreamableEntry = JSZip.JSZipObject & {
    internalStream(type: "uint8array"): JSZip.JSZipStreamHelper<Uint8Array>;
};

/** Enforce the limit on emitted bytes, regardless of the size advertised by the ZIP entry. */
export function streamZipEntry(
    entry: JSZip.JSZipObject,
    limit: number,
    consume: (chunk: Uint8Array) => void,
): Promise<void> {
    if ((Number(entry.unixPermissions) & 0xf000) === 0xa000) {
        return Promise.reject(new Error("Archive contains a symbolic link instead of metadata."));
    }
    return new Promise((resolve, reject) => {
        let bytes = 0;
        let stopped = false;
        const stream = (entry as StreamableEntry).internalStream("uint8array");
        stream.on("data", chunk => {
            if (stopped) return;
            bytes += chunk.byteLength;
            if (bytes > limit) {
                stopped = true;
                stream.pause();
                reject(new Error("An archive entry exceeds the decompression limit."));
                return;
            }
            consume(chunk);
        });
        stream.on("end", resolve);
        stream.on("error", reject);
        stream.resume();
    });
}

export async function readZipText(entry: JSZip.JSZipObject, limit = ZIP_METADATA_LIMIT): Promise<string> {
    const decoder = new TextDecoder();
    let text = "";
    await streamZipEntry(entry, limit, chunk => { text += decoder.decode(chunk, { stream: true }); });
    return text + decoder.decode();
}

export async function readZipBase64(entry: JSZip.JSZipObject): Promise<string> {
    const imageLimit = MIB;
    let binary = "";
    await streamZipEntry(entry, imageLimit, chunk => {
        for (let index = 0; index < chunk.length; index++) binary += String.fromCharCode(chunk[index]);
    });
    return btoa(binary);
}

export async function readZipGcodeRegions(entry: JSZip.JSZipObject): Promise<string> {
    const head = new Uint8Array(METADATA_HEAD_BYTES);
    const tail = new Uint8Array(METADATA_TAIL_BYTES);
    let headBytes = 0;
    let tailBytes = 0;
    await streamZipEntry(entry, ZIP_GCODE_LIMIT, chunk => {
        const intoHead = Math.min(chunk.length, head.length - headBytes);
        head.set(chunk.subarray(0, intoHead), headBytes);
        headBytes += intoHead;
        let remaining = chunk.subarray(intoHead);
        if (remaining.length > tail.length) remaining = remaining.subarray(-tail.length);
        const start = tailBytes % tail.length;
        const toEnd = Math.min(remaining.length, tail.length - start);
        tail.set(remaining.subarray(0, toEnd), start);
        tail.set(remaining.subarray(toEnd), 0);
        tailBytes += remaining.length;
    });

    const decoder = new TextDecoder();
    if (tailBytes <= tail.length) {
        return decoder.decode(head.subarray(0, headBytes), { stream: true }) + decoder.decode(tail.subarray(0, tailBytes));
    }
    const split = tailBytes % tail.length;
    const first = decoder.decode(head.subarray(0, headBytes));
    const last = decoder.decode(tail.subarray(split), { stream: true }) + decoder.decode(tail.subarray(0, split));
    return joinGcodeRegions(first, last);
}
