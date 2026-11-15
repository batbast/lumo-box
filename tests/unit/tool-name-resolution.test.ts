import { describe, it, expect } from "vitest";
import { StreamingToolDetector } from "../../src/api/tools/streaming-tool-detector.js";

function processAll(detector: StreamingToolDetector, chunks: string[]) {
  let allText = "";
  const allToolCalls: Array<{ name: string; arguments: Record<string, unknown> }> = [];
  for (const chunk of chunks) {
    const r = detector.processChunk(chunk);
    allText += r.textToEmit;
    allToolCalls.push(...r.completedToolCalls);
  }
  const f = detector.finalize();
  allText += f.textToEmit;
  allToolCalls.push(...f.completedToolCalls);
  return { allText, allToolCalls };
}

describe("declared tool name resolution", () => {
  it("resolves a separator/case variant to the declared name", () => {
    const { allToolCalls } = processAll(
      new StreamingToolDetector({ knownToolNames: ["get_weather"] }),
      ['```json\n{"name":"user:Get Weather","arguments":{}}\n```'],
    );
    expect(allToolCalls).toEqual([{ name: "get_weather", arguments: {} }]);
  });

  it("resolves a near-miss name (one typo) to the declared name", () => {
    const { allToolCalls } = processAll(
      new StreamingToolDetector({ knownToolNames: ["list_devices"] }),
      ['```json\n{"name":"user:list_devics","arguments":{}}\n```'],
    );
    expect(allToolCalls.map((c) => c.name)).toEqual(["list_devices"]);
  });

  it("still rejects an unrelated name and leaves it as text", () => {
    const detector = new StreamingToolDetector({ knownToolNames: ["get_weather"] });
    const json = '{"name":"user:send_email","arguments":{}}';
    const { allText, allToolCalls } = processAll(detector, [`Do it. ${json}`]);
    expect(allToolCalls).toHaveLength(0);
    expect(detector.getRejectedToolNames()).toEqual([{ name: "send_email", count: 1 }]);
    expect(allText).toContain(json);
  });

  it("does not fuzzy-match short names", () => {
    const { allToolCalls } = processAll(
      new StreamingToolDetector({ knownToolNames: ["read"] }),
      ['```json\n{"name":"user:red","arguments":{}}\n```'],
    );
    expect(allToolCalls).toHaveLength(0);
  });
});
