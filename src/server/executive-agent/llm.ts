import "server-only";

import type { ExecutiveAgentConfig } from "@/modules/executive-agent/config";
import { geminiTools } from "@/modules/executive-agent/tool-defs";
import { GeminiError, geminiGenerate, type GeminiContent } from "./gemini";
import { openaiGenerate } from "./openai";

/** Model errors of either provider (same codes). */
export { GeminiError as AgentModelError };

/** One model turn with the configured provider, in the provider-neutral conversation shape. */
export async function agentGenerate(
  config: ExecutiveAgentConfig,
  input: {
    systemInstruction: string;
    contents: GeminiContent[];
    withTools?: boolean;
    temperature?: number;
    maxOutputTokens?: number;
  },
): Promise<GeminiContent> {
  if (config.provider === "openai") {
    return openaiGenerate(config, {
      systemInstruction: input.systemInstruction,
      contents: input.contents,
      withTools: input.withTools,
      maxOutputTokens: input.maxOutputTokens,
    });
  }
  return geminiGenerate(config, {
    systemInstruction: input.systemInstruction,
    contents: input.contents,
    tools: input.withTools ? geminiTools() : undefined,
    temperature: input.temperature,
    maxOutputTokens: input.maxOutputTokens,
  });
}
