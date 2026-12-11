/** Slicers usually put metadata before the moves or in a footer after them. */
export const METADATA_HEAD_BYTES = 2 * 1024 * 1024;
export const METADATA_TAIL_BYTES = 1024 * 1024;

export async function readGcodeRegions(file: Blob): Promise<string> {
    if (file.size <= METADATA_HEAD_BYTES + METADATA_TAIL_BYTES) return file.text();

    const [head, tail] = await Promise.all([
        file.slice(0, METADATA_HEAD_BYTES).text(),
        file.slice(-METADATA_TAIL_BYTES).text(),
    ]);
    // Discard partial lines so a slice cannot turn a truncated value into valid metadata.
    return joinGcodeRegions(head, tail);
}

export function joinGcodeRegions(head: string, tail: string): string {
    const firstCompleteTailLine = tail.indexOf("\n");
    const footer = firstCompleteTailLine < 0 ? "" : tail.slice(firstCompleteTailLine + 1);
    return head.slice(0, head.lastIndexOf("\n") + 1) + footer;
}
