/**
 * Tool call types and validation.
 */

import type { ParsedToolCall } from "../../lumo-client/types.js";

// Re-export from lumo-client (canonical source)
export type { ParsedToolCall };

function asObject(value: unknown): Record<string, unknown> {
  if (typeof value === "object" && value !== null && !Array.isArray(value))
    return value as Record<string, unknown>;
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      if (
        typeof parsed === "object" &&
        parsed !== null &&
        !Array.isArray(parsed)
      )
        return parsed as Record<string, unknown>;
    } catch {
      // ignore
    }
  }
  return {};
}

/**
 * Some client tools take an array under their own argument key instead of an
 * `arguments` wrapper, and Lumo copies that shape straight out of the tool
 * list: `{"name":"batch","intent":"…","tool_calls":[…]}`. Without this there
 * is no `arguments` key, so the call is logged as "missing arguments" and
 * dropped; the client then re-sends the prompt and the turn stalls in a loop.
 */
const PASSTHROUGH_ARG_KEYS = ["tool_calls"];

function hasPassthroughArg(obj: Record<string, unknown>): boolean {
  return PASSTHROUGH_ARG_KEYS.some((key) => Array.isArray(obj[key]));
}

/** Keys outside the call envelope, for calls whose arguments are flattened. */
function restArgs(obj: Record<string, unknown>): Record<string, unknown> {
  const rest = { ...obj };
  delete rest.name;
  delete rest.type;
  return rest;
}

/**
 * Type guard to check if parsed JSON resembles a tool call.
 * Accepts both `arguments` and `parameters`, and nested OpenAI function shape.
 */
export function isToolCallJson(json: unknown): boolean {
  if (typeof json !== "object" || json === null) return false;
  const obj = json as Record<string, unknown>;

  if (
    "type" in obj &&
    obj.type !== "function_call" &&
    obj.type !== "function"
  ) {
    return false;
  }

  if (
    typeof obj.name === "string" &&
    ("arguments" in obj || "parameters" in obj)
  )
    return true;
  if (typeof obj.name === "string" && hasPassthroughArg(obj)) return true;
  // Flattened call: {"name":"user:bash","command":"ls"} — only if name looks prefixed.
  if (typeof obj.name === "string" && obj.name.includes(":")) {
    const extra = Object.keys(obj).filter(
      (key) => key !== "name" && key !== "type",
    );
    if (extra.length > 0) return true;
  }

  const fn = obj.function as Record<string, unknown> | undefined;
  if (
    fn &&
    typeof fn === "object" &&
    typeof fn.name === "string" &&
    ("arguments" in fn || "parameters" in fn)
  ) {
    return true;
  }

  return false;
}

/**
 * Normalize tool-call-like JSON into ParsedToolCall.
 * Supports flat shape and OpenAI nested function shape.
 */
export function parseToolCallJson(json: unknown): ParsedToolCall | null {
  if (typeof json !== "object" || json === null) return null;
  const obj = json as Record<string, unknown>;

  if (typeof obj.name === "string") {
    if ("arguments" in obj || "parameters" in obj) {
      return {
        name: obj.name,
        arguments: asObject(obj.arguments ?? obj.parameters),
      };
    }
    // Flattened arguments: a recognised array argument key, or a prefixed name.
    if (hasPassthroughArg(obj) || obj.name.includes(":")) {
      return { name: obj.name, arguments: restArgs(obj) };
    }
  }

  const fn = obj.function as Record<string, unknown> | undefined;
  if (fn && typeof fn === "object" && typeof fn.name === "string") {
    const rawArgs = fn.arguments ?? fn.parameters;
    return { name: fn.name, arguments: asObject(rawArgs) };
  }

  return null;
}
