import { AdapterError, isAllowed, looksBlocked, parseRobots, type RobotsRules } from "@rastreador/core";
import { fetchWithIntermediates, MISSING_ISSUER } from "./aia";
import { env } from "./env";

/**
 * Cliente HTTP "educado" del worker:
 * - User-Agent honesto.
 * - Respeta robots.txt (cacheado por host) y su Crawl-delay.
 * - Espera mínima entre requests al mismo host (por defecto 3 s).
 * - Timeout y detección de bloqueo (403/429/desafío) → AdapterError("blocked").
 * Nada de reintentos agresivos: el backoff lo decide quien llama.
 */
const robotsCache = new Map<string, Promise<RobotsRules>>();
const lastRequestAt = new Map<string, number>();

const DEFAULT_DELAY_MS = 3_000;
const TIMEOUT_MS = 20_000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function robotsFor(origin: string): Promise<RobotsRules> {
  let p = robotsCache.get(origin);
  if (!p) {
    p = (async () => {
      try {
        const url = `${origin}/robots.txt`;
        const res = await fetch(url, {
          headers: { "user-agent": env.userAgent },
          signal: AbortSignal.timeout(TIMEOUT_MS),
        }).catch((err: Error & { cause?: { code?: string } }) => {
          // Cadena de certificados incompleta: igual hay que leer robots.txt (ver aia.ts).
          if (err.cause?.code && MISSING_ISSUER.has(err.cause.code))
            return fetchWithIntermediates(url, { headers: { "user-agent": env.userAgent }, timeoutMs: TIMEOUT_MS });
          throw err;
        });
        if (!res.ok) return { allow: [], disallow: [] };
        return parseRobots(await res.text(), env.userAgent);
      } catch {
        return { allow: [], disallow: [] };
      }
    })();
    robotsCache.set(origin, p);
  }
  return p;
}

async function waitTurn(host: string, minDelayMs: number) {
  const last = lastRequestAt.get(host) ?? 0;
  const wait = last + minDelayMs - Date.now();
  if (wait > 0) await sleep(wait);
  lastRequestAt.set(host, Date.now());
}

export interface PoliteFetchOptions extends RequestInit {
  storeId?: string;
  minDelayMs?: number;
  /** Para APIs oficiales con sus propios términos (no aplica robots.txt de un sitio web). */
  skipRobots?: boolean;
}

export async function politeFetch(url: string, opts: PoliteFetchOptions = {}): Promise<Response> {
  const u = new URL(url);
  if (!opts.skipRobots) {
    const rules = await robotsFor(u.origin);
    if (!isAllowed(rules, u.pathname + u.search)) {
      throw new AdapterError("blocked", `robots.txt no permite ${u.pathname}`, opts.storeId);
    }
    const crawlDelayMs = (rules.crawlDelaySec ?? 0) * 1000;
    await waitTurn(u.host, Math.max(opts.minDelayMs ?? DEFAULT_DELAY_MS, crawlDelayMs));
  } else {
    await waitTurn(u.host, opts.minDelayMs ?? 1_000);
  }

  let res: Response;
  try {
    res = await fetch(url, {
      ...opts,
      redirect: "follow",
      headers: {
        "user-agent": env.userAgent,
        accept: "text/html,application/json;q=0.9,*/*;q=0.8",
        "accept-language": "es-CL,es;q=0.9",
        ...opts.headers,
      },
      signal: opts.signal ?? AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    const timeout = (err as Error).name === "TimeoutError";
    // "fetch failed" no dice nada: la causa real (certificado, conexión cortada, DNS) viene en err.cause.
    const cause = (err as Error & { cause?: { code?: string; message?: string } }).cause;
    if (cause?.code && MISSING_ISSUER.has(cause.code) && u.protocol === "https:") {
      // Sitio con la cadena de certificados incompleta: se completa como lo hace Chrome (ver aia.ts).
      try {
        res = await fetchWithIntermediates(url, {
          method: opts.method,
          body: opts.body,
          headers: {
            "user-agent": env.userAgent,
            accept: "text/html,application/json;q=0.9,*/*;q=0.8",
            "accept-language": "es-CL,es;q=0.9",
            ...(opts.headers as Record<string, string>),
          },
          timeoutMs: TIMEOUT_MS,
        });
        if (looksBlocked(res.status)) throw new AdapterError("blocked", `HTTP ${res.status}`, opts.storeId, res.status);
        return res;
      } catch (err2) {
        if (err2 instanceof AdapterError) throw err2;
        throw new AdapterError("network", `Certificado incompleto y no se pudo completar: ${(err2 as Error).message}`.slice(0, 200), opts.storeId);
      }
    }
    const why = cause ? ` (${[cause.code, cause.message].filter(Boolean).join(": ").slice(0, 160)})` : "";
    throw new AdapterError(timeout ? "timeout" : "network", `${(err as Error).message}${why}`, opts.storeId);
  }

  if (looksBlocked(res.status)) {
    throw new AdapterError("blocked", `HTTP ${res.status}`, opts.storeId, res.status);
  }
  return res;
}

/** Igual que politeFetch, pero lee el HTML y detecta páginas de desafío con status 200. */
export async function politeFetchText(url: string, opts: PoliteFetchOptions = {}): Promise<{ res: Response; text: string }> {
  const res = await politeFetch(url, opts);
  const text = await res.text();
  if (looksBlocked(res.status, text) && !/<script[^>]*ld\+json/i.test(text)) {
    throw new AdapterError("blocked", "Página de desafío / anti-bot", opts.storeId, res.status);
  }
  return { res, text };
}
