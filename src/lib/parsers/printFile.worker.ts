import { parsePrintFile, type ParseMessage } from "./printFileImport";

const send = (message: ParseMessage) => self.postMessage(message);
self.onmessage = async (event: MessageEvent<File>) => {
    try {
        const parsed = await parsePrintFile(event.data, phase => send({ phase }));
        send({ phase: "Completed", ...parsed });
    } catch (error) {
        send({ phase: "Error", message: error instanceof Error ? error.message : "Could not parse this file." });
    }
};
