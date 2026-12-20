import { randomUUID } from "crypto";
import type { Response } from "express";
import { getCustomToolsConfig } from "../../app/config.js";
import type { FunctionTool } from "../../proton/chat-completions-body.js";
import { generateCallId } from "../tools/call-id.js";
import { shouldRequestTitle, storeForRequest } from "../request-prep.js";
import { getMetrics } from "../../app/metrics";
import { logger } from "../../app/logger.js";
import type { CommandContext } from "../../app/commands.js";
import type {
  EndpointDependencies,
  OpenAITool,
  OpenAIToolCall,
} from "../types.js";
import type { ConversationId } from "../../conversations/types.js";
import type {
  ConversationStore,
  FallbackStore,
} from "../../conversations/index.js";
import type {
  ChatResult,
  AssistantMessageData,
  LumoUsage,
  Turn,
} from "../../lumo-client/index.js";
import type { LumoModelTier } from "../../lumo-client/types.js";
import type { OpenAIChatResponse } from "../types.js";
import { findReservedToolNameCollision } from "../tools/reserved-names.js";

// Re-export for convenience
export { tryExecuteCommand, type CommandResult } from "../../app/commands.js";

// ── Request validation ────────────────────────────────────────────

/**
 * Check whether `tools` contains a name that collides, on the wire (i.e. after
 * `customTools.prefix` is applied), with a reserved native Lumo tool name.
 * Returns an error message to send via `sendInvalidRequest`, or undefined if
 * there's no collision. No-op when custom tools are disabled, since
 * `buildInstructions` ignores `tools` entirely in that case.
 *
 * Shared by both /v1/chat/completions and /v1/responses; call this before any
 * side effects (image downloads, persistence).
 */
export function validateReservedToolNames(
  tools: unknown[] | undefined,
): string | undefined {
  const { enabled, prefix } = getCustomToolsConfig();
  if (!enabled) return undefined;

  const collision = findReservedToolNameCollision(tools, prefix);
  if (!collision) return undefined;

  const suggestion = prefix
    ? ""
    : " Set a non-empty customTools.prefix to avoid this.";
  return `Tool name '${collision}' is reserved for a native Lumo tool and cannot be used for a custom tool.${suggestion}`;
}

// ── Tool call type for persistence ─────────────────────────────────

/** Tool call with call_id for persistence and response building. */
export interface ToolCallForPersistence {
  name: string;
  arguments: string;
  call_id: string;
}

/**
 * Map emitted tool calls to format needed for persistence.
 * Returns undefined if no tool calls were emitted.
 */
export function mapToolCallsForPersistence(
  toolCallsEmitted: OpenAIToolCall[],
): ToolCallForPersistence[] | undefined {
  if (toolCallsEmitted.length === 0) return undefined;
  return toolCallsEmitted.map((tc) => ({
    name: tc.function.name,
    arguments: tc.function.arguments,
    call_id: tc.id,
  }));
}

/** Native-path client tool calls from the LumoClient result as OpenAI
 * tool calls; the routes map legacy processor emissions elsewhere. */
export function mapClientToolCalls(
  calls: Array<{ name: string; arguments: unknown }> | undefined,
): OpenAIToolCall[] | undefined {
  if (!calls?.length) return undefined;
  return calls.map((tc) => ({
    id: generateCallId(tc.name),
    type: "function" as const,
    function: {
      name: tc.name,
      arguments: JSON.stringify(tc.arguments),
    },
  }));
}

// ── Request context ────────────────────────────────────────────────

export interface RequestContext {
  hasCustomTools: boolean;
  commandContext: CommandContext;
  requestTitle: boolean;
}
/** OpenAI-style usage passthrough; prompt_tokens is the estimate fallback
 * when Proton's usage chunk carried none. */
export function toOpenAIChatUsage(
  usage?: LumoUsage,
): OpenAIChatResponse["usage"] | undefined {
  if (usage?.completion_tokens == null) return undefined;

  const promptTokens = usage.prompt_tokens ?? 0;
  // Prefer Proton's own total when present: with a real prompt_tokens it is
  // authoritative; the sum is only a fallback for estimated values.
  return {
    prompt_tokens: promptTokens,
    completion_tokens: usage.completion_tokens,
    total_tokens:
      typeof usage.total_tokens === "number" && promptTokens > 0
        ? usage.total_tokens
        : promptTokens + usage.completion_tokens,
  };
}

export { resolveInjectInto } from "../request-prep.js";

export function buildRequestContext(
  deps: EndpointDependencies,
  conversationId: ConversationId | undefined,
  tools?: OpenAITool[],
): RequestContext {
  const serverToolsConfig = getCustomToolsConfig();
  return {
    hasCustomTools: serverToolsConfig.enabled && !!tools && tools.length > 0,
    commandContext: {
      syncInitialized: deps.syncInitialized ?? false,
      conversationId,
      authManager: deps.authManager,
    },
    requestTitle: shouldRequestTitle(deps, conversationId),
  };
}

// ── Persistence helpers ────────────────────────────────────────────

/** Run the queued completion and persist title + assistant turn.
 * Shared by both OpenAI routes; emit/error shaping stays with the callers. */
export async function runCompletionAndPersist(
  deps: EndpointDependencies,
  ctx: RequestContext,
  conversationId: ConversationId | undefined,
  turns: Turn[],
  processor: {
    onChunk: (c: string) => void;
    finalize(): void;
    toolCallsEmitted: OpenAIToolCall[];
  },
  options: {
    instructions?: string;
    injectInstructionsInto?: "first" | "last" | "system";
    modelTier: LumoModelTier;
    enableReasoning: boolean;
    onReasoning?: (content: string) => void;
    maxImagesPerRequest?: number;
    enableDescribeImageTool?: boolean;
    clientTools?: FunctionTool[];
    /** Threads through for per-conversation budget calibration. Null and
     * undefined both mean stateless (mapping keeps shared.ts strict). */
    conversationId?: string | null;
    /** Per-request project (x-lumo-project): new conversations land in the
     * project's space instead of the default one. */
    projectName?: string;
    /**
     * Persist this text instead of Lumo's raw reply (structured output: the
     * client receives the cleaned JSON, so the history it sends back matches).
     */
    persistContent?: () => string;
  },
): Promise<ChatResult> {
  const result = await deps.queue.add(
    async () =>
      deps.lumoClient!.chatWithHistory(turns, processor.onChunk, {
        requestTitle: ctx.requestTitle,
        instructions: options.instructions,
        injectInstructionsInto: options.injectInstructionsInto,
        modelTier: options.modelTier,
        enableReasoning: options.enableReasoning,
        onReasoning: options.onReasoning,
        coachAnnounceWithoutTool: ctx.hasCustomTools,
        useNativeTools: !ctx.hasCustomTools,
        maxImagesPerRequest: options.maxImagesPerRequest,
        enableDescribeImageTool: options.enableDescribeImageTool,
        clientTools: options.clientTools,
        conversationId: options.conversationId ?? conversationId ?? undefined,
      }),
    // Serialize per conversation; stateless requests (undefined) only
    // contend for the global concurrency budget.
    conversationId,
  );

  logger.debug("[Server] Stream completed");
  processor.finalize();
  const store = storeForRequest(deps, options.projectName);
  persistTitle(result, store, conversationId);
  persistAssistantTurn(
    store,
    conversationId,
    options.persistContent
      ? { ...result.message, content: options.persistContent() }
      : result.message,
    mapToolCallsForPersistence(processor.toolCallsEmitted),
  );
  getMetrics()?.lumoCompletionsTotal.inc({
    tier: options.modelTier,
    reasoning: options.enableReasoning ? "true" : "false",
  });
  return result;
}

/** Persist title if Lumo generated one. No-op for stateless requests. */
export function persistTitle(
  result: ChatResult,
  store: ConversationStore | FallbackStore | undefined,
  conversationId: ConversationId | undefined,
): void {
  if (!conversationId || !result.title || !store) return;
  store.setTitle(conversationId, result.title); // Already processed by LumoClient
}

/**
 * Persist an assistant turn.
 *
 * When custom tool calls are present, we skip persistence entirely. The client (e.g. Home Assistant)
 * will send the assistant message back with the tool output in the next request, and
 * appendMessages() will handle it via ID-based deduplication. This avoids order mismatches
 * between what we persist and what the client sends back.
 *
 * Native tool calls (web_search, weather, etc.) are handled differently - they are executed
 * server-side by Lumo, so we persist them immediately with the tool call/result data.
 * The message data (including JSON-serialized tool call) comes from ChatResult.message.
 */
export function persistAssistantTurn(
  storeOrDeps:
    ConversationStore | FallbackStore | EndpointDependencies | undefined,
  conversationId: ConversationId | undefined,
  message: AssistantMessageData,
  customToolCalls?: Array<{ name: string; arguments: string; call_id: string }>,
): void {
  // Legacy callers passed the EndpointDependencies bundle; unwrap.
  const store =
    storeOrDeps && "conversationStore" in storeOrDeps
      ? storeOrDeps.conversationStore
      : (storeOrDeps as ConversationStore | FallbackStore | undefined);
  if (conversationId && store) {
    // Custom tool calls: skip persistence (client will send back)
    if (customToolCalls && customToolCalls.length > 0) {
      return;
    }

    // Persist message (with or without native tool data)
    store.appendAssistantResponse(conversationId, message);
  } else {
    // Stateless: track metric only (no persistence)
    getMetrics()?.messagesTotal.inc({ role: "assistant" });
  }
}

// ── ID generation ─────────────────────────────────────────────────

/** Unix epoch seconds — the one clock source for API timestamps. */
export function nowEpoch(): number {
  return Math.floor(Date.now() / 1000);
}

/** Generate a response ID (`resp-xxx`). */
export function generateResponseId(): string {
  return `resp-${randomUUID()}`;
}

/** Generate an output item ID (`item-xxx`). */
export function generateItemId(): string {
  return `item-${randomUUID()}`;
}

/** Generate a function call item ID (`fc-xxx`). */
export function generateFunctionCallId(): string {
  return `fc-${randomUUID()}`;
}

/** Generate a chat completion ID (`chatcmpl-xxx`). */
export function generateChatCompletionId(): string {
  return `chatcmpl-${randomUUID()}`;
}

// ── SSE headers ───────────────────────────────────────────────────

/** Set standard SSE headers on the response. */
export function setSSEHeaders(res: Response): void {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
}
