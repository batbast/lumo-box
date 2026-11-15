import { interpolateTemplate } from '../app/template.js';
import { getServerInstructionsConfig } from '../app/config.js';

export type JsonResponseFormat =
    | { kind: 'json_object' }
    | { kind: 'json_schema'; schema: unknown; name?: string };

export function parseResponseFormat(value: unknown): JsonResponseFormat | undefined {
    if (value === undefined || value === null) {
        return undefined;
    }
    if (typeof value !== 'object') {
        throw new Error('response_format must be an object');
    }
    const obj = value as { type?: unknown; json_schema?: unknown; schema?: unknown };
    if (obj.type === 'text' || obj.type === undefined) {
        return undefined;
    }
    if (obj.type === 'json_object') {
        return { kind: 'json_object' };
    }
    if (obj.type === 'json_schema') {
        const spec = (obj.json_schema && typeof obj.json_schema === 'object')
            ? obj.json_schema as { schema?: unknown; name?: string }
            : undefined;
        const schema = spec?.schema ?? obj.schema;
        if (schema === undefined) {
            throw new Error('response_format.json_schema.schema is required');
        }
        return { kind: 'json_schema', schema, name: spec?.name };
    }
    throw new Error(`Unsupported response_format.type '${String(obj.type)}'`);
}

/**
 * Parse the Responses API `text` field (`text.format`). Same formats as
 * response_format, but the Responses API puts name/schema next to type
 * instead of nesting them under json_schema.
 */
export function parseTextFormat(value: unknown): JsonResponseFormat | undefined {
    if (value === undefined || value === null) {
        return undefined;
    }
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        throw new Error('text must be an object');
    }
    const format = (value as { format?: unknown }).format;
    if (format === undefined || format === null) {
        return undefined;
    }
    if (typeof format !== 'object' || Array.isArray(format)) {
        throw new Error('text.format must be an object');
    }
    const spec = format as { type?: unknown; name?: string; schema?: unknown };
    if (spec.type === undefined || spec.type === 'text') {
        return undefined;
    }
    if (spec.type === 'json_object') {
        return { kind: 'json_object' };
    }
    if (spec.type === 'json_schema') {
        if (spec.schema === undefined) {
            throw new Error('text.format.schema is required');
        }
        return { kind: 'json_schema', schema: spec.schema, name: spec.name };
    }
    throw new Error(`Unsupported text.format.type '${String(spec.type)}'`);
}

/** Echo a request's text.format in the response body (default: text). */
export function echoTextFormat(
    text: unknown,
): { type: string; [key: string]: unknown } {
    const format = (text as { format?: unknown } | null | undefined)?.format;
    if (
        typeof format === 'object' &&
        format !== null &&
        typeof (format as { type?: unknown }).type === 'string'
    ) {
        return format as { type: string; [key: string]: unknown };
    }
    return { type: 'text' };
}

export function buildJsonFormatInstruction(format: JsonResponseFormat): string {
    const template = getServerInstructionsConfig().forJsonFormat;
    const schema = format.kind === 'json_schema'
        ? JSON.stringify(format.schema, null, 2)
        : 'a JSON object';
    return interpolateTemplate(template, {
        schema,
        name: format.kind === 'json_schema' ? (format.name ?? '') : '',
    });
}

/** Strip markdown fences and leading chatter so clients get parseable JSON. */
export function stripJsonFences(text: string): string {
    const trimmed = text.trim();
    const fenced = trimmed.match(/^```(?:json|JSON)?\s*\n?([\s\S]*?)\n?```$/);
    if (fenced) {
        return fenced[1].trim();
    }
    const firstBrace = trimmed.indexOf('{');
    const firstBracket = trimmed.indexOf('[');
    const startCandidates = [firstBrace, firstBracket].filter((i) => i >= 0);
    if (startCandidates.length === 0) {
        return trimmed;
    }
    const start = Math.min(...startCandidates);
    const endBrace = trimmed.lastIndexOf('}');
    const endBracket = trimmed.lastIndexOf(']');
    const end = Math.max(endBrace, endBracket);
    if (end > start) {
        return trimmed.slice(start, end + 1);
    }
    return trimmed;
}
