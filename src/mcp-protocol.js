// Wire primitives for the standalone stdio MCP server.
// MCP stdio carries one JSON-RPC message per newline-delimited line. This
// module uses only Node built-ins, keeps stdout free of diagnostics and bounds
// both incoming requests and outgoing responses.
import { once } from 'node:events';

export const MCP_PROTOCOL_VERSIONS = Object.freeze(['2025-06-18', '2025-03-26', '2024-11-05']);
export const LATEST_MCP_PROTOCOL_VERSION = MCP_PROTOCOL_VERSIONS[0];

// The bridge accepts WebSocket messages up to 8 MiB; MCP stdio stays tighter so
// a malformed or buggy peer cannot make one process buffer unbounded input.
export const MAX_REQUEST_BYTES = 1024 * 1024;
export const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
export const MAX_INFLIGHT_REQUESTS = 32;

export const RPC_ERRORS = Object.freeze({
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
  SERVER_NOT_INITIALIZED: -32002,
  // Server-defined errors in the JSON-RPC -32000..-32099 implementation range.
  REQUEST_TOO_LARGE: -32010,
  SERVER_BUSY: -32011,
});

export function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function isValidRequestId(id) {
  return typeof id === 'string' || (typeof id === 'number' && Number.isFinite(id));
}

export function requestIdKey(id) {
  return `${typeof id}:${String(id)}`;
}

export function rpcResult(id, result) {
  return { jsonrpc: '2.0', id, result };
}

export function rpcError(id, code, message, data) {
  return {
    jsonrpc: '2.0',
    id,
    error: { code, message, ...(data !== undefined ? { data } : {}) },
  };
}

// Incremental newline decoder with a hard byte cap per line. An oversized line
// is discarded up to its newline (reported once through onOverflow) so later
// messages on the same stream still work.
export class LineDecoder {
  #parts = [];
  #length = 0;
  #overflow = false;

  constructor({ maxBytes = MAX_REQUEST_BYTES, onLine, onOverflow } = {}) {
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new TypeError('LineDecoder maxBytes must be a positive integer');
    if (typeof onLine !== 'function') throw new TypeError('LineDecoder requires onLine');
    this.maxBytes = maxBytes;
    this.onLine = onLine;
    this.onOverflow = onOverflow;
  }

  #append(piece) {
    if (!piece.length || this.#overflow) return;
    if (this.#length + piece.length > this.maxBytes) {
      this.#overflow = true;
      this.#parts = [];
      this.#length = 0;
      return;
    }
    this.#parts.push(piece);
    this.#length += piece.length;
  }

  #takeLine() {
    const buffer = this.#parts.length === 1 ? this.#parts[0] : Buffer.concat(this.#parts, this.#length);
    this.#parts = [];
    this.#length = 0;
    const line = buffer.length && buffer[buffer.length - 1] === 0x0d ? buffer.subarray(0, buffer.length - 1) : buffer;
    return line.toString('utf8');
  }

  #emitLine() {
    if (this.#overflow) {
      this.#overflow = false;
      this.#parts = [];
      this.#length = 0;
      this.onOverflow?.();
      return;
    }
    this.onLine(this.#takeLine());
  }

  push(chunk) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk ?? '');
    let start = 0;
    while (start < buffer.length) {
      const newline = buffer.indexOf(0x0a, start);
      if (newline < 0) {
        this.#append(buffer.subarray(start));
        return;
      }
      this.#append(buffer.subarray(start, newline));
      this.#emitLine();
      start = newline + 1;
    }
  }

  end() {
    if (this.#overflow) {
      this.#overflow = false;
      this.#parts = [];
      this.#length = 0;
      this.onOverflow?.();
      return;
    }
    if (!this.#length) return;
    this.onLine(this.#takeLine());
  }
}

// Serialized, newline-delimited output writer. It refuses messages above the
// response limit before writing a byte, so stdout never carries truncated JSON.
export class JsonLineWriter {
  constructor({ output, maxBytes = MAX_RESPONSE_BYTES } = {}) {
    if (!output || typeof output.write !== 'function' || typeof output.end !== 'function') {
      throw new TypeError('JsonLineWriter requires a writable output stream');
    }
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new TypeError('JsonLineWriter maxBytes must be a positive integer');
    this.output = output;
    this.maxBytes = maxBytes;
    this.accepting = true;
    this.chain = Promise.resolve();
    this.closePromise = undefined;
  }

  write(message) {
    if (!this.accepting) {
      return Promise.reject(Object.assign(new Error('OUTPUT_CLOSED: the MCP output stream is closed'), { code: 'OUTPUT_CLOSED' }));
    }
    let line;
    try {
      const json = JSON.stringify(message);
      if (typeof json !== 'string') throw new TypeError('the message is not JSON-serializable');
      line = `${json}\n`;
    } catch (error) {
      return Promise.reject(error);
    }
    if (Buffer.byteLength(line, 'utf8') > this.maxBytes) {
      return Promise.reject(Object.assign(new Error(`RESPONSE_TOO_LARGE: response exceeds ${this.maxBytes} bytes`), { code: 'RESPONSE_TOO_LARGE' }));
    }
    const output = this.output;
    const write = () => new Promise((resolve, reject) => {
      let ok;
      try {
        ok = output.write(line, 'utf8');
      } catch (error) {
        reject(error);
        return;
      }
      if (ok) {
        resolve();
        return;
      }
      let settled = false;
      const cleanup = () => {
        output.off('drain', onDrain);
        output.off('error', onError);
        output.off('close', onClose);
      };
      const done = (fn, value) => {
        if (settled) return;
        settled = true;
        cleanup();
        fn(value);
      };
      const onDrain = () => done(resolve);
      const onError = error => done(reject, error);
      const onClose = () => done(reject, Object.assign(new Error('OUTPUT_CLOSED: the output stream closed'), { code: 'OUTPUT_CLOSED' }));
      output.once('drain', onDrain);
      output.once('error', onError);
      output.once('close', onClose);
    });
    const result = this.chain.then(write);
    this.chain = result.catch(() => {});
    return result;
  }

  async close() {
    if (this.closePromise) return this.closePromise;
    this.accepting = false;
    this.closePromise = (async () => {
      await this.chain;
      if (this.output.writableEnded || this.output.destroyed) return;
      const finished = once(this.output, 'finish').catch(() => {});
      const closed = once(this.output, 'close').catch(() => {});
      try {
        this.output.end();
      } catch {
        return;
      }
      await Promise.race([finished, closed]);
    })();
    return this.closePromise;
  }
}
