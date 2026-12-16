/** Client-safe provider failures shared by HTTP and local CLI transports. */
type ReportedUsage = { input_tokens: number; output_tokens: number; cache_read_input_tokens?: number };

export class ProviderError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly retryable: boolean,
    readonly usage?: ReportedUsage,
  ) {
    super(message);
    this.name = "ProviderError";
  }
}

export class TruncatedOutputError extends Error {
  constructor(
    label: string,
    readonly usage?: ReportedUsage,
    readonly outputLimit?: number,
  ) {
    super(
      `${label} hit its output limit before finishing, so the result would be incomplete. ` +
        "Increase the reserved output-token budget or reduce the requested response size. Retrying unchanged may fail again.",
    );
    this.name = "TruncatedOutputError";
  }
}
