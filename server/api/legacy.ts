import { extractRHF } from "../modules/extraction/rhf.ts";
import { extractAutoRE, extractionEngine, rejectArchivedExtraction } from "../modules/extraction/autore.ts";
import mammoth from "mammoth";
import { resolveModel, callProvider, type ChatMessage } from "../integrations/llm/index.ts";
import {
  extractABox,
  refineABox,
  editABox,
  generateTBox,
  suggestTBox,
  competencyQuestion,
  type CallContext,
} from "../modules/extraction/extract.ts";
import { HttpError } from "../http.ts";
import {
  requireTBox,
  requireDocs,
  requireAbox,
  requireString,
  optionalString,
  optionalStringArray,
} from "../modules/extraction/validation.ts";
import { MAX_FILE_BASE64 } from "../config.ts";
import { toTurtle } from "../modules/ontology/rdfConvert.ts";

type LegacyHandler = (body: Record<string, unknown>, ctx: { signal: AbortSignal }) => Promise<unknown>;

function callContext(body: Record<string, unknown>, signal: AbortSignal, structured = true): CallContext {
  const { provider, model } = resolveModel(body.provider as string | undefined, body.model as string | undefined, { structured });
  return { provider, model, signal };
}

export const legacyRoutes: Record<string, { handler: LegacyHandler; llm?: boolean }> = {
  "/api/extract": {
    llm: true,
    handler: async (body, { signal }) => {
      const tbox = requireTBox(body.tbox),
        documents = requireDocs(body.documents);
      rejectArchivedExtraction(body);
      const engine = extractionEngine(body.engine);
      if (engine === "rhf") return extractRHF({ tbox, documents }, callContext(body, signal));
      return engine === "autore" ? extractAutoRE(tbox, documents, signal) : extractABox({ tbox, documents }, callContext(body, signal));
    },
  },
  "/api/refine": {
    llm: true,
    handler: async (body, { signal }) => {
      const clarifications = Array.isArray(body.clarifications)
        ? (body.clarifications as { question?: unknown; answer?: unknown }[])
            .filter((c) => typeof c?.question === "string" && typeof c?.answer === "string")
            .map((c) => ({ question: c.question as string, answer: c.answer as string }))
        : [];
      const previousAbox = body.previousAbox ? requireAbox(body.previousAbox, "previousAbox") : undefined;
      return refineABox(
        { tbox: requireTBox(body.tbox), documents: requireDocs(body.documents), clarifications, previousAbox },
        callContext(body, signal),
      );
    },
  },
  "/api/edit": {
    llm: true,
    handler: async (body, { signal }) => {
      const history = Array.isArray(body.history)
        ? (body.history as { role?: unknown; content?: unknown }[])
            .filter((m) => (m?.role === "user" || m?.role === "assistant") && typeof m.content === "string")
            .map((m) => ({ role: m.role as "user" | "assistant", content: m.content as string }))
        : [];
      return editABox(
        {
          tbox: requireTBox(body.tbox),
          currentAbox: requireAbox(body.currentAbox, "currentAbox"),
          instruction: requireString(body.instruction, "instruction", { max: 10_000 }),
          history,
        },
        callContext(body, signal),
      );
    },
  },
  "/api/generate-tbox": {
    llm: true,
    handler: async (body, { signal }) => {
      const standardsOntologies = Array.isArray(body.standardsOntologies)
        ? (body.standardsOntologies as { name?: unknown; turtle?: unknown }[])
            .filter((o) => typeof o?.turtle === "string")
            .map((o) => ({ name: typeof o.name === "string" ? o.name : "ontology", turtle: o.turtle as string }))
        : [];
      return generateTBox(
        {
          documents: requireDocs(body.documents, "documents", { allowEmpty: true }),
          standardsDocuments: requireDocs(body.standardsDocuments, "standardsDocuments", { allowEmpty: true }),
          standardsOntologies,
          baseIri: optionalString(body.baseIri, "baseIri", { max: 500 }),
          guidance: optionalString(body.guidance, "guidance"),
          currentTurtle: optionalString(body.currentTurtle, "currentTurtle", { max: 2_000_000 }),
          instruction: optionalString(body.instruction, "instruction"),
          baseTurtle: optionalString(body.baseTurtle, "baseTurtle", { max: 2_000_000 }),
          purpose: optionalString(body.purpose, "purpose"),
          scope: optionalString(body.scope, "scope"),
          competencyQuestions: optionalStringArray(body.competencyQuestions, "competencyQuestions"),
        },
        callContext(body, signal),
      );
    },
  },
  "/api/suggest-tbox": {
    llm: true,
    handler: async (body, { signal }) => {
      const modules = Array.isArray(body.modules)
        ? (body.modules as { name?: unknown; turtle?: unknown }[])
            .filter((m) => typeof m?.turtle === "string")
            .map((m) => ({ name: typeof m.name === "string" ? m.name : "module.ttl", turtle: m.turtle as string }))
        : [];
      return suggestTBox({ tbox: requireTBox(body.tbox), documents: requireDocs(body.documents), modules }, callContext(body, signal));
    },
  },
  "/api/cq": {
    llm: true,
    handler: async (body, { signal }) =>
      competencyQuestion(
        {
          tbox: requireTBox(body.tbox),
          abox: requireAbox(body.abox),
          question: requireString(body.question, "question", { max: 2000 }),
          baseIri: optionalString(body.baseIri, "baseIri", { max: 500 }),
        },
        callContext(body, signal),
      ),
  },
  "/api/chat": {
    llm: true,
    handler: async (body, { signal }) => {
      const messages = Array.isArray(body.messages)
        ? (body.messages as { role?: unknown; content?: unknown }[])
            .filter((m) => (m?.role === "user" || m?.role === "assistant") && typeof m.content === "string")
            .map((m) => ({ role: m.role as "user" | "assistant", content: m.content as string }))
        : [];
      if (!messages.length) throw new HttpError(400, "messages is required");
      if (messages[0].role !== "user") throw new HttpError(400, "The conversation must start with a user message.");
      const { provider, model } = resolveModel(body.provider as string | undefined, body.model as string | undefined, {
        structured: false,
      });
      const content = await callProvider(provider, {
        model,
        messages: messages as ChatMessage[],
        graphContext: optionalString(body.graphContext, "graphContext", { max: 2_000_000 }) ?? "",
        signal,
      });
      return { content };
    },
  },
  "/api/convert-rdf": {
    handler: async (body) => {
      const name = optionalString(body.name, "name", { max: 300 }) ?? "ontology";
      const text = requireString(body.text, "text", { max: MAX_FILE_BASE64 });
      return toTurtle(name, text);
    },
  },
  "/api/parse-doc": {
    handler: async (body) => {
      const base64 = requireString(body.base64, "base64", { max: MAX_FILE_BASE64 });
      const name = optionalString(body.name, "name", { max: 300 }) ?? "document";
      try {
        const result = await mammoth.extractRawText({ buffer: Buffer.from(base64, "base64") });
        return { text: result.value };
      } catch {
        throw new HttpError(422, `Could not read ${name}. Is it a valid .docx file?`);
      }
    },
  },
};
