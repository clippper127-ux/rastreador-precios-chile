import { extensionStoreForUrl } from "@rastreador/core";
import { getSettings, SEARCH_ALL_PORT, type IngestResponse, type Msg, type SearchAllProgress, type SearchAllRequest } from "./shared";

/*
 * Service worker: único lugar que habla con la app (el content script no tiene el token).
 * Solo envía lo que el content script capturó de una ficha de producto de una tienda soportada.
 */

async function call(path: string, init: RequestInit): Promise<IngestResponse> {
  const { apiUrl, token } = await getSettings();
  if (!token) return { error: "sin_configurar" };
  try {
    const res = await fetch(`${apiUrl}${path}`, {
      ...init,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}`, ...init.headers },
    });
    const body = (await res.json().catch(() => ({}))) as IngestResponse;
    return { ...body, status: res.status, appUrl: apiUrl, ...(res.ok ? {} : { error: body.error ?? `http_${res.status}` }) };
  } catch {
    return { error: "sin_conexion", appUrl: apiUrl };
  }
}

// ─── "Buscar en todo el retail" (pedido desde la app) ────────────────────────

/** Pestañas abiertas por la búsqueda múltiple: se cierran cuando su tienda responde (o al vencer el plazo). */
const waiting = new Map<number, (r: { status: "done" | "empty" | "error"; count?: number }) => void>();
const TAB_TIMEOUT_MS = 35_000;
const PARALLEL = 3;

/** Solo búsquedas https de tiendas que la extensión conoce (nunca otros sitios). */
function allowedSearchUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && !!extensionStoreForUrl(url);
  } catch {
    return false;
  }
}

async function searchOne(store: SearchAllRequest["stores"][number], port: chrome.runtime.Port, alive: () => boolean) {
  const send = (p: SearchAllProgress) => alive() && port.postMessage(p);
  if (!allowedSearchUrl(store.url)) return send({ type: "store", id: store.id, status: "error" });
  send({ type: "store", id: store.id, status: "searching" });
  let tabId: number | undefined;
  try {
    const tab = await chrome.tabs.create({ url: store.url, active: false });
    tabId = tab.id;
    if (tabId == null) throw new Error("sin pestaña");
    const id = tabId;
    const result = await new Promise<{ status: "done" | "empty" | "error" | "timeout"; count?: number }>((resolve) => {
      const timer = setTimeout(() => {
        waiting.delete(id);
        resolve({ status: "timeout" });
      }, TAB_TIMEOUT_MS);
      waiting.set(id, (r) => {
        clearTimeout(timer);
        waiting.delete(id);
        resolve(r);
      });
    });
    send({ type: "store", id: store.id, ...result });
  } catch {
    send({ type: "store", id: store.id, status: "error" });
  } finally {
    if (tabId != null) chrome.tabs.remove(tabId).catch(() => {});
  }
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== SEARCH_ALL_PORT) return;
  let open = true;
  port.onDisconnect.addListener(() => (open = false));
  port.onMessage.addListener(async (req: SearchAllRequest) => {
    // Confirmación inmediata: la app sabe que la extensión recibió el pedido.
    port.postMessage({ type: "started", count: req.stores.length } satisfies SearchAllProgress);
    const queue = [...req.stores];
    const worker = async () => {
      for (let s = queue.shift(); s && open; s = queue.shift()) await searchOne(s, port, () => open);
    };
    await Promise.all(Array.from({ length: PARALLEL }, worker));
    if (open) {
      port.postMessage({ type: "finished" } satisfies SearchAllProgress);
      port.disconnect();
    }
  });
});

chrome.runtime.onMessage.addListener((msg: Msg, sender, reply) => {
  if (msg.type === "capture") {
    call("/api/ingest", { method: "POST", body: JSON.stringify({ capture: msg.capture, follow: msg.follow }) }).then(reply);
    return true; // respuesta asíncrona
  }
  if (msg.type === "searchCapture") {
    call("/api/search-capture", {
      method: "POST",
      body: JSON.stringify({ pageUrl: msg.pageUrl, query: msg.query, results: msg.results }),
    }).then((r) => {
      reply(r);
      const done = sender.tab?.id != null ? waiting.get(sender.tab.id) : undefined;
      done?.(r.error ? { status: "error" } : { status: "done", count: r.count ?? msg.results.length });
    });
    return true;
  }
  if (msg.type === "searchEmpty") {
    const done = sender.tab?.id != null ? waiting.get(sender.tab.id) : undefined;
    done?.({ status: "empty" });
    return false;
  }
  if (msg.type === "pharmacy") {
    // Solo a pestañas de la app (los sitios de host_permissions). No pasa por el servidor.
    const urls = chrome.runtime.getManifest().host_permissions ?? [];
    chrome.tabs.query({ url: urls }).then((tabs) => {
      for (const t of tabs) if (t.id != null) chrome.tabs.sendMessage(t.id, msg).catch(() => {});
    });
    return false;
  }
  if (msg.type === "ping") {
    call("/api/ingest", { method: "GET" }).then(reply);
    return true;
  }
  return false;
});
