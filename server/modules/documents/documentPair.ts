import { locateQuoteDetailed } from "../../../shared/domain/sourceQuote.ts";
import { HttpError } from "../../http.ts";
import { TruncatedOutputError } from "../../integrations/llm/errors.ts";
import { callStructured, type StructuredCall, type Parsed, type Usage } from "../../integrations/llm/structured.ts";

export const MAX_PAIR_CHARS = 800;
type Send = typeof callStructured;
type Slot = { call: StructuredCall; resolve: (p: Parsed) => void; reject: (e: unknown) => void };

// Only the wire representation is shared. Each result must be independently
// attributable to its own passage before it enters the normal graph pipeline.
function supported(data: Parsed["data"], call: StructuredCall) {
  const text = call.docs![0].text;
  let count = 0;
  for (const field of ["relations", "individuals", "proposedTerms"]) {
    const rows = data[field];
    if (!Array.isArray(rows)) continue;
    for (const row of rows) {
      const quote = field === "individuals" ? row.sourceEvidence : row.quote;
      const hit = typeof quote === "string" && locateQuoteDetailed(quote, text);
      if (!hit || hit.kind === "partial") return false;
      count++;
    }
  }
  return count > 0 || call.toolName === "review_source_relations";
}

function portion(usage: Usage, i: number): Usage {
  const split = (n: number) => (i === 0 ? Math.ceil(n / 2) : Math.floor(n / 2));
  return {
    input_tokens: split(usage.input_tokens),
    output_tokens: split(usage.output_tokens),
    cache_read_input_tokens: split(usage.cache_read_input_tokens ?? 0),
  };
}

// A request-scoped barrier. A cache hit, skipped chunk or failed sibling
// releases its peer in finally. There is no shared queue across runs.
export function documentPair(send: Send = callStructured) {
  const slots = new Map<number, Slot>();
  let closed = false;
  const sharedStages: string[] = [];
  function single(slot: Slot, prior?: Usage) {
    void send(slot.call).then((result) => {
      if (!prior) return slot.resolve(result);
      slot.resolve({
        ...result,
        usage: {
          input_tokens: prior.input_tokens + result.usage.input_tokens,
          output_tokens: prior.output_tokens + result.usage.output_tokens,
          cache_read_input_tokens: (prior.cache_read_input_tokens ?? 0) + (result.usage.cache_read_input_tokens ?? 0),
        },
      });
    }, slot.reject);
  }
  async function combine(pair: Slot[]) {
    const [a, b] = pair.map((s) => s.call);
    if (
      a.provider !== b.provider ||
      a.model !== b.model ||
      a.reasoningEffort !== b.reasoningEffort ||
      a.toolName !== b.toolName ||
      a.system !== b.system ||
      JSON.stringify(a.schema) !== JSON.stringify(b.schema) ||
      pair.some(
        ({ call: c }) =>
          c.docs?.length !== 1 || c.docs[0].asVision || !c.docs[0].text || c.docs[0].text.length > MAX_PAIR_CHARS || c.signal,
      ) ||
      a.docs![0].text === b.docs![0].text
    ) {
      pair.forEach((slot) => single(slot));
      return;
    }
    const keys = ["doc1", "doc2"];
    const inputs = pair.map(({ call: c }, i) => ({ key: keys[i], task: c.lead, context: c.extra, source: c.docs![0] }));
    const ref = { $ref: "#/$defs/document" };
    let result: Parsed;
    try {
      result = await send({
        ...a,
        docs: undefined,
        extra: undefined,
        system:
          a.system +
          "\nProcess the two independent documents separately. Return one result under each matching key. Only its source text is evidence. Never transfer facts, quotes or draft links between documents. Use distinct subject-specific IDs for separate instances, even when their labels match. Check each list completely.",
        lead: JSON.stringify(inputs),
        schema: {
          type: "object",
          properties: { doc1: ref, doc2: ref },
          required: keys,
          additionalProperties: false,
          $defs: { document: a.schema },
        },
      });
    } catch (error) {
      if ((error instanceof HttpError && error.status === 413) || error instanceof TruncatedOutputError) {
        const usage = error instanceof TruncatedOutputError ? error.usage : undefined;
        pair.forEach((slot, i) => single(slot, usage && portion(usage, i)));
        return;
      }
      throw error;
    }
    sharedStages.push(a.toolName);
    pair.forEach((slot, i) => {
      const data = result.data[keys[i]] as Parsed["data"];
      const usage = portion(result.usage, i);
      if (data && supported(data, slot.call)) {
        slot.resolve({ data, usage });
        return;
      }
      single(slot, usage);
    });
  }
  return {
    sharedStages,
    sender:
      (index: number): Send =>
      (call) => {
        if (closed) return send(call);
        return new Promise((resolve, reject) => {
          slots.set(index, { call, resolve, reject });
          if (slots.size !== 2) return;
          const pair = [slots.get(0)!, slots.get(1)!];
          slots.clear();
          void combine(pair).catch((error) => pair.forEach((slot) => slot.reject(error)));
        });
      },
    finish() {
      closed = true;
      slots.forEach((slot) => single(slot));
      slots.clear();
    },
  };
}
