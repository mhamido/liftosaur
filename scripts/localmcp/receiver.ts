import * as crypto from "crypto";
import * as http from "http";
import * as os from "os";
import { ILocalConfig, LocalStore_markApplied, LocalStore_receiveUpload, LocalStore_rejectPending } from "./localStore";

const MAX_UPLOAD_BYTES = 200 * 1024 * 1024;
export const Receiver_pairingScheme = "com.liftosaur.www://local-sync";

export interface IReceiverEvents {
  onUpload?: () => void;
  log: (message: string) => void;
}

function tokenMatches(expected: string, given: string | undefined): boolean {
  if (given == null) {
    return false;
  }
  const a = Buffer.from(expected);
  const b = Buffer.from(given);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function bearerToken(req: http.IncomingMessage): string | undefined {
  const header = req.headers.authorization;
  return header?.startsWith("Bearer ") ? header.substring(7) : undefined;
}

function sendJson(res: http.ServerResponse, status: number, body: object): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

export function Receiver_pairingLink(baseUrl: string, token: string): string {
  return `${Receiver_pairingScheme}?url=${encodeURIComponent(baseUrl)}&token=${token}`;
}

function pairingPage(baseUrl: string, token: string): string {
  const link = escapeHtml(Receiver_pairingLink(baseUrl, token));
  return `<!DOCTYPE html>
<html><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>Pair Liftosaur</title>
<style>body{font-family:sans-serif;padding:2rem;max-width:32rem;margin:auto;line-height:1.5}
a.button{display:block;text-align:center;background:#8356f6;color:#fff;padding:1rem;border-radius:.75rem;text-decoration:none;font-size:1.2rem}</style>
</head><body>
<h1>Pair with ${escapeHtml(os.hostname())}</h1>
<p>Tap the button to open Liftosaur. The app saves this laptop's address, then asks to send your data.</p>
<p><a class="button" href="${link}">Open in Liftosaur</a></p>
<p>Later, sync from the app: Settings, then "Sync with laptop".</p>
</body></html>`;
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_UPLOAD_BYTES) {
        reject(new Error(`Upload is larger than ${MAX_UPLOAD_BYTES / 1024 / 1024} MB`));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

async function readJsonBody(req: http.IncomingMessage, res: http.ServerResponse): Promise<unknown | undefined> {
  try {
    return JSON.parse(await readBody(req));
  } catch (e) {
    sendJson(res, 400, { error: e instanceof Error ? e.message : "Invalid JSON" });
    return undefined;
  }
}

function sendInvalid(res: http.ServerResponse, events: IReceiverEvents, errors: string[]): void {
  events.log(`Rejected data: ${errors.join("; ")}`);
  sendJson(res, 422, { error: "Not valid Liftosaur data", details: errors.slice(0, 5) });
}

async function handleUpload(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  events: IReceiverEvents
): Promise<void> {
  const body = await readJsonBody(req, res);
  if (body === undefined) {
    return;
  }
  const received = LocalStore_receiveUpload(body);
  if (!received.success) {
    sendInvalid(res, events, received.error);
    return;
  }
  const { storage, offer } = received.data;
  events.log(
    `Received ${storage.history.length} workouts${offer != null ? `, offering ${offer.descriptions.length} laptop changes` : ""}`
  );
  events.onUpload?.();
  sendJson(res, 200, { ok: true, historyRecords: storage.history.length, laptop: os.hostname(), changes: offer });
}

async function handleApplied(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  events: IReceiverEvents
): Promise<void> {
  const through = Number(url.searchParams.get("through"));
  if (!Number.isInteger(through) || through < 1) {
    sendJson(res, 400, { error: "through must be a change number" });
    return;
  }
  const body = await readJsonBody(req, res);
  if (body === undefined) {
    return;
  }
  const applied = LocalStore_markApplied(through, body);
  if (!applied.success) {
    sendInvalid(res, events, applied.error);
    return;
  }
  events.log(`Phone applied laptop changes through #${through}`);
  sendJson(res, 200, { ok: true, remaining: applied.data.remaining });
}

function withToken(
  config: ILocalConfig,
  req: http.IncomingMessage,
  res: http.ServerResponse,
  events: IReceiverEvents,
  handle: () => Promise<void>
): void {
  if (!tokenMatches(config.token, bearerToken(req))) {
    sendJson(res, 401, { error: "Wrong pairing token. Pair again." });
    return;
  }
  handle().catch((e) => {
    events.log(`${req.url} failed: ${e instanceof Error ? e.message : String(e)}`);
    sendJson(res, 500, { error: "Laptop failed to handle the request" });
  });
}

export function Receiver_start(config: ILocalConfig, events: IReceiverEvents): Promise<http.Server | undefined> {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (req.method === "GET" && url.pathname === "/pair") {
      if (!tokenMatches(config.token, url.searchParams.get("token") ?? undefined)) {
        sendJson(res, 401, { error: "Wrong pairing token" });
        return;
      }
      const baseUrl = `http://${req.headers.host ?? `localhost:${config.port}`}`;
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(pairingPage(baseUrl, config.token));
      return;
    }
    if (req.method === "POST" && url.pathname === "/upload") {
      withToken(config, req, res, events, () => handleUpload(req, res, events));
      return;
    }
    if (req.method === "POST" && url.pathname === "/applied") {
      withToken(config, req, res, events, () => handleApplied(req, res, url, events));
      return;
    }
    if (req.method === "POST" && url.pathname === "/rejected") {
      withToken(config, req, res, events, async () => {
        const { discarded } = LocalStore_rejectPending();
        events.log(`Phone discarded ${discarded} laptop changes`);
        sendJson(res, 200, { ok: true, discarded });
      });
      return;
    }
    sendJson(res, 404, { error: "Not found" });
  });
  return new Promise((resolve) => {
    server.once("error", (e: NodeJS.ErrnoException) => {
      events.log(
        e.code === "EADDRINUSE"
          ? `Port ${config.port} is in use, so another Liftosaur receiver is already running`
          : `Receiver failed: ${e.message}`
      );
      resolve(undefined);
    });
    server.listen(config.port, "0.0.0.0", () => resolve(server));
  });
}

export function Receiver_lanAddresses(): string[] {
  return Object.entries(os.networkInterfaces())
    .flatMap(([name, infos]) => (infos ?? []).map((info) => ({ name, info })))
    .filter(({ info }) => info.family === "IPv4" && !info.internal)
    .sort((a, b) => Number(b.name === "en0") - Number(a.name === "en0"))
    .map(({ info }) => info.address);
}
