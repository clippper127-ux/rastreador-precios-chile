import { SEARCH_ALL_PORT, type SearchAllProgress, type SearchAllRequest } from "./shared";

/*
 * Puente entre la página de la app (Rastreador) y la extensión. Corre solo en la app.
 * - Avisa que la extensión está instalada (data-rastreador-ext en <html> y un mensaje "ready").
 * - Recibe "buscar en todo el retail" de la propia página y se lo pasa al background; devuelve el avance.
 * Solo acepta mensajes de la misma página (mismo window y mismo origen).
 */

const VERSION = chrome.runtime.getManifest().version;
document.documentElement.dataset.rastreadorExt = VERSION;
const post = (msg: Record<string, unknown>) => window.postMessage({ source: "rastreador-ext", ...msg }, location.origin);
post({ type: "ready", version: VERSION });

window.addEventListener("message", (e: MessageEvent) => {
  if (e.source !== window || e.origin !== location.origin) return;
  const d = e.data as { source?: string; type?: string; query?: unknown; stores?: unknown } | null;
  if (d?.source !== "rastreador-app") return;
  if (d.type === "hello") return post({ type: "ready", version: VERSION });
  if (d.type !== "searchAll" || typeof d.query !== "string" || !Array.isArray(d.stores)) return;

  const req: SearchAllRequest = {
    query: d.query.slice(0, 120),
    stores: (d.stores as { id?: unknown; name?: unknown; url?: unknown }[])
      .filter((s) => typeof s?.id === "string" && typeof s.url === "string")
      .slice(0, 15)
      .map((s) => ({ id: String(s.id), name: String(s.name ?? s.id), url: String(s.url) })),
  };
  try {
    const port = chrome.runtime.connect({ name: SEARCH_ALL_PORT });
    port.onMessage.addListener((p: SearchAllProgress) => post({ type: "progress", progress: p }));
    port.onDisconnect.addListener(() => {
      const err = chrome.runtime.lastError?.message;
      if (err) post({ type: "progress", progress: { type: "error", message: err } });
      post({ type: "progress", progress: { type: "finished" } });
    });
    port.postMessage(req);
  } catch (err) {
    // Típico: la extensión se recargó y esta pestaña quedó con la versión anterior ("Extension context invalidated").
    post({ type: "progress", progress: { type: "error", message: (err as Error).message } });
    post({ type: "progress", progress: { type: "finished" } });
  }
});

// Precios de una farmacia que la persona abrió desde la app (Comparar remedios).
chrome.runtime.onMessage.addListener((msg: { type?: string; id?: string; query?: string; results?: unknown }, sender) => {
  if (sender.id !== chrome.runtime.id || msg?.type !== "pharmacy") return;
  post({ type: "pharmacy", pharmacy: { id: msg.id, query: msg.query, results: msg.results } });
});
