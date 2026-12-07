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

export interface LlmProvider {
  id: string;
  name: string;
  kind: "gemini" | "openai";
  /** Endpoint completo (Gemini: base; OpenAI: .../chat/completions). */
  url: string;
  key?: string;
  model: string;
}

/** IAs que se pueden agregar desde Ajustes (pegando la clave en la web). */
export const AI_PROVIDER_INFO = [
  { id: "gemini", name: "Gemini", keyUrl: "https://aistudio.google.com/apikey", defaultModel: "gemini-flash-lite-latest" },
  { id: "groq", name: "Groq", keyUrl: "https://console.groq.com/keys", defaultModel: "llama-3.1-8b-instant" },
  { id: "cerebras", name: "Cerebras", keyUrl: "https://cloud.cerebras.ai", defaultModel: "llama3.1-8b" },
  { id: "mistral", name: "Mistral", keyUrl: "https://console.mistral.ai/api-keys", defaultModel: "mistral-small-latest" },
  { id: "openrouter", name: "OpenRouter", keyUrl: "https://openrouter.ai/keys", defaultModel: "meta-llama/llama-3.3-70b-instruct:free" },
  { id: "custom", name: "Otra (compatible con OpenAI)", keyUrl: "", defaultModel: "" },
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
  openai("groq", "Groq", "https://api.groq.com/openai/v1/chat/completions", "GROQ_API_KEY", "GROQ_MODEL", "llama-3.1-8b-instant");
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

async function callOne(p: LlmProvider, instructions: string, input: string, maxTokens: number, fetchImpl: typeof fetch): Promise<string> {
  if (p.kind === "gemini") {
    const res = await fetchImpl(`${p.url}/${encodeURIComponent(p.model)}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": p.key! },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: instructions }, { text: input }] }],
        generationConfig: { responseMimeType: "application/json", temperature: 0.2, maxOutputTokens: maxTokens },
      }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw new Error(`${p.name} respondió ${res.status}`);
    const data = (await res.json()) as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
    return data.candidates?.[0]?.content?.parts?.map((x) => x.text ?? "").join("") ?? "";
  }
  const res = await fetchImpl(p.url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(p.key && { Authorization: `Bearer ${p.key}` }) },
    body: JSON.stringify({
      model: p.model,
      temperature: 0.2,
      max_tokens: maxTokens,
      messages: [
        { role: "system", content: instructions },
        { role: "user", content: input },
      ],
    }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`${p.name} respondió ${res.status}`);
  const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
  return data.choices?.[0]?.message?.content ?? "";
}

/**
 * Pide una respuesta JSON a la primera IA que funcione. Si una falla (límite gratis, caída, JSON inválido),
 * prueba la siguiente. Devuelve null si ninguna respondió. `onError` recibe lo que falló (sin claves).
 */
export async function askLlmJson(
  instructions: string,
  input: string,
  opts: { maxTokens?: number; fetchImpl?: typeof fetch; providers?: LlmProvider[]; onError?: (msg: string) => void } = {},
): Promise<{ json: unknown; provider: LlmProvider } | null> {
  for (const p of opts.providers ?? llmProviders()) {
    try {
      const raw = await callOne(p, instructions, input, opts.maxTokens ?? 400, opts.fetchImpl ?? fetch);
      return { json: extractJson(raw), provider: p };
    } catch (e) {
      opts.onError?.(`${p.name}: ${e instanceof Error ? e.message : String(e)}`.slice(0, 160));
    }
  }
  return null;
}
