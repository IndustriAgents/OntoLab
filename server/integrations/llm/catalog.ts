import { OLLAMA_BASE } from "./settings.ts";

import { MOCK_LLM } from "../../config.ts";
import { HttpError } from "../../http.ts";
import { cliProviders, type CliProviderId } from "../../cli/catalog.ts";
import { customProviderInfos, type CustomProviderId } from "./customProviders.ts";

export type ProviderId = "openai" | "gemini" | "claude" | "deepseek" | "ollama" | "mock" | CliProviderId | CustomProviderId;

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

export interface ProviderInfo {
  id: ProviderId;
  label: string;
  enabled: boolean;
  models: string[];
  reasoningEfforts?: Record<string, string[]>;
  /** Effective context windows declared by the installed CLI catalog, after its headroom policy. */
  contextWindows?: Record<string, number>;
  /** models that cannot be used for structured extraction (no forced tool calls) */
  chatOnlyModels?: string[];
  /** true when the provider can read PDFs as images (vision) */
  supportsVision?: boolean;
  kind?: "cli";
  disabledReason?: string;
  authStatus?: "unknown";
  outputLimitControl?: "provider-managed";
}

export function listProviders({ includeLocalCli = true }: { includeLocalCli?: boolean } = {}): ProviderInfo[] {
  const list: ProviderInfo[] = [
    {
      id: "claude",
      label: "Anthropic Claude",
      enabled: !!process.env.ANTHROPIC_API_KEY,
      models: ["claude-opus-4-8", "claude-sonnet-4-6", "claude-haiku-4-5"],
      supportsVision: true,
    },
    {
      id: "openai",
      label: "OpenAI GPT",
      enabled: !!process.env.OPENAI_API_KEY,
      models: ["gpt-4.1-mini", "gpt-4.1", "gpt-4o", "gpt-4o-mini"],
    },
    {
      id: "gemini",
      label: "Google Gemini",
      enabled: !!process.env.GEMINI_API_KEY,
      models: [
        "gemini-3.8-flash",
        "gemini-3.5-flash",
        "gemini-3.1-pro-preview",
        "gemini-3.1-flash-lite",
        "gemini-3-flash-preview",
        "gemini-2.5-pro",
        "gemini-2.5-flash",
        "gemini-2.5-flash-lite",
      ],
    },
    {
      id: "deepseek",
      label: "DeepSeek",
      enabled: !!process.env.DEEPSEEK_API_KEY,
      // deepseek-reasoner does not support forced function calling → chat only.
      models: ["deepseek-chat", "deepseek-reasoner"],
      chatOnlyModels: ["deepseek-reasoner"],
    },
    {
      id: "ollama",
      label: "Ollama (local)",
      enabled: !!OLLAMA_BASE,
      models: (process.env.OLLAMA_MODELS || "llama3.1,qwen2.5,mistral")
        .split(",")
        .map((m) => m.trim())
        .filter(Boolean),
    },
    ...customProviderInfos(),
  ];
  if (includeLocalCli) list.push(...cliProviders());
  // Deterministic offline model for automated tests and demos without keys.
  if (MOCK_LLM) list.push({ id: "mock", label: "Mock (offline)", enabled: true, models: ["mock-1"] });
  return list;
}

export function getProvider(id: string): ProviderInfo {
  const info = listProviders().find((p) => p.id === id);
  if (!info) throw new HttpError(400, `Unknown provider: ${id}`);
  return info;
}

/**
 * Resolve provider + model from client input. The model must be one the server
 * advertises, so a client can never splice an arbitrary string into a provider
 * URL or bill an unexpected model.
 */
export function resolveModel(
  providerId: string | undefined,
  model: string | undefined,
  opts: { structured?: boolean } = {},
): { provider: ProviderId; model: string; info: ProviderInfo } {
  const info = getProvider(providerId ?? "claude");
  if (!info.enabled) throw new HttpError(400, info.disabledReason ?? `${info.label} is not configured on the server.`);
  const chosen = model?.trim() || info.models[0];
  if (!info.models.includes(chosen)) {
    throw new HttpError(400, `Unknown model "${chosen}" for ${info.label}. Available: ${info.models.join(", ")}`);
  }
  if (opts.structured && info.chatOnlyModels?.includes(chosen)) {
    throw new HttpError(
      400,
      `${chosen} cannot be used for extraction (it does not support forced tool calls). Try ${info.models.find((m) => !info.chatOnlyModels?.includes(m))}.`,
    );
  }
  return { provider: info.id, model: chosen, info };
}
