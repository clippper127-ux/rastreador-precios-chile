import http from "node:http";
import https from "node:https";
import tls from "node:tls";
import { X509Certificate } from "node:crypto";
import zlib from "node:zlib";

/*
 * Sitios que mandan el certificado sin el intermedio (zapatos.cl, 2026-12-08): Chrome lo completa solo
 * descargándolo de la dirección "CA Issuers" (AIA) del propio certificado; Node no, y falla con
 * UNABLE_TO_GET_ISSUER_CERT_LOCALLY. Aquí se hace lo mismo que Chrome:
 *   1. se lee el certificado del sitio (sin confiar en él todavía),
 *   2. se baja el intermedio desde su AIA,
 *   3. se repite la petición verificando la cadena completa contra las raíces de siempre.
 * La verificación no se relaja: el intermedio solo completa la cadena, que igual debe llegar a una raíz confiable.
 */

export const MISSING_ISSUER = new Set(["UNABLE_TO_GET_ISSUER_CERT_LOCALLY", "UNABLE_TO_VERIFY_LEAF_SIGNATURE"]);

const cache = new Map<string, string[]>();
const MAX_BYTES = 5_000_000;

function get(url: string, timeoutMs: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const mod = url.startsWith("https:") ? https : http;
    const req = mod.get(url, { timeout: timeoutMs }, (res) => {
      if ((res.statusCode ?? 0) >= 300) {
        res.resume();
        reject(new Error(`AIA HTTP ${res.statusCode}`));
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      res.on("data", (c: Buffer) => {
        size += c.length;
        if (size > 100_000) req.destroy(new Error("AIA demasiado grande"));
        else chunks.push(c);
      });
      res.on("end", () => resolve(Buffer.concat(chunks)));
    });
    req.on("timeout", () => req.destroy(new Error("AIA timeout")));
    req.on("error", reject);
  });
}

/** Certificado del sitio, leído sin verificarlo (solo para saber dónde está su emisor). */
function peerCert(host: string, timeoutMs: number): Promise<X509Certificate> {
  return new Promise((resolve, reject) => {
    const sock = tls.connect({ host, port: 443, servername: host, rejectUnauthorized: false, timeout: timeoutMs }, () => {
      const raw = sock.getPeerCertificate().raw;
      sock.end();
      if (raw) resolve(new X509Certificate(raw));
      else reject(new Error("sin certificado"));
    });
    sock.on("timeout", () => sock.destroy(new Error("TLS timeout")));
    sock.on("error", reject);
  });
}

const toPem = (der: Buffer) => new X509Certificate(der).toString();

/** Intermedios que le faltan al sitio (hasta 2 niveles), desde el AIA de su certificado. */
export async function missingIntermediates(host: string, timeoutMs = 10_000): Promise<string[]> {
  const hit = cache.get(host);
  if (hit) return hit;
  const out: string[] = [];
  let cert = await peerCert(host, timeoutMs);
  for (let i = 0; i < 2; i++) {
    const url = cert.infoAccess?.match(/CA Issuers - URI:(\S+)/)?.[1];
    if (!url || !/^https?:\/\//.test(url)) break;
    const der = await get(url, timeoutMs);
    const pem = der.toString("latin1").includes("-----BEGIN CERTIFICATE-----") ? der.toString("latin1") : toPem(der);
    const issuer = new X509Certificate(pem);
    if (!cert.checkIssued(issuer)) break; // no es el emisor de verdad: no se usa
    out.push(issuer.toString());
    if (issuer.issuer === issuer.subject) break;
    cert = issuer;
  }
  if (!out.length) throw new Error("El certificado no indica dónde está su emisor (AIA)");
  cache.set(host, out);
  return out;
}

/** Hace la petición con https completando la cadena con los intermedios. Sigue hasta 5 redirecciones. */
export async function fetchWithIntermediates(url: string, init: RequestInit & { timeoutMs?: number }, redirects = 5): Promise<Response> {
  const u = new URL(url);
  const extra = await missingIntermediates(u.hostname, init.timeoutMs);
  const headers = new Headers(init.headers);
  return new Promise<Response>((resolve, reject) => {
    const req = https.request(
      u,
      {
        method: init.method ?? "GET",
        headers: Object.fromEntries(headers),
        ca: [...tls.rootCertificates, ...extra],
        timeout: init.timeoutMs ?? 20_000,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const loc = res.headers.location;
        if (status >= 300 && status < 400 && loc && redirects > 0) {
          res.resume();
          fetchWithIntermediates(new URL(loc, u).toString(), init, redirects - 1).then(resolve, reject);
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (c: Buffer) => {
          size += c.length;
          if (size > MAX_BYTES) req.destroy(new Error("Respuesta demasiado grande"));
          else chunks.push(c);
        });
        res.on("end", () => {
          const h = new Headers();
          for (const [k, v] of Object.entries(res.headers)) if (v != null) h.set(k, Array.isArray(v) ? v.join(", ") : String(v));
          // https.request no descomprime (fetch sí): algunos servidores comprimen aunque se pida "identity".
          let body = Buffer.concat(chunks);
          try {
            const enc = String(res.headers["content-encoding"] ?? "").toLowerCase();
            if (enc.includes("br")) body = zlib.brotliDecompressSync(body);
            else if (enc.includes("gzip")) body = zlib.gunzipSync(body);
            else if (enc.includes("deflate")) body = zlib.inflateSync(body);
          } catch (e) {
            reject(new Error(`No se pudo descomprimir la respuesta: ${(e as Error).message}`));
            return;
          }
          h.delete("content-encoding");
          h.delete("content-length");
          resolve(new Response(status === 204 || status === 304 ? null : body, { status, headers: h }));
        });
        res.on("error", reject);
      },
    );
    req.setHeader("accept-encoding", "gzip, deflate, br");
    req.on("timeout", () => req.destroy(Object.assign(new Error("timeout"), { name: "TimeoutError" })));
    req.on("error", reject);
    if (init.body) req.write(typeof init.body === "string" ? init.body : String(init.body));
    req.end();
  });
}
