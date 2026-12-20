import { describe, expect, it } from "vitest";
import { askLlmJson, checkKey, extractJson, llmProviders, providerFromKey, type LlmProvider } from "./llm";

describe("IAs configuradas", () => {
  it("solo las que tienen clave, en el orden pedido", () => {
    const env = { LLM_API_KEY: "g", GROQ_API_KEY: "q", MISTRAL_API_KEY: " ", LLM_ORDER: "groq, gemini" };
    expect(llmProviders(env).map((p) => p.id)).toEqual(["groq", "gemini"]);
  });
  it("OpenRouter solo con modelos gratis", () => {
    expect(llmProviders({ OPENROUTER_API_KEY: "o" }).map((p) => p.id)).toEqual(["openrouter"]);
    expect(llmProviders({ OPENROUTER_API_KEY: "o", OPENROUTER_MODEL: "openai/gpt-4o" })).toEqual([]);
  });
  it("Ollama local y una IA propia compatible con OpenAI", () => {
    const ps = llmProviders({ OLLAMA_URL: "http://localhost:11434/", LLM_CUSTOM_URL: "https://ia.ejemplo.cl/v1", LLM_CUSTOM_MODEL: "m" });
    expect(ps.map((p) => p.url)).toEqual(["http://localhost:11434/v1/chat/completions", "https://ia.ejemplo.cl/v1/chat/completions"]);
  });
});

describe("claves pegadas en Ajustes", () => {
  it("arma la IA con su URL y modelo por defecto", () => {
    expect(providerFromKey({ provider: "groq", key: "k" })).toMatchObject({ url: "https://api.groq.com/openai/v1/chat/completions", model: "openai/gpt-oss-20b" });
    expect(providerFromKey({ provider: "gemini", key: "k", model: "otro" })).toMatchObject({ kind: "gemini", model: "otro" });
  });
  it("rechaza modelos pagados de OpenRouter y URLs sin https", () => {
    expect(typeof providerFromKey({ provider: "openrouter", key: "k", model: "openai/gpt-4o" })).toBe("string");
    expect(typeof providerFromKey({ provider: "custom", key: "k", model: "m", baseUrl: "http://x.cl/v1" })).toBe("string");
    expect(providerFromKey({ provider: "custom", key: "k", model: "m", baseUrl: "https://x.cl/v1", label: "Mía" })).toMatchObject({
      name: "Mía",
      url: "https://x.cl/v1/chat/completions",
    });
    expect(typeof providerFromKey({ provider: "otra", key: "k" })).toBe("string");
  });
});

describe("probar una clave", () => {
  const groq = () => providerFromKey({ provider: "groq", key: "clave-secreta-123" }) as LlmProvider;
  const ok = () => new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }));

  it("clave inválida: lo dice, sin mostrar la clave", async () => {
    const f = (async () =>
      new Response(JSON.stringify({ error: { message: "Invalid API Key clave-secreta-123" } }), { status: 401 })) as unknown as typeof fetch;
    const r = await checkKey(groq(), f);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error).toMatch(/no es válida/);
    expect(!r.ok && r.error).not.toContain("clave-secreta-123");
  });

  it("modelo retirado: busca otro de chat (nunca uno de voz) y salta los que fallan", async () => {
    // Caso real (Groq, 2026-12-08): el reemplazo elegido era "orpheus" (texto a voz), que además pide aceptar términos.
    const tried: string[] = [];
    const f = (async (url: string, init?: RequestInit) => {
      if (url.endsWith("/models"))
        return new Response(
          JSON.stringify({
            data: [
              { id: "whisper-large-v3" },
              { id: "canopylabs/orpheus-v1-english" },
              { id: "openai/gpt-oss-safeguard-20b" },
              { id: "qwen/qwen3.8-27b" },
              { id: "openai/gpt-oss-120b" },
            ],
          }),
        );
      const model = JSON.parse(String(init?.body)).model as string;
      tried.push(model);
      if (model === "openai/gpt-oss-20b")
        return new Response(JSON.stringify({ error: { message: "The model `openai/gpt-oss-20b` has been decommissioned" } }), { status: 400 });
      if (model === "qwen/qwen3.8-27b") return new Response(JSON.stringify({ error: { message: "requires terms acceptance" } }), { status: 400 });
      return ok();
    }) as unknown as typeof fetch;
    const r = await checkKey(groq(), f);
    expect(r).toMatchObject({ ok: true, model: "openai/gpt-oss-120b" });
    expect(tried.some((m) => /orpheus|whisper|safeguard/.test(m))).toBe(false);
  });

  it("en su límite gratis (429): la clave sirve igual", async () => {
    const f = (async () => new Response("{}", { status: 429 })) as unknown as typeof fetch;
    expect(await checkKey(groq(), f)).toMatchObject({ ok: true });
  });

  it("responde texto (no JSON): basta para probar la clave", async () => {
    expect(await checkKey(groq(), (async () => ok()) as unknown as typeof fetch)).toMatchObject({ ok: true });
  });
});

describe("askLlmJson", () => {
  it("si una IA llega a su límite, usa la siguiente", async () => {
    const errors: string[] = [];
    const fetchImpl = (async (url: string) =>
      url.includes("groq")
        ? new Response("{}", { status: 429 })
        : new Response(JSON.stringify({ choices: [{ message: { content: 'Aquí va: {"ok": true}' } }] }))) as unknown as typeof fetch;
    const r = await askLlmJson("instrucciones", "texto", {
      fetchImpl,
      providers: llmProviders({ GROQ_API_KEY: "q", MISTRAL_API_KEY: "m" }),
      onError: (e) => errors.push(e),
    });
    expect(r?.provider.id).toBe("mistral");
    expect(r?.json).toEqual({ ok: true });
    expect(errors).toEqual(["Groq: Groq respondió 429"]);
  });
  it("sin IAs devuelve null", async () => {
    expect(await askLlmJson("a", "b", { providers: [] })).toBeNull();
  });
  it("JSON envuelto en ```", () => {
    expect(extractJson('```json\n{"a":1}\n```')).toEqual({ a: 1 });
  });
});

describe("toolSources (páginas leídas por Groq)", () => {
  it("lee el formato compound y el de browser_search", async () => {
    const { toolSources } = await import("./llm");
    const r = toolSources([
      { search_results: { results: [{ url: "https://a.cl/x", title: "A", content: "código PARIS10" }] } },
      { type: "browser.search", output: "【0†Cupones Paris†https://www.paris.cl/cupones】 usa PARIS15 hoy https://reddit.com/r/chile/1" },
    ]);
    expect(r.map((s) => s.url)).toEqual(["https://a.cl/x", "https://www.paris.cl/cupones", "https://reddit.com/r/chile/1"]);
    expect(r[1]!.content).toContain("PARIS15");
  });
});
