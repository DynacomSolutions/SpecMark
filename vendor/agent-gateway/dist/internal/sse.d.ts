export interface SseMessage {
    readonly event?: string;
    readonly data: string;
    readonly id?: string;
}
export interface SseParseOptions {
    /** Maximum bytes allowed for a single SSE line before aborting (default: 1 MiB). */
    readonly maxLineBytes?: number;
    /** Maximum bytes allowed for a single SSE event payload before aborting (default: 4 MiB). */
    readonly maxEventBytes?: number;
}
export declare function parseSseStream(body: ReadableStream<Uint8Array>, signal?: AbortSignal, options?: SseParseOptions): AsyncGenerator<SseMessage, void, undefined>;
//# sourceMappingURL=sse.d.ts.map