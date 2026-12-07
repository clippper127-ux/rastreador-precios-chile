import { describe, expect, it } from "vitest";
import { askLlmJson, extractJson, llmProviders, providerFromKey } from "./llm";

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
    expect(providerFromKey({ provider: "groq", key: "k" })).toMatchObject({ url: "https://api.groq.com/openai/v1/chat/completions", model: "llama-3.1-8b-instant" });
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
