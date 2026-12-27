/*
 * IAs para leer y resumir los chats. Se usan las que tengan su clave puesta, en orden: si una falla o llegó a su
 * límite gratis, se prueba la siguiente. Todas tienen plan gratis (sin tarjeta); ninguna cobra sola.
 *
 * - Gemini (Google AI Studio)      LLM_API_KEY         (modelo: LLM_MODEL)
 * - Groq                           GROQ_API_KEY        (GROQ_MODEL)
 * - Cerebras                       CEREBRAS_API_KEY    (CEREBRAS_MODEL)
 * - Mistral (plan "Experiment")    MISTRAL_API_KEY     (MISTRAL_MODEL)
 * - OpenRouter, solo modelos ":free"  OPENROUTER_API_KEY  (OPENROUTER_MODEL)
 * - Ollama en tu PC (sin clave)    OLLAMA_URL          (OLLAMA_MODEL)
 * - Cualquier otra compatible con OpenAI: LLM_CUSTOM_URL + LLM_CUSTOM_KEY + LLM_CUSTOM_MODEL (+ LLM_CUSTOM_NAME)
 * Orden: LLM_ORDER="groq,gemini,..." (por defecto, el de esta lista).
 * Los nombres de modelo y los límites gratis cambian: los valores por defecto se pueden cambiar en cada variable.
 */

import { apifyLeft } from "./price-check";

export interface LlmProvider {
  id: string;
  name: string;
  /** "tavily" no es una IA: es el buscador de internet (se guarda igual que una clave de IA, en Ajustes). */
  kind: "gemini" | "openai" | "tavily" | "serpapi" | "apify";
  /** Endpoint completo (Gemini: base; OpenAI: .../chat/completions). */
  url: string;
  key?: string;
  model: string;
}

/** IAs que se pueden agregar desde Ajustes (pegando la clave en la web). */
export const AI_PROVIDER_INFO = [
  { id: "gemini", name: "Gemini", keyUrl: "https://aistudio.google.com/apikey", defaultModel: "gemini-flash-lite-latest" },
  // llama-3.1-8b-instant se dio de baja en el plan gratis (16/08/2026); Groq recomienda gpt-oss-20b.
  { id: "groq", name: "Groq", keyUrl: "https://console.groq.com/keys", defaultModel: "openai/gpt-oss-20b" },
  { id: "cerebras", name: "Cerebras", keyUrl: "https://cloud.cerebras.ai", defaultModel: "llama3.1-8b" },
  { id: "mistral", name: "Mistral", keyUrl: "https://console.mistral.ai/api-keys", defaultModel: "mistral-small-latest" },
  { id: "openrouter", name: "OpenRouter", keyUrl: "https://openrouter.ai/keys", defaultModel: "meta-llama/llama-3.3-70b-instruct:free" },
  { id: "custom", name: "Otra (compatible con OpenAI)", keyUrl: "", defaultModel: "" },
  // No es una IA: buscador de internet para el buscador de cupones (1.000 búsquedas gratis al mes, sin tarjeta).
  { id: "tavily", name: "Tavily (buscador de internet)", keyUrl: "https://app.tavily.com", defaultModel: "basic" },
  // Tampoco es una IA: resultados de Google Shopping para el buscador de productos (plan gratis mensual).
  { id: "serpapi", name: "SerpApi (Google Shopping)", keyUrl: "https://serpapi.com/manage-api-key", defaultModel: "google_shopping" },
  // Tampoco: precio mínimo registrado en tiendas chilenas, para saber si una oferta es real (US$5 gratis al mes).
  { id: "apify", name: "Apify (historial de precios)", keyUrl: "https://console.apify.com/settings/integrations", defaultModel: "chile-retail-data" },
] as const;
export type AiProviderId = (typeof AI_PROVIDER_INFO)[number]["id"];

const OPENAI_URLS: Record<string, string> = {
  groq: "https://api.groq.com/openai/v1/chat/completions",
  cerebras: "https://api.cerebras.ai/v1/chat/completions",
  mistral: "https://api.mistral.ai/v1/chat/completions",
  openrouter: "https://openrouter.ai/api/v1/chat/completions",
};

/**
 * Arma la IA a partir de una clave guardada. Devuelve un texto de error si algo no sirve
 * (modelo pagado de OpenRouter, URL que no es https...).
 */
export function providerFromKey(s: { provider: string; key: string; model?: string | null; baseUrl?: string | null; label?: string | null }): LlmProvider | string {
  const info = AI_PROVIDER_INFO.find((p) => p.id === s.provider);
  if (!info) return "IA desconocida";
  const model = s.model?.trim() || info.defaultModel;
  if (s.provider === "gemini")
    return { id: "gemini", name: info.name, kind: "gemini", url: "https://generativelanguage.googleapis.com/v1beta/models", key: s.key, model };
  if (s.provider === "tavily") {
    if (model !== "basic" && model !== "advanced") return 'En Tavily el modelo es "basic" (1 crédito por búsqueda) o "advanced" (2 créditos).';
    return { id: "tavily", name: "Tavily", kind: "tavily", url: TAVILY_URL, key: s.key, model };
  }
  if (s.provider === "serpapi") return { id: "serpapi", name: "SerpApi", kind: "serpapi", url: SERPAPI_URL, key: s.key, model: info.defaultModel };
  if (s.provider === "apify") return { id: "apify", name: "Apify", kind: "apify", url: APIFY_URL, key: s.key, model: info.defaultModel };
  if (s.provider === "openrouter" && !model.endsWith(":free")) return 'En OpenRouter solo se aceptan modelos gratis (terminan en ":free").';
  if (s.provider === "custom") {
    const base = s.baseUrl?.trim() ?? "";
    if (!/^https:\/\/[^\s/]+\.[^\s]+$/.test(base)) return "La URL debe empezar con https://";
    if (!model) return "Falta el modelo";
    return {
      id: "custom",
      name: s.label?.trim().slice(0, 40) || "IA propia",
      kind: "openai",
      url: /\/chat\/completions$/.test(base) ? base : `${base.replace(/\/+$/, "")}/chat/completions`,
      key: s.key,
      model,
    };
  }
  return { id: info.id, name: info.name, kind: "openai", url: OPENAI_URLS[info.id]!, key: s.key, model };
}

const TAVILY_URL = "https://api.tavily.com/search";
const APIFY_URL = "https://api.apify.com/v2/acts/scrape_the_planet~chile-retail-data/run-sync-get-dataset-items";
const SERPAPI_URL = "https://serpapi.com/search.json";

type Env = Record<string, string | undefined>;
const v = (env: Env, k: string) => env[k]?.trim() || undefined;
// core también corre en la extensión (sin Node): ahí no hay variables de entorno.
const processEnv = (): Env => (globalThis as { process?: { env: Env } }).process?.env ?? {};

export function llmProviders(env: Env = processEnv()): LlmProvider[] {
  const list: LlmProvider[] = [];
  const gemini = v(env, "LLM_API_KEY");
  if (gemini)
    list.push({ id: "gemini", name: "Gemini", kind: "gemini", url: "https://generativelanguage.googleapis.com/v1beta/models", key: gemini, model: v(env, "LLM_MODEL") ?? "gemini-flash-lite-latest" });
  const openai = (id: string, name: string, url: string, keyVar: string, modelVar: string, model: string) => {
    const key = v(env, keyVar);
    if (key) list.push({ id, name, kind: "openai", url, key, model: v(env, modelVar) ?? model });
  };
  openai("groq", "Groq", "https://api.groq.com/openai/v1/chat/completions", "GROQ_API_KEY", "GROQ_MODEL", "openai/gpt-oss-20b");
  openai("cerebras", "Cerebras", "https://api.cerebras.ai/v1/chat/completions", "CEREBRAS_API_KEY", "CEREBRAS_MODEL", "llama3.1-8b");
  openai("mistral", "Mistral", "https://api.mistral.ai/v1/chat/completions", "MISTRAL_API_KEY", "MISTRAL_MODEL", "mistral-small-latest");
  const orModel = v(env, "OPENROUTER_MODEL") ?? "meta-llama/llama-3.3-70b-instruct:free";
  // OpenRouter tiene modelos pagados: solo se aceptan los gratis (terminan en ":free").
  if (v(env, "OPENROUTER_API_KEY") && orModel.endsWith(":free"))
    openai("openrouter", "OpenRouter", "https://openrouter.ai/api/v1/chat/completions", "OPENROUTER_API_KEY", "OPENROUTER_MODEL", orModel);
  const ollama = v(env, "OLLAMA_URL");
  if (ollama && /^https?:\/\//.test(ollama))
    list.push({ id: "ollama", name: "Ollama", kind: "openai", url: `${ollama.replace(/\/+$/, "")}/v1/chat/completions`, model: v(env, "OLLAMA_MODEL") ?? "llama3.2" });
  const custom = v(env, "LLM_CUSTOM_URL");
  if (custom && /^https:\/\//.test(custom) && v(env, "LLM_CUSTOM_MODEL"))
    list.push({
      id: "custom",
      name: v(env, "LLM_CUSTOM_NAME") ?? "IA propia",
      kind: "openai",
      url: /\/chat\/completions$/.test(custom) ? custom : `${custom.replace(/\/+$/, "")}/chat/completions`,
      key: v(env, "LLM_CUSTOM_KEY"),
      model: v(env, "LLM_CUSTOM_MODEL")!,
    });

  const order = (v(env, "LLM_ORDER") ?? "").toLowerCase().split(/[\s,]+/).filter(Boolean);
  if (!order.length) return list;
  const rank = (p: LlmProvider) => (order.includes(p.id) ? order.indexOf(p.id) : order.length + list.indexOf(p));
  return [...list].sort((a, b) => rank(a) - rank(b));
}

export function llmAvailable(env: Env = processEnv()): boolean {
  return llmProviders(env).length > 0;
}

/** Saca el primer objeto JSON de la respuesta (algunas IAs lo envuelven en ```json o agregan texto). */
export function extractJson(raw: string): unknown {
  const s = raw.replace(/^```(?:json)?\s*|\s*```$/g, "").trim();
  try {
    return JSON.parse(s);
  } catch {
    const a = s.indexOf("{");
    const b = s.lastIndexOf("}");
    if (a >= 0 && b > a) return JSON.parse(s.slice(a, b + 1));
    throw new Error("La IA no respondió JSON");
  }
}

/** Error de una IA con su código HTTP y el mensaje que ella dio (sin la clave). */
export class LlmError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly detail: string,
  ) {
    super(message);
  }
}

export async function failure(p: LlmProvider, res: Response): Promise<LlmError> {
  let detail = "";
  try {
    const body = (await res.text()).slice(0, 2000);
    try {
      const j = JSON.parse(body) as { error?: { message?: string } | string; message?: string };
      detail = typeof j.error === "string" ? j.error : (j.error?.message ?? j.message ?? "");
    } catch {
      detail = body;
    }
  } catch {
    /* sin cuerpo */
  }
  if (p.key) detail = detail.split(p.key).join("***");
  detail = detail.replace(/\s+/g, " ").trim().slice(0, 180);
  return new LlmError(`${p.name} respondió ${res.status}${detail ? `: ${detail}` : ""}`, res.status, detail);
}

// Los modelos que "piensan" gastan tokens antes de escribir: con muy pocos, la respuesta llega vacía.
const MIN_TOKENS = 1024;

/** Imagen para leer junto al texto (base64 sin el prefijo data:). */
export interface LlmImage {
  data: string;
  mime: string;
}

async function callOne(
  p: LlmProvider,
  instructions: string,
  input: string,
  maxTokens: number,
  fetchImpl: typeof fetch,
  json = true,
  image?: LlmImage,
): Promise<string> {
  const tokens = Math.max(maxTokens, MIN_TOKENS);
  if (p.kind === "gemini") {
    const res = await fetchImpl(`${p.url}/${encodeURIComponent(p.model)}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": p.key! },
      body: JSON.stringify({
        contents: [
          {
            role: "user",
            parts: [{ text: instructions }, { text: input }, ...(image ? [{ inline_data: { mime_type: image.mime, data: image.data } }] : [])],
          },
        ],
        generationConfig: { ...(json && { responseMimeType: "application/json" }), temperature: 0.2, maxOutputTokens: tokens },
      }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw await failure(p, res);
    const data = (await res.json()) as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
    return data.candidates?.[0]?.content?.parts?.map((x) => x.text ?? "").join("") ?? "";
  }
  const res = await fetchImpl(p.url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(p.key && { Authorization: `Bearer ${p.key}` }) },
    body: JSON.stringify({
      model: p.model,
      temperature: 0.2,
      max_tokens: tokens,
      // gpt-oss "piensa" antes de responder: en Groq se le pide poco (gasta menos del límite gratis).
      ...(p.id === "groq" && /gpt-oss/.test(p.model) && { reasoning_effort: "low" }),
      messages: [
        { role: "system", content: instructions },
        {
          role: "user",
          // Con imagen: formato de partes de OpenAI (los modelos sin visión responden error y se prueba la siguiente IA).
          content: image
            ? [
                { type: "text", text: input },
                { type: "image_url", image_url: { url: `data:${image.mime};base64,${image.data}` } },
              ]
            : input,
        },
      ],
    }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw await failure(p, res);
  const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
  return data.choices?.[0]?.message?.content ?? "";
}

/** Modelos de texto que la cuenta tiene disponibles (para reemplazar uno retirado). */
export async function listModels(p: LlmProvider, fetchImpl: typeof fetch = fetch): Promise<string[]> {
  if (p.kind === "gemini") {
    const res = await fetchImpl(`${p.url}?pageSize=200`, { headers: { "x-goog-api-key": p.key! }, signal: AbortSignal.timeout(15_000) });
    if (!res.ok) return [];
    const data = (await res.json()) as { models?: { name?: string; supportedGenerationMethods?: string[] }[] };
    return (data.models ?? [])
      .filter((m) => m.supportedGenerationMethods?.includes("generateContent"))
      .map((m) => (m.name ?? "").replace(/^models\//, ""))
      .filter(Boolean);
  }
  const res = await fetchImpl(p.url.replace(/\/chat\/completions$/, "/models"), {
    headers: { ...(p.key && { Authorization: `Bearer ${p.key}` }) },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) return [];
  const data = (await res.json()) as { data?: { id?: string }[] };
  return (data.data ?? []).map((m) => m.id ?? "").filter(Boolean);
}

/** Familias de modelos de chat (texto → texto). Lo demás (voz, audio, imagen, embeddings) no sirve para resumir. */
const CHAT_FAMILY = /llama|gpt-oss|qwen|gemma|gemini|mistral|mixtral|ministral|kimi|deepseek|glm|phi|command|granite|hermes/i;
const NOT_CHAT =
  /embed|whisper|tts|audio|image|vision|guard|moderation|aqa|imagen|veo|learnlm|transcri|speech|realtime|ocr|orpheus|playai|voice|compound|safety|prompt-guard|codestral-embed|rerank/i;

/**
 * Modelos de chat disponibles, del más conveniente al menos: livianos primero ("flash", "lite", "instant", "8b"),
 * sin preview ni experimentales al principio. En OpenRouter, solo gratis (":free").
 */
export function rankModels(models: string[], providerId: string): string[] {
  const ok = models.filter((m) => CHAT_FAMILY.test(m) && !NOT_CHAT.test(m) && (providerId !== "openrouter" || m.endsWith(":free")));
  const score = (m: string) =>
    (/flash-lite|lite|instant|small|mini|8b|20b/i.test(m) ? 3 : 0) +
    (/flash|latest|versatile|instruct/i.test(m) ? 1 : 0) -
    (/preview|exp|thinking/i.test(m) ? 2 : 0);
  return [...ok].sort((a, b) => score(b) - score(a));
}

export function pickModel(models: string[], providerId: string): string | undefined {
  return rankModels(models, providerId)[0];
}

export type KeyCheck = { ok: true; model: string; note?: string } | { ok: false; error: string };

/**
 * Prueba una clave: basta que la IA conteste (no hace falta JSON). Si el modelo no existe o fue retirado,
 * busca uno disponible en la cuenta y lo usa. Un 429 (límite) igual prueba que la clave es válida.
 */
const serpapiAccount = (p: LlmProvider, fetchImpl: typeof fetch) =>
  fetchImpl(`https://serpapi.com/account.json?api_key=${encodeURIComponent(p.key ?? "")}`, { signal: AbortSignal.timeout(15_000) });

/** Búsquedas de Google que quedan este mes (no gasta ninguna). */
export async function serpapiLeft(p: LlmProvider, fetchImpl: typeof fetch = fetch): Promise<number | undefined> {
  const res = await serpapiAccount(p, fetchImpl);
  return res.ok ? ((await res.json()) as { total_searches_left?: number }).total_searches_left : undefined;
}

export async function checkKey(p: LlmProvider, fetchImpl: typeof fetch = fetch): Promise<KeyCheck> {
  if (p.kind === "tavily") {
    try {
      await tavilySearch(p, "cupones de descuento Chile", { maxResults: 1, fetchImpl });
      return { ok: true, model: p.model };
    } catch (e) {
      const err = e instanceof LlmError ? e : undefined;
      if (err && (err.status === 401 || err.status === 403)) return { ok: false, error: `Tavily dice que la clave no es válida (${err.detail || err.status}).` };
      if (err?.status === 429 || err?.status === 432) return { ok: true, model: p.model, note: "Tavily aceptó la clave, pero llegaste al límite de tu plan este mes." };
      return { ok: false, error: `No se pudo conectar con Tavily: ${(e as Error).message}`.slice(0, 220) };
    }
  }
  if (p.kind === "serpapi") {
    try {
      // Datos de la cuenta: comprueba la clave sin gastar una búsqueda.
      const res = await serpapiAccount(p, fetchImpl);
      if (res.ok) {
        const left = ((await res.json()) as { total_searches_left?: number }).total_searches_left;
        return { ok: true, model: p.model, note: left != null ? `Te quedan ${left} búsquedas este mes.` : undefined };
      }
      return { ok: false, error: res.status === 401 ? "SerpApi dice que la clave no es válida." : `SerpApi respondió ${res.status}.` };
    } catch {
      return { ok: false, error: "No se pudo conectar con SerpApi." };
    }
  }
  if (p.kind === "apify") {
    try {
      const left = await apifyLeft(p, fetchImpl);
      return { ok: true, model: p.model, note: `Te quedan US$${left.toFixed(2).replace(".", ",")} gratis este mes.` };
    } catch (e) {
      return { ok: false, error: /HTTP 40[13]/.test((e as Error).message) ? "Apify dice que la clave no es válida." : "No se pudo conectar con Apify." };
    }
  }
  const ping = (model: string) => callOne({ ...p, model }, "Responde solo: ok", "ok", 16, fetchImpl, false);
  try {
    await ping(p.model);
    return { ok: true, model: p.model };
  } catch (e) {
    const err = e instanceof LlmError ? e : undefined;
    if (!err) return { ok: false, error: `No se pudo conectar con ${p.name}: ${(e as Error).message}`.slice(0, 220) };
    if (err.status === 401 || err.status === 403) return { ok: false, error: `${p.name} dice que la clave no es válida (${err.detail || err.status}).` };
    if (err.status === 429) return { ok: true, model: p.model, note: `${p.name} aceptó la clave, pero ahora está en su límite gratis; se usará cuando se libere.` };
    const modelProblem = err.status === 404 || (err.status === 400 && /model|decommission|deprecat|not found|does not exist|not supported/i.test(err.detail));
    if (!modelProblem) return { ok: false, error: err.message };
    const candidates = rankModels((await listModels(p, fetchImpl).catch(() => [])).filter((m) => m !== p.model), p.id);
    if (!candidates.length)
      return { ok: false, error: `${p.name} aceptó la clave, pero el modelo "${p.model}" no está disponible y no encontré otro de chat. Escribe uno en "Modelo".` };
    // Se prueban hasta 4: alguno puede pedir aceptar términos o estar caído.
    let last = "";
    for (const other of candidates.slice(0, 4)) {
      try {
        await ping(other);
        return { ok: true, model: other, note: `El modelo "${p.model}" ya no está disponible; se usa "${other}".` };
      } catch (e2) {
        if (e2 instanceof LlmError && e2.status === 429)
          return { ok: true, model: other, note: `Se usará "${other}" (ahora está en su límite gratis; se usará cuando se libere).` };
        last = (e2 as Error).message;
      }
    }
    return {
      ok: false,
      error: `${p.name} aceptó la clave, pero ningún modelo respondió (probé ${candidates.slice(0, 4).join(", ")}). Último error: ${last}`.slice(0, 400),
    };
  }
}

/**
 * Pide una respuesta JSON a la primera IA que funcione. Si una falla (límite gratis, caída, JSON inválido),
 * prueba la siguiente. Devuelve null si ninguna respondió. `onError` recibe lo que falló (sin claves).
 */
export async function askLlmJson(
  instructions: string,
  input: string,
  opts: {
    maxTokens?: number;
    fetchImpl?: typeof fetch;
    providers?: LlmProvider[];
    onError?: (msg: string) => void;
    /** Imagen para leer (solo con IAs que aceptan imágenes; las demás fallan y se sigue con la siguiente). */
    image?: LlmImage;
  } = {},
): Promise<{ json: unknown; provider: LlmProvider } | null> {
  for (const p of opts.providers ?? llmProviders()) {
    try {
      const raw = await callOne(p, instructions, input, opts.maxTokens ?? 400, opts.fetchImpl ?? fetch, true, opts.image);
      return { json: extractJson(raw), provider: p };
    } catch (e) {
      opts.onError?.(`${p.name}: ${e instanceof Error ? e.message : String(e)}`.slice(0, 160));
    }
  }
  return null;
}

/* ----------------------------------------------------------------------------------------------------------
 * Búsqueda en internet con IA (buscador de cupones). Solo IAs que buscan en la web desde su propia API,
 * sin raspar páginas: Gemini con "Google Search" y Groq con sus modelos "compound" (búsqueda incluida).
 * Ambas tienen plan gratis con un tope diario de búsquedas.
 * -------------------------------------------------------------------------------------------------------- */

export interface WebSource {
  url: string;
  title?: string;
  /** Fragmento de la página (Groq lo entrega; Gemini no). */
  content?: string;
}

export interface WebAnswer {
  text: string;
  sources: WebSource[];
  provider: LlmProvider;
}

/** IAs de la lista que pueden buscar en internet (con el modelo que busca). */
export function webSearchProviders(list: LlmProvider[], env: Env = processEnv()): LlmProvider[] {
  const out: LlmProvider[] = [];
  for (const p of list) {
    if (p.kind === "gemini") out.push(p);
    // Groq: los gpt-oss buscan con su herramienta "browser_search" (las cuentas nuevas no tienen los "compound").
    // Cada modelo tiene su propio tope diario de tokens: se usan los dos (si uno se agota, sigue el otro).
    else if (p.id === "groq") {
      const models = v(env, "GROQ_SEARCH_MODEL")?.split(/[\s,]+/).filter(Boolean) ?? ["openai/gpt-oss-120b", "openai/gpt-oss-20b"];
      for (const model of models) out.push({ ...p, name: `${p.name} ${model.replace(/^openai\//, "")}`, model });
    }
  }
  // Sin repetir la misma clave (puede estar en el .env y en Ajustes).
  return out.filter((p, i) => out.findIndex((q) => q.id === p.id && q.key === p.key && q.model === p.model) === i);
}

async function searchOne(p: LlmProvider, prompt: string, fetchImpl: typeof fetch, timeoutMs: number): Promise<Omit<WebAnswer, "provider">> {
  if (p.kind === "gemini") {
    // Google Search no se puede combinar con responseMimeType JSON: el JSON se pide en el texto.
    const res = await fetchImpl(`${p.url}/${encodeURIComponent(p.model)}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": p.key! },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        tools: [{ google_search: {} }],
        generationConfig: { temperature: 0.1, maxOutputTokens: 4096 },
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw await failure(p, res);
    const data = (await res.json()) as {
      candidates?: {
        content?: { parts?: { text?: string }[] };
        groundingMetadata?: { groundingChunks?: { web?: { uri?: string; title?: string } }[] };
      }[];
    };
    const c = data.candidates?.[0];
    return {
      text: c?.content?.parts?.map((x) => x.text ?? "").join("") ?? "",
      sources: (c?.groundingMetadata?.groundingChunks ?? [])
        .map((g) => ({ url: g.web?.uri ?? "", title: g.web?.title }))
        .filter((s) => /^https:\/\//.test(s.url)),
    };
  }
  const res = await fetchImpl(p.url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(p.key && { Authorization: `Bearer ${p.key}` }) },
    body: JSON.stringify({
      model: p.model,
      temperature: 0.1,
      // Los gpt-oss "piensan" y leen páginas antes de responder: necesitan margen.
      max_tokens: 8192,
      messages: [{ role: "user", content: prompt }],
      // "compound" busca solo; los demás modelos de Groq usan la herramienta browser_search.
      ...(!/^groq\/compound/.test(p.model) && { tools: [{ type: "browser_search" }] }),
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw await failure(p, res);
  const data = (await res.json()) as { choices?: { message?: { content?: string; executed_tools?: unknown[] } }[] };
  const m = data.choices?.[0]?.message;
  return { text: m?.content ?? "", sources: toolSources(m?.executed_tools ?? []) };
}

/**
 * Páginas que leyó la herramienta de búsqueda de Groq. Formato "compound": search_results.results[] con url/title/
 * content; formato "browser_search": texto libre en output. Se toma lo que haya: links y el texto leído (sirve
 * para comprobar que un código aparece de verdad en una página).
 */
export function toolSources(tools: unknown[]): WebSource[] {
  const out: WebSource[] = [];
  for (const t of tools) {
    const tool = t as { search_results?: { results?: { url?: string; title?: string; content?: string }[] }; output?: unknown };
    for (const r of tool.search_results?.results ?? []) {
      if (r.url && /^https?:\/\//.test(r.url)) out.push({ url: r.url, title: r.title, content: r.content?.slice(0, 3000) });
    }
    const text = typeof tool.output === "string" ? tool.output : tool.output ? JSON.stringify(tool.output) : "";
    if (text) {
      const urls = [...new Set(text.match(/https?:\/\/[^\s"'<>)\]【】†]+/g) ?? [])];
      out.push({ url: urls[0] ?? "https://groq.com/browser-search", title: "Páginas leídas", content: text.slice(0, 20_000) });
      for (const u of urls.slice(1, 15)) out.push({ url: u });
    }
  }
  return out;
}

/**
 * Pregunta con búsqueda en internet a la primera IA que funcione (rota desde `start` para repartir las
 * consultas entre las IAs). Devuelve null si ninguna respondió.
 */
export async function askWebSearch(
  prompt: string,
  opts: { providers: LlmProvider[]; start?: number; fetchImpl?: typeof fetch; timeoutMs?: number; onError?: (p: LlmProvider, msg: string) => void },
): Promise<WebAnswer | null> {
  const list = opts.providers;
  for (let i = 0; i < list.length; i++) {
    const p = list[((opts.start ?? 0) + i) % list.length]!;
    try {
      const r = await searchOne(p, prompt, opts.fetchImpl ?? fetch, opts.timeoutMs ?? 40_000);
      if (r.text.trim()) return { ...r, provider: p };
      opts.onError?.(p, `${p.name}: respuesta vacía`);
    } catch (e) {
      opts.onError?.(p, `${p.name}: ${e instanceof Error ? e.message : String(e)}`.slice(0, 200));
    }
  }
  return null;
}


// ─── Tavily: buscador de internet (no es una IA) ─────────────────────────────

/** Tavily desde el .env (opcional; normalmente la clave se pega en Ajustes). */
export function tavilyFromEnv(env: Env = processEnv()): LlmProvider | undefined {
  const key = v(env, "TAVILY_API_KEY");
  return key ? { id: "tavily", name: "Tavily", kind: "tavily", url: TAVILY_URL, key, model: v(env, "TAVILY_DEPTH") === "advanced" ? "advanced" : "basic" } : undefined;
}

export interface TavilyPage extends WebSource {
  /** Fecha de publicación (AAAA-MM-DD), si Tavily la sabe. */
  published?: string;
}

/**
 * Una búsqueda en Tavily: páginas con su texto (el resumen relevante y, si hay, el texto completo recortado).
 * "basic" gasta 1 crédito; "advanced" 2. Errores con el código HTTP (401 clave, 432/429 límite del plan).
 */
export async function tavilySearch(
  p: LlmProvider,
  query: string,
  opts: { maxResults?: number; days?: number; fetchImpl?: typeof fetch; timeoutMs?: number } = {},
): Promise<TavilyPage[]> {
  const res = await (opts.fetchImpl ?? fetch)(p.url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${p.key}` },
    body: JSON.stringify({
      query: query.slice(0, 380),
      search_depth: p.model === "advanced" ? "advanced" : "basic",
      max_results: opts.maxResults ?? 8,
      include_raw_content: true,
      include_answer: false,
      country: "chile",
      ...(opts.days && { days: opts.days }),
    }),
    signal: AbortSignal.timeout(opts.timeoutMs ?? 25_000),
  });
  if (!res.ok) throw await failure(p, res);
  const data = (await res.json()) as { results?: { url?: string; title?: string; content?: string; raw_content?: string | null; published_date?: string }[] };
  return (data.results ?? [])
    .filter((r) => r.url && /^https?:\/\//.test(r.url))
    .map((r) => {
      const published = r.published_date ? new Date(r.published_date) : undefined;
      return {
        url: r.url!,
        title: r.title?.slice(0, 120),
        // Resumen + texto completo recortado alrededor de las palabras que importan (cupón, código, %, banco...).
        content: [r.content ?? "", focusText(r.raw_content ?? "")].filter(Boolean).join("\n…\n").slice(0, 6_000),
        published: published && !Number.isNaN(published.getTime()) ? published.toISOString().slice(0, 10) : undefined,
      };
    });
}

/** Trozos del texto de una página alrededor de cupones, códigos y descuentos (para no mandarle a la IA páginas enteras). */
export function focusText(text: string, max = 4_000): string {
  if (!text) return "";
  const t = text.replace(/\s+/g, " ");
  if (t.length <= max) return t;
  const re = /cup[oó]n|c[oó]digo|code|descuento|dcto|%|cuotas|tarjeta|banco|bin\b|v[aá]lido|vence|vigencia/gi;
  const parts: string[] = [];
  let used = 0;
  let last = -1;
  for (const m of t.matchAll(re)) {
    const i = m.index ?? 0;
    if (i < last) continue;
    const from = Math.max(0, i - 200);
    const to = Math.min(t.length, i + 300);
    parts.push(t.slice(from, to));
    used += to - from;
    last = to;
    if (used >= max) break;
  }
  return (parts.length ? parts.join(" … ") : t.slice(0, max)).slice(0, max);
}
