import {
  extensionStoreForUrl,
  falabellaFromNextData,
  formatCLP,
  genericCapture,
  offersFromPage,
  visitPharmacyForUrl,
  type VISIT_PHARMACIES,
  type CapturedProduct,
  type ExtensionStore,
} from "@rastreador/core";
import { collectCandidates, jsonLdProduct, meta, productContainer } from "./dom";
import { panelHost, renderPanel, renderPickChoice, renderSearchPanel } from "./panel";
import { applyPicks, clearPicks, cssPath, getPicks, priceIn, savePick, startPicker } from "./picker";
import { captureSearchResults, isSearchPage, queryFromApp } from "./search-page";
import type { IngestResponse, Msg } from "./shared";

/*
 * Corre solo en fichas de producto de tiendas soportadas. Lee lo que el usuario YA está viendo
 * (sin requests propias a la tienda) y se lo pasa al service worker.
 */

export function capturePage(store: ExtensionStore): CapturedProduct | null {
  const url = location.href;

  // Falabella: __NEXT_DATA__ es exacto, pero solo vale si corresponde a ESTA ficha
  // (en navegación interna de Next.js queda el de la primera página).
  if (store.platform === "falabella") {
    let nd: unknown;
    try {
      nd = JSON.parse(document.getElementById("__NEXT_DATA__")?.textContent ?? "null");
    } catch {
      nd = null;
    }
    const productId = location.pathname.match(/\/(?:product|articulo)\/(\d+)/)?.[1];
    const pdId = (nd as { props?: { pageProps?: { productData?: { id?: string } } } })?.props?.pageProps?.productData?.id;
    if (nd && productId && pdId === productId) {
      const p = falabellaFromNextData(nd, url, store);
      if (p && (p.priceNormal ?? p.priceOffer) != null) return p;
    }
  }

  const h1 = document.querySelector("h1");
  if (!h1) return null;
  const box = productContainer(h1);
  if (!box) return null;
  const text = box.innerText;
  return genericCapture(
    {
      url,
      h1: h1.textContent ?? undefined,
      jsonLdProduct: jsonLdProduct(),
      ogTitle: meta("og:title"),
      ogImage: meta("og:image"),
      candidates: collectCandidates(box),
      outOfStockHint: /agotado|sin stock|no disponible para compra/i.test(text) && !/agregar al carro/i.test(text),
      sellerText: text.match(/vendido por\s*:?\s*\n?\s*([^\n]{2,60})/i)?.[1],
    },
    store,
  );
}

async function send(capture: CapturedProduct, follow: boolean): Promise<IngestResponse> {
  try {
    return (await chrome.runtime.sendMessage({ type: "capture", capture, follow } satisfies Msg)) as IngestResponse;
  } catch {
    return { error: "extension_recargada" };
  }
}

let lastUrl = "";
let running = false;

async function sendSearch(store: ExtensionStore, results: CapturedProduct[]): Promise<IngestResponse> {
  try {
    return (await chrome.runtime.sendMessage({
      type: "searchCapture",
      pageUrl: location.href,
      query: queryFromApp(),
      results,
    } satisfies Msg)) as IngestResponse;
  } catch {
    return { error: "extension_recargada" };
  }
}

async function runSearch(store: ExtensionStore) {
  // Los resultados cargan después del HTML y de a poco: se lee hasta que la cantidad deja de crecer (~10 s máximo).
  let results: CapturedProduct[] = [];
  for (let i = 0, still = 0; i < 10 && still < 2; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    const now = captureSearchResults(store);
    still = now.length && now.length <= results.length ? still + 1 : 0;
    if (now.length > results.length) results = now;
  }
  const fromApp = !!queryFromApp();
  if (!results.length) {
    renderPanel(null);
    // Pedida desde la app: avisa que no hubo productos (o que la tienda pidió verificación) para cerrar la pestaña.
    if (fromApp) chrome.runtime.sendMessage({ type: "searchEmpty", pageUrl: location.href } satisfies Msg).catch(() => {});
    return;
  }
  const render = (state: IngestResponse, busy = false) =>
    renderSearchPanel({
      store,
      count: results.length,
      state,
      busy,
      onSend: async () => {
        render(state, true);
        render(await sendSearch(store, results));
      },
    });
  // Si la búsqueda se abrió desde la app, se envía sola (ya lo pediste allá); si no, espera tu clic.
  if (fromApp) {
    render({}, true);
    render(await sendSearch(store, results));
  } else {
    render({});
  }
}

/**
 * Farmacias: solo si abriste la página desde "Comparar remedios" (#rq=). Lee lo que muestra la página y lo pasa a la
 * app en este navegador; no se envía al servidor ni se abre nada por su cuenta.
 */
async function runPharmacy(pharmacy: (typeof VISIT_PHARMACIES)[number]) {
  const query = queryFromApp();
  if (!query) return;
  const href = location.href;
  let sent = 0;
  for (let i = 0; i < 10 && location.href === href; i++) {
    await new Promise((r) => setTimeout(r, 1200));
    const results = offersFromPage(pharmacy.id, query, captureSearchResults(pharmacy));
    // Los resultados aparecen de a poco: se reenvía solo si hay más.
    if (results.length <= sent) continue;
    sent = results.length;
    chrome.runtime.sendMessage({ type: "pharmacy", id: pharmacy.id, query, results } satisfies Msg).catch(() => {});
  }
}

async function run() {
  const pharmacy = visitPharmacyForUrl(location.href);
  if (pharmacy) return runPharmacy(pharmacy);
  const store = extensionStoreForUrl(location.href);
  if (store && isSearchPage(store)) {
    if (!running) {
      running = true;
      try {
        await runSearch(store);
      } finally {
        running = false;
      }
    }
    return;
  }
  if (!store || !store.productPath.test(location.pathname)) {
    renderPanel(null);
    return;
  }
  if (running) return;
  running = true;
  try {
    // Tus selecciones de precio para esta tienda (modo "elegir en la página").
    const rules = await getPicks(store.id);
    const pickTools = {
      picks: rules.length,
      onPick: () => void pickPrice(store),
      onClearPicks: async () => {
        await clearPicks(store.id);
        rerun();
      },
    };
    // Las tiendas cargan precios después del HTML: reintenta hasta ~8 s.
    let capture: CapturedProduct | null = null;
    for (let i = 0; i < 8 && !capture; i++) {
      capture = applyPicks(capturePage(store), rules, store);
      if (!capture) await new Promise((r) => setTimeout(r, 1000));
    }
    if (!capture) {
      renderPanel({ store, capture: null, state: { error: "no_leido" }, onFollow: () => {}, ...pickTools });
      return;
    }
    const cap = capture;
    const render = (state: IngestResponse, busy = false) =>
      renderPanel({
        store,
        capture: cap,
        state,
        busy,
        ...pickTools,
        onFollow: async () => {
          render(state, true);
          render(await send(cap, true));
        },
      });
    render({}, true);
    render(await send(cap, false));
  } finally {
    running = false;
  }
}

/** Vuelve a leer la ficha (después de elegir u olvidar un precio). */
function rerun() {
  lastUrl = "";
  tick();
}

/** Modo selección: clic en el precio → elegir tipo → se guarda para la tienda y se vuelve a leer. */
async function pickPrice(store: ExtensionStore) {
  const host = panelHost() as HTMLElement | null;
  if (host) host.style.display = "none";
  const el = await startPicker(host);
  if (host) host.style.display = "";
  if (!el) {
    rerun();
    return;
  }
  const price = priceIn(el);
  renderPickChoice({
    store,
    price,
    onChoose: async (field) => {
      if (field) {
        await savePick(store.id, { selector: cssPath(el), field });
        rerun();
      } else if (price == null) {
        void pickPrice(store);
      } else {
        rerun();
      }
    },
  });
}

// Desde el ícono de la extensión: "Elegir el precio en esta página".
chrome.runtime.onMessage.addListener((msg: { type?: string }, _sender, reply) => {
  const store = extensionStoreForUrl(location.href);
  const ok = !!store && store.productPath.test(location.pathname);
  if (msg?.type === "canPick") reply({ ok });
  if (msg?.type === "startPick" && store && ok) {
    reply({ ok: true });
    void pickPrice(store);
  }
});

// Primera carga + navegación interna (Falabella y Ripley son apps de una sola página).
function tick() {
  if (location.href !== lastUrl) {
    lastUrl = location.href;
    void run();
  }
}
tick();
setInterval(tick, 1000);

// Para depurar desde la consola de la página: window.__rastreadorCapture()
(globalThis as unknown as Record<string, unknown>).__rastreadorCapture = () => {
  const s = extensionStoreForUrl(location.href);
  const c = s ? capturePage(s) : null;
  console.table(c ? { ...c, priceNormal: formatCLP(c.priceNormal), priceOffer: formatCLP(c.priceOffer), priceCard: formatCLP(c.priceCard) } : {});
  return c;
};
