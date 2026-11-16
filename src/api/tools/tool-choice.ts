import { interpolateTemplate } from '../../app/template.js';
import { getServerInstructionsConfig } from '../../app/config.js';
import type { OpenAITool } from '../types.js';

export type ResolvedToolChoice =
    | { mode: 'auto' }
    | { mode: 'none' }
    | { mode: 'required' }
    | { mode: 'named'; name: string };

export function parseToolChoice(value: unknown): ResolvedToolChoice {
    if (value === undefined || value === null || value === 'auto') {
        return { mode: 'auto' };
    }
    if (value === 'none') {
        return { mode: 'none' };
    }
    if (value === 'required') {
        return { mode: 'required' };
    }
    if (typeof value === "object" && value !== null) {
        const obj = value as { type?: unknown; function?: { name?: unknown }; name?: unknown };
        if (obj.type === 'function') {
            // Nested chat-completions shape and flat Responses-API shape.
            const name = typeof obj.function?.name === 'string' ? obj.function.name
                : typeof obj.name === 'string' ? obj.name : undefined;
            if (name) {
                return { mode: 'named', name };
            }
        }
    }
    throw new Error('Invalid tool_choice');
}

/** Tools to advertise to Lumo after honoring tool_choice. */
export function toolsForChoice(tools: OpenAITool[] | undefined, choice: ResolvedToolChoice): OpenAITool[] | undefined {
    if (!tools?.length || choice.mode === 'none') {
        return undefined;
    }
    if (choice.mode === 'named') {
        const match = tools.filter((t) => t.function?.name === choice.name);
        // Unknown name (client filtered tools or case drift): advertise all
        // tools instead of none. Advertising zero tools while instructing
        // the model to call that tool made it write fake calls as prose.
        if (match.length === 0) {
            return tools;
        }
        return match;
    }
    return tools;
}

export function toolChoiceInstruction(choice: ResolvedToolChoice): string | undefined {
    const cfg = getServerInstructionsConfig();
    if (choice.mode === 'required') {
        return cfg.forToolRequired;
    }
    if (choice.mode === 'named') {
        return interpolateTemplate(cfg.forToolNamed, { name: choice.name });
    }
    return undefined;
}
