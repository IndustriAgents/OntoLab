export type DecisionTemplateKind = "type" | "attribute" | "relationship" | "coverage";

export interface DecisionTemplate {
  kind: DecisionTemplateKind;
  uri: string;
  question: string;
  criterion: string;
}

export interface DecisionBankRef {
  id: string;
  ontologyHash: string;
  provider: string;
  model: string;
}

export interface DecisionBank extends DecisionBankRef {
  templates: DecisionTemplate[];
  generationUsage?: {
    inputTokens: number;
    outputTokens: number;
    cachedInputTokens?: number;
  };
}

export interface DecisionConnection {
  available: boolean;
  model: string;
  apiKeyConfigured: boolean;
  message?: string;
}

export interface DecisionRunConfig {
  bank: DecisionBankRef;
  model: string;
  connectionId: string;
  policy: string;
  fallbackLimit: number;
}
