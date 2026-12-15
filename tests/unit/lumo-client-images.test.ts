/**
 * Image handling in the Lumo client layer: turn limiting, U2L encryption of
 * image bytes, and the request body sent through the transport. Marker
 * injection lives in the API converter layer (src/api/message-converter.ts);
 * pure image-encryption unit tests live in tests/unit/images.test.ts.
 */

import { describe, it, expect, vi } from 'vitest';
import { LumoClient } from '../../src/lumo-client/client.js';
import { Role, type ImageInput, type ProtonApiOptions, type Turn } from '../../src/lumo-client/types.js';
import { countImages, limitImages } from '../../src/proton/image-encryption.js';
import type { ChatCompletionsBody, ChatCompletionsContentPart, ChatCompletionsImagePart, ChatCompletionsTextPart } from '../../src/proton/chat-completions-body.js';
import { JPEG_BYTES, PNG_BYTES } from '../helpers/images.js';

function img(id: string, data: Buffer, name?: string): ImageInput {
  return { encrypted: false, image_id: id, data: data.toString('base64'), name };
}

const PNG = img('11111111-1111-4111-8111-111111111111', PNG_BYTES, 'image-1.png');
const JPEG = img('22222222-2222-4222-8222-222222222222', JPEG_BYTES, 'image-1.jpg');

/** Build a fake SSE ReadableStream from CompletionChunk objects, ending with [DONE]. */
function sseStream(chunks: object[]): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  const lines = [...chunks.map((c) => `data:${JSON.stringify(c)}\n`), 'data:[DONE]\n'];
  return new ReadableStream({
    start(controller) {
      for (const l of lines) controller.enqueue(enc.encode(l));
      controller.close();
    },
  });
}

const cc = (delta: object) => ({ object: 'CompletionChunk', model: 'lumo', choices: [{ index: 0, delta }] });

function makeClient(handler: (opts: ProtonApiOptions) => object[], enableEncryption = false) {
  const api = vi.fn(async (opts: ProtonApiOptions) => sseStream(handler(opts)));
  const client = new LumoClient(api as never, { enableEncryption });
  return { client, api, bodies: () => api.mock.calls.map((c) => c[0].data as ChatCompletionsBody) };
}

describe('limitImages', () => {
  it('returns equivalent turns when no turn has images', () => {
    const turns: Turn[] = [{ role: Role.User, content: 'hi' }];
    expect(limitImages(turns, 10)).toEqual(turns);
  });

  it('keeps only the most recent images across the conversation', () => {
    const turns: Turn[] = [
      { role: Role.User, content: 'first', images: [PNG, JPEG] },
      { role: Role.Assistant, content: 'ok' },
      { role: Role.User, content: 'second', images: [PNG] },
    ];
    const limited = limitImages(turns, 2);
    expect(limited[0].images).toEqual([JPEG]);
    expect(limited[1]).toBe(turns[1]);
    expect(limited[2].images).toEqual([PNG]);
    // Input untouched (bounce re-limits the original turns)
    expect(turns[0].images).toEqual([PNG, JPEG]);
  });

  it('limit 0 drops every image and leaves no images key', () => {
    const turns: Turn[] = [{ role: Role.User, content: 'look', images: [PNG] }];
    const [turn] = limitImages(turns, 0);
    expect(turn.images).toBeUndefined();
    expect(countImages([turn])).toBe(0);
  });

  it('undefined limit keeps all images', () => {
    const turns: Turn[] = [{ role: Role.User, content: 'look', images: [PNG, JPEG] }];
    expect(limitImages(turns)[0].images).toHaveLength(2);
  });
});

describe('LumoClient with images', () => {
  const userTurn = (): Turn => ({ role: Role.User, content: 'What is in this picture?', images: [PNG] });

  it('sends plaintext images as content parts', async () => {
    const { client, bodies } = makeClient(() => [cc({ content: 'A dot.' })]);
    const res = await client.chatWithHistory([userTurn()], undefined, { maxImagesPerRequest: 10 });
    expect(res.message.content).toBe('A dot.');

    const [body] = bodies();
    const message = body.messages[0];
    expect(message.role).toBe('user');
    expect(message.encrypted).toBeUndefined();
    const parts = message.content as ChatCompletionsContentPart[];
    expect(parts).toHaveLength(2);
    expect(parts[0]).toEqual({ type: 'text', text: 'What is in this picture?' });
    expect(parts[1]).toEqual({ type: 'image_url', image_url: { url: `data:image/png;base64,${PNG.data}` } });
  });

  it('encrypts image bytes and flags every part when U2L encryption is on', async () => {
    const { client, bodies } = makeClient(() => [cc({ content: 'x' })], true);
    await client.chatWithHistory([userTurn()]);

    const [body] = bodies();
    expect(body.lumo.request_key).toBeDefined();
    expect(body.lumo.request_id).toBeDefined();
    const message = body.messages[0];
    expect(message.encrypted).toBe(true);
    const parts = message.content as ChatCompletionsContentPart[];
    expect(parts[0].type).toBe('text');
    expect((parts[0] as ChatCompletionsTextPart).encrypted).toBe(true);
    const imagePart = parts[1] as ChatCompletionsImagePart;
    expect(imagePart.image_url.encrypted).toBe(true);
    expect(imagePart.image_url.url.startsWith('data:application/octet-stream;base64,')).toBe(true);
    expect(imagePart.image_url.url).not.toContain(PNG.data);
  }, 30_000);

  it('keeps text-only turns as plain string content alongside image turns', async () => {
    const { client, bodies } = makeClient(() => [cc({ content: 'x' })]);
    await client.chatWithHistory([
      { role: Role.User, content: 'hello' },
      { role: Role.Assistant, content: 'hi' },
      userTurn(),
    ]);
    const [body] = bodies();
    expect(body.messages[0]).toEqual({ role: 'user', content: 'hello' });
    expect(body.messages[1]).toEqual({ role: 'assistant', content: 'hi' });
    expect(Array.isArray(body.messages[2].content)).toBe(true);
  });

  it('advertises describe_image only when enabled and images are present', async () => {
    const { client, bodies } = makeClient(() => [cc({ content: 'x' })]);
    // imageToolsOverride: [] isolates the per-request opt-in from the native
    // image tools (server.enableImageTools, which ride every request).
    const opts = { enableDescribeImageTool: true, imageToolsOverride: [] as string[] };
    await client.chatWithHistory([userTurn()], undefined, opts);
    await client.chatWithHistory([{ role: Role.User, content: 'text only' }], undefined, opts);
    const [withImages, textOnly] = bodies();
    expect(withImages.tools).toContainEqual({ name: 'describe_image' });
    // Without images in the request, the opt-in does not fire
    expect((textOnly.tools ?? []).some((t) => (t as { name?: string }).name === 'describe_image')).toBe(false);
  });

  it('applies the most-recent-images limit over the whole history', async () => {
    const { client, bodies } = makeClient(() => [cc({ content: 'x' })]);
    await client.chatWithHistory(
      [
        { role: Role.User, content: 'first', images: [PNG] },
        { role: Role.Assistant, content: 'ok' },
        { role: Role.User, content: 'second', images: [JPEG] },
      ],
      undefined,
      { maxImagesPerRequest: 1 },
    );
    const [body] = bodies();
    // The dropped image leaves its turn text-only (no content parts)
    expect(body.messages[0]).toEqual({ role: 'user', content: 'first' });
    const parts = body.messages[2].content as ChatCompletionsContentPart[];
    expect(parts.filter((p) => p.type === 'image_url')).toHaveLength(1);
  });

  it('never sends images with the title request', async () => {
    const { client, bodies } = makeClient((opts) => {
      const target = (opts.data as ChatCompletionsBody).lumo.target;
      return [cc({ content: target === 'title' ? 'Dot Picture' : 'A dot.' })];
    });
    const res = await client.chatWithHistory([userTurn()], undefined, { requestTitle: true });
    expect(res.title).toBe('Dot Picture');
    const titleBody = bodies().find((b) => b.lumo.target === 'title')!;
    expect(titleBody.messages).toEqual([{ role: 'user', content: 'What is in this picture?' }]);
  });

  it('skips the title request while the conversation has no text', async () => {
    const { client, api } = makeClient(() => [cc({ content: 'A dot.' })]);
    const res = await client.chatWithHistory([{ role: Role.User, content: '', images: [PNG] }], undefined, {
      requestTitle: true,
    });
    expect(api).toHaveBeenCalledTimes(1);
    expect(res.title).toBeUndefined();
    expect(res.message.content).toBe('A dot.');
  });
});
