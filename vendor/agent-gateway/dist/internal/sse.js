import { GatewayClientError } from "../errors.js";
const DEFAULT_MAX_LINE_BYTES = 1_048_576;
const DEFAULT_MAX_EVENT_BYTES = 4_194_304;
export async function* parseSseStream(body, signal, options = {}) {
    const maxLineBytes = options.maxLineBytes ?? DEFAULT_MAX_LINE_BYTES;
    const maxEventBytes = options.maxEventBytes ?? DEFAULT_MAX_EVENT_BYTES;
    const reader = body.getReader();
    const decoder = new TextDecoder("utf-8");
    let buffer = "";
    let searchStart = 0;
    let currentEvent;
    let currentId;
    let dataLines = [];
    let currentEventBytes = 0;
    const flush = () => {
        if (dataLines.length === 0 && currentEvent === undefined && currentId === undefined) {
            return undefined;
        }
        const message = {
            ...(currentEvent !== undefined ? { event: currentEvent } : {}),
            ...(currentId !== undefined ? { id: currentId } : {}),
            data: dataLines.join("\n"),
        };
        currentEvent = undefined;
        currentId = undefined;
        dataLines = [];
        currentEventBytes = 0;
        return message;
    };
    try {
        while (true) {
            if (signal?.aborted) {
                return;
            }
            const { value, done } = await reader.read();
            if (done) {
                break;
            }
            const prevLen = buffer.length;
            buffer += decoder.decode(value, { stream: true });
            let newlineIndex = buffer.indexOf("\n", Math.max(0, searchStart));
            if (newlineIndex === -1) {
                searchStart = buffer.length;
                if (buffer.length > maxLineBytes) {
                    throw new GatewayClientError("upstream_error", `SSE line exceeded maximum allowed size (${maxLineBytes} bytes)`);
                }
                continue;
            }
            let cursor = 0;
            while (newlineIndex !== -1) {
                const lineLen = newlineIndex - cursor;
                if (lineLen > maxLineBytes) {
                    throw new GatewayClientError("upstream_error", `SSE line exceeded maximum allowed size (${maxLineBytes} bytes)`);
                }
                let line = buffer.slice(cursor, newlineIndex);
                cursor = newlineIndex + 1;
                if (line.endsWith("\r")) {
                    line = line.slice(0, -1);
                }
                if (line === "") {
                    const message = flush();
                    if (message) {
                        yield message;
                    }
                }
                else if (line.startsWith(":")) {
                    // SSE comment line; ignore.
                }
                else {
                    const colonIndex = line.indexOf(":");
                    const field = colonIndex === -1 ? line : line.slice(0, colonIndex);
                    let fieldValue = colonIndex === -1 ? "" : line.slice(colonIndex + 1);
                    if (fieldValue.startsWith(" ")) {
                        fieldValue = fieldValue.slice(1);
                    }
                    if (field === "event") {
                        currentEvent = fieldValue;
                    }
                    else if (field === "data") {
                        currentEventBytes += fieldValue.length;
                        if (currentEventBytes > maxEventBytes) {
                            throw new GatewayClientError("upstream_error", `SSE event exceeded maximum allowed size (${maxEventBytes} bytes)`);
                        }
                        dataLines.push(fieldValue);
                    }
                    else if (field === "id") {
                        currentId = fieldValue;
                    }
                }
                newlineIndex = buffer.indexOf("\n", cursor);
            }
            buffer = cursor < buffer.length ? buffer.slice(cursor) : "";
            searchStart = buffer.length;
            if (prevLen === 0 && buffer.length > maxLineBytes) {
                throw new GatewayClientError("upstream_error", `SSE line exceeded maximum allowed size (${maxLineBytes} bytes)`);
            }
        }
        buffer += decoder.decode();
        if (buffer.length > maxLineBytes) {
            throw new GatewayClientError("upstream_error", `SSE line exceeded maximum allowed size (${maxLineBytes} bytes)`);
        }
        if (buffer.length > 0) {
            const trailing = buffer.endsWith("\r") ? buffer.slice(0, -1) : buffer;
            if (trailing.startsWith("data:")) {
                const val = trailing.slice(5);
                dataLines.push(val.startsWith(" ") ? val.slice(1) : val);
            }
        }
        const finalMessage = flush();
        if (finalMessage) {
            yield finalMessage;
        }
    }
    finally {
        try {
            await reader.cancel();
        }
        catch {
            // Ignore cancel errors on already-closed streams.
        }
        reader.releaseLock();
    }
}
//# sourceMappingURL=sse.js.map