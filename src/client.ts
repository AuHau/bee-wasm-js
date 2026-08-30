/**
 * A thin layer over [bee-js](https://github.com/ethersphere/bee-js) for the two
 * things a module needs: `POST /bytes` to upload it and `/@/{address}` to run
 * it.
 *
 * Everything except the execute endpoint is bee-js: `client.bee` is a plain
 * `Bee` instance and the whole node API is available through it. The execute
 * endpoint is experimental, disabled by default (a node operator turns it on
 * with `--wasm-execute-enable`) and not part of bee-js, so it is spelled out
 * here.
 */

import {
  Bee,
  BeeResponseError,
  Reference,
  type BatchId,
  type BeeOptions,
  type RedundantUploadOptions,
} from "@ethersphere/bee-js";

import type { ExecutionResult, Limits, ResponseMeta, Status } from "./types.ts";

export interface BeeClientOptions extends BeeOptions {
  /** Node API endpoint, e.g. http://localhost:1633. */
  url: string;
  /** Postage batch used for uploads when a call does not name one. */
  batchId?: BatchId | Uint8Array | string;
}

export interface UploadOptions extends RedundantUploadOptions {
  batchId?: BatchId | Uint8Array | string;
}

export interface ExecuteOptions extends Limits {
  /** Request body handed to the module on stdin. */
  input?: Uint8Array | string;
  /** HTTP method the module sees as REQUEST_METHOD. Default POST. */
  method?: string;
  /**
   * Representation to ask for.
   *
   * `application/json` returns the envelope and reports the module's own status
   * and headers as fields rather than applying them, which is what makes them
   * observable. The others return the module's raw output; the module's
   * Content-Type then wins over the negotiated one.
   */
  accept?: "application/json" | "application/octet-stream" | "text/html";
  /** Path after the address, reaching the module as PATH_INFO. */
  path?: string;
  /** Query string, with or without a leading "?". */
  query?: string;
  /** Extra request headers. Only the ones the node forwards reach the module. */
  headers?: Record<string, string>;
}

export interface RemoteExecutionResult extends ExecutionResult {
  /** HTTP status the node answered with. */
  httpStatus: number;
}

export class BeeClient {
  /** The bee-js client. Use it for anything beyond uploading and executing. */
  readonly bee: Bee;

  private readonly batchId: BatchId | Uint8Array | string | undefined;
  private readonly headers: Record<string, string>;
  private readonly timeout: number | undefined;

  constructor(options: BeeClientOptions) {
    const { url, batchId, ...beeOptions } = options;
    this.bee = new Bee(url, beeOptions);
    this.batchId = batchId;
    this.headers = beeOptions.headers ?? {};
    this.timeout = beeOptions.timeout;
  }

  /** Uploads data of arbitrary length, returning its reference. */
  async uploadBytes(data: Uint8Array | string, options: UploadOptions = {}): Promise<string> {
    const { batchId = this.batchId, ...uploadOptions } = options;
    if (!batchId) throw new Error("a postage batch id is required to upload");

    const result = await this.bee.data.upload(batchId, data, {
      deferred: true,
      ...uploadOptions,
    });
    return result.reference.toHex();
  }

  /** Uploads a compiled module. Identical to uploadBytes, named for intent. */
  uploadModule(wasm: Uint8Array, options: UploadOptions = {}): Promise<string> {
    return this.uploadBytes(wasm, options);
  }

  /** Downloads data of arbitrary length. */
  async downloadBytes(address: Reference | Uint8Array | string): Promise<Uint8Array> {
    const bytes = await this.bee.data.download(address);
    return bytes.toUint8Array();
  }

  /**
   * Runs the module stored at `address`.
   *
   * A verdict on the program — `trap`, `invalid-module` — comes back as a
   * result, because the node reports it as a 400 carrying the same envelope a
   * 200 does. Only a node-level failure throws, as `BeeResponseError`.
   */
  async execute(
    address: Reference | Uint8Array | string,
    options: ExecuteOptions = {}
  ): Promise<RemoteExecutionResult> {
    const target = typeof address === "string" ? address : new Reference(address).toHex();
    const path = options.path ? (options.path.startsWith("/") ? options.path : `/${options.path}`) : "";
    const query = options.query ? (options.query.startsWith("?") ? options.query : `?${options.query}`) : "";
    const url = `${this.bee.url}/@/${target}${path}${query}`;

    const accept = options.accept ?? "application/json";
    const headers: Record<string, string> = {
      ...this.headers,
      accept,
      "content-type": "application/octet-stream",
      ...options.headers,
    };
    setLimit(headers, "swarm-wasm-memory-limit", options.memory);
    setLimit(headers, "swarm-wasm-host-calls-limit", options.hostCalls);
    setLimit(headers, "swarm-wasm-host-bytes-limit", options.hostBytes);
    setLimit(headers, "swarm-wasm-depth-limit", options.depth);
    if (options.entrypoint) headers["swarm-wasm-entrypoint"] = options.entrypoint;

    const method = (options.method ?? "POST").toUpperCase();
    let response: Response;
    try {
      response = await fetch(url, {
        method,
        headers,
        body:
          options.input === undefined || method === "GET" || method === "HEAD"
            ? undefined
            : typeof options.input === "string"
              ? options.input
              : bodyOf(options.input),
        signal: this.timeout === undefined ? undefined : AbortSignal.timeout(this.timeout),
      });
    } catch (err) {
      // Same shape bee-js gives a transport failure, so a caller has one error
      // type to catch whichever endpoint it went through.
      const cause = (err as Error).cause as Error | undefined;
      const reason = cause?.message ? `${(err as Error).message}: ${cause.message}` : String(err);
      throw new BeeResponseError(method, url, reason);
    }

    const headerStatus = response.headers.get("swarm-wasm-status") as Status | null;

    if (accept !== "application/json") {
      const output = new Uint8Array(await response.arrayBuffer());
      if (!headerStatus) {
        throw responseError(method, url, response, Buffer.from(output).toString("utf8"));
      }
      // In a raw representation the module's metadata was applied rather than
      // reported, so what comes back is the actual response. It cannot be
      // separated from the node's own headers; ask for JSON when that matters.
      return {
        status: headerStatus,
        output,
        httpStatus: response.status,
        response: {
          status: response.status,
          headers: headerPairs(response.headers),
        },
      };
    }

    const body = await readBody(response);
    if (isEnvelope(body)) {
      return {
        status: body.status,
        output: body.output ? new Uint8Array(Buffer.from(body.output, "base64")) : new Uint8Array(0),
        trapMessage: body.trapMessage,
        httpStatus: response.status,
        response: responseMetaOf(body),
      };
    }
    throw responseError(method, url, response, body);
  }
}

/** The JSON envelope both a 200 and a program-fault 400 carry. */
interface ExecuteEnvelope {
  status: Status;
  output?: string;
  trapMessage?: string;
  httpStatus?: number;
  headers?: Record<string, string[]>;
}

/**
 * Reads what the module asked for out of the envelope. Absent when it asked for
 * nothing, or when the run did not finish cleanly — the node reports metadata
 * only for a clean run.
 */
function responseMetaOf(body: ExecuteEnvelope): ResponseMeta | undefined {
  if (body.httpStatus === undefined && !body.headers) return undefined;
  const headers: Array<[string, string]> = [];
  for (const [name, values] of Object.entries(body.headers ?? {})) {
    for (const value of values) headers.push([name, value]);
  }
  return { status: body.httpStatus, headers };
}

function isEnvelope(body: unknown): body is ExecuteEnvelope {
  return typeof body === "object" && body !== null && typeof (body as ExecuteEnvelope).status === "string";
}

function setLimit(headers: Record<string, string>, name: string, value: number | undefined): void {
  if (value !== undefined) headers[name] = String(value);
}

/** Reads a response as JSON when it says so, as text otherwise. */
async function readBody(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) return undefined;
  if (response.headers.get("content-type")?.includes("json")) {
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }
  return text;
}

/** Flattens a fetch Headers into ordered name/value pairs. */
function headerPairs(headers: Headers): Array<[string, string]> {
  const pairs: Array<[string, string]> = [];
  headers.forEach((value, name) => pairs.push([name, value]));
  return pairs;
}

/** Shapes a node-level failure the way bee-js shapes its own. */
function responseError(
  method: string,
  url: string,
  response: Response,
  body: unknown
): BeeResponseError {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  const message =
    messageOf(body) ??
    (text && text !== "undefined" ? `${response.statusText}: ${text}` : response.statusText);
  return new BeeResponseError(method, url, message, body, response.status, response.statusText);
}

/** Copies into a plain ArrayBuffer, which is what fetch accepts as a body. */
function bodyOf(data: Uint8Array): ArrayBuffer {
  const copy = new ArrayBuffer(data.byteLength);
  new Uint8Array(copy).set(data);
  return copy;
}

function messageOf(body: unknown): string | undefined {
  if (typeof body === "object" && body !== null) {
    const message = (body as { message?: string }).message;
    if (message) return message;
  }
  return undefined;
}
