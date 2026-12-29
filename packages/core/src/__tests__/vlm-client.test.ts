import { describe, expect, it, vi } from "vitest";
import { VlmClient, stripThinkAndExtractJson } from "../vlm/client.js";

const SAMPLE_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64"
);

describe("stripThinkAndExtractJson", () => {
  it("strips <think> blocks and markdown code fences", () => {
    const raw = `<think>
Let me inspect the accessibility tree.
Element 2 looks right.
</think>
\`\`\`json
{"strategy":"ax_index","ax_index":2,"norm_x":null,"norm_y":null,"reasoning":"Matched element 2."}
\`\`\``;
    const parsed = stripThinkAndExtractJson(raw) as Record<string, unknown>;
    expect(parsed["strategy"]).toBe("ax_index");
    expect(parsed["ax_index"]).toBe(2);
  });
});

describe("VlmClient", () => {
  it("sends Authorization header only when apiKey is non-empty and parses GroundingAction", async () => {
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const urlStr = String(url);
      if (urlStr.endsWith("/models")) {
        return new Response(
          JSON.stringify({ data: [{ id: "mlx-community/Qwen3.5-2B-4bit" }] }),
          { status: 200 }
        );
      }
      expect(urlStr).toBe("http://127.0.0.1:8088/v1/chat/completions");
      const headers = init?.headers as Record<string, string>;
      expect(headers["Authorization"]).toBeUndefined();
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content:
                  '<think>Thinking...</think>{"strategy":"ax_index","ax_index":1,"norm_x":null,"norm_y":null,"reasoning":"Matched index 1"}',
              },
            },
          ],
        }),
        { status: 200 }
      );
    }) as unknown as typeof fetch;

    const client = new VlmClient({
      baseUrl: "http://127.0.0.1:8088/v1",
      apiKey: "",
      fetchFn: fetchMock,
    });

    const action = await client.groundAction({
      screenshotBuffer: SAMPLE_PNG,
      instruction: "Click Submit",
      prunedAxTree: '[0] AXStaticText "Title"\n[1] AXButton "Submit"',
      validAxIndices: [0, 1],
    });
    expect(action).toEqual({
      strategy: "ax_index",
      ax_index: 1,
      norm_x: null,
      norm_y: null,
      reasoning: "Matched index 1",
    });

    const authedFetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const headers = init?.headers as Record<string, string>;
      expect(headers["Authorization"]).toBe("Bearer secret-token");
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content:
                  '{"has_bug":false,"bug_category":"none","severity":"none","evidence_box":null,"reasoning":"Clean UI."}',
              },
            },
          ],
        }),
        { status: 200 }
      );
    }) as unknown as typeof fetch;

    const authedClient = new VlmClient({
      baseUrl: "http://127.0.0.1:8088/v1",
      apiKey: "secret-token",
      model: "custom-model",
      fetchFn: authedFetch,
    });
    const triage = await authedClient.triageVisualBug({
      screenshotBuffer: SAMPLE_PNG,
    });
    expect(triage.has_bug).toBe(false);
  });

  it("prefers loaded:true model in /v1/models and falls back on HTTP 400 rejecting response_format", async () => {
    let chatCalls = 0;
    const fetchMock = vi.fn(
      async (url: string | URL | Request, init?: RequestInit) => {
        const urlStr = String(url);
        if (urlStr.endsWith("/models")) {
          return new Response(
            JSON.stringify({
              data: [
                { id: "mlx-community/Qwen3.5-0.8B-4bit", loaded: false },
                { id: "mlx-community/Qwen3.5-2B-4bit", loaded: true },
              ],
            }),
            { status: 200 }
          );
        }
        chatCalls += 1;
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        expect(body["model"]).toBe("mlx-community/Qwen3.5-2B-4bit");
        if (chatCalls === 1) {
          expect(body["enable_thinking"]).toBe(false);
          expect(body["response_format"]).toBeDefined();
          return new Response("response_format unsupported", { status: 400 });
        }
        expect(body["response_format"]).toBeUndefined();
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content:
                    '{"strategy":"ax_index","ax_index":0,"norm_x":null,"norm_y":null,"reasoning":"Fallback succeeded."}',
                },
              },
            ],
          }),
          { status: 200 }
        );
      }
    ) as unknown as typeof fetch;

    const client = new VlmClient({
      baseUrl: "http://127.0.0.1:8088/v1",
      fetchFn: fetchMock,
    });

    const action = await client.groundAction({
      screenshotBuffer: SAMPLE_PNG,
      instruction: "Click OK",
      prunedAxTree: '[0] AXButton "OK"',
      validAxIndices: [0],
    });
    expect(action.ax_index).toBe(0);
    expect(chatCalls).toBe(2);
  });

  it("retries once on invalid JSON or out-of-bounds ax_index", async () => {
    let callCount = 0;
    const fetchMock = vi.fn(async () => {
      callCount += 1;
      const content =
        callCount === 1
          ? '{"strategy":"ax_index","ax_index":99,"norm_x":null,"norm_y":null,"reasoning":"Bad index"}'
          : '{"strategy":"ax_index","ax_index":0,"norm_x":null,"norm_y":null,"reasoning":"Corrected index 0"}';
      return new Response(
        JSON.stringify({ choices: [{ message: { content } }] }),
        { status: 200 }
      );
    }) as unknown as typeof fetch;

    const client = new VlmClient({
      baseUrl: "http://127.0.0.1:8088/v1",
      model: "test-model",
      fetchFn: fetchMock,
    });

    const action = await client.groundAction({
      screenshotBuffer: SAMPLE_PNG,
      instruction: "Click OK",
      prunedAxTree: '[0] AXButton "OK"',
      validAxIndices: [0],
    });
    expect(action.ax_index).toBe(0);
    expect(callCount).toBe(2);
  });

  it("omits hardcoded pixel coordinates from prompt and retries when expectedRole exists in roleByAxIndex", async () => {
    const seenBodies: Array<Record<string, unknown>> = [];
    let callIdx = 0;
    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      callIdx += 1;
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      seenBodies.push(body);
      const serialized = JSON.stringify(body["messages"]);
      expect(serialized).not.toContain("0.45");
      expect(serialized).not.toContain("0.62");

      let content: string;
      if (callIdx === 1) {
        // Pixel fallback when AXButton exists in tree -> must be rejected and retried
        content =
          '{"strategy":"pixel","ax_index":null,"norm_x":0.2,"norm_y":0.3,"reasoning":"Pixel guess"}';
      } else if (callIdx === 2) {
        content =
          '{"strategy":"ax_index","ax_index":1,"norm_x":null,"norm_y":null,"reasoning":"Button at index 1"}';
      } else if (callIdx === 3) {
        // Mismatched role (AXTextArea instead of AXButton) -> must be rejected and retried
        content =
          '{"strategy":"ax_index","ax_index":0,"norm_x":null,"norm_y":null,"reasoning":"Text area at index 0"}';
      } else {
        content =
          '{"strategy":"ax_index","ax_index":1,"norm_x":null,"norm_y":null,"reasoning":"Corrected button at index 1"}';
      }

      return new Response(
        JSON.stringify({ choices: [{ message: { content } }] }),
        { status: 200 }
      );
    }) as unknown as typeof fetch;

    const client = new VlmClient({
      baseUrl: "http://127.0.0.1:8088/v1",
      model: "test-model",
      fetchFn: fetchMock,
    });

    const first = await client.groundAction({
      screenshotBuffer: SAMPLE_PNG,
      instruction: "Click primary action",
      prunedAxTree: '[0] AXTextArea "Editor"\n[1] AXButton "Confirm"',
      validAxIndices: [0, 1],
      expectedRole: "AXButton",
      roleByAxIndex: { 0: "AXTextArea", 1: "AXButton" },
    });
    expect(first.strategy).toBe("ax_index");
    expect(first.ax_index).toBe(1);
    expect(callIdx).toBe(2);

    const second = await client.groundAction({
      screenshotBuffer: SAMPLE_PNG,
      instruction: "Click primary action",
      prunedAxTree: '[0] AXTextArea "Editor"\n[1] AXButton "Confirm"',
      validAxIndices: [0, 1],
      expectedRole: "AXButton",
      roleByAxIndex: { 0: "AXTextArea", 1: "AXButton" },
    });
    expect(second.strategy).toBe("ax_index");
    expect(second.ax_index).toBe(1);
    expect(callIdx).toBe(4);
    expect(JSON.stringify(seenBodies[3]?.["messages"])).toContain(
      "Matching role 'AXButton' exists in the pruned AX tree"
    );
  });

  it("validates VisualBugTriageSchema and fails closed when no endpoint is reachable", async () => {
    const prevBase = process.env["DESKQA_VLM_BASE_URL"];
    delete process.env["DESKQA_VLM_BASE_URL"];
    try {
      const unreachableFetch = vi.fn(async () => {
        throw new Error("ECONNREFUSED");
      }) as unknown as typeof fetch;

      const client = new VlmClient({ fetchFn: unreachableFetch });
      expect(client.getEndpointMetadata()).toEqual({
        baseUrl: null,
        model: null,
      });
      await expect(
        client.triageVisualBug({ screenshotBuffer: SAMPLE_PNG })
      ).rejects.toThrow(/DESKQA_VLM_BASE_URL/);
      expect(client.getEndpointMetadata()).toEqual({
        baseUrl: null,
        model: null,
      });
    } finally {
      if (prevBase !== undefined) {
        process.env["DESKQA_VLM_BASE_URL"] = prevBase;
      }
    }
  });

  it("tracks endpoint metadata before resolution, after resolution, and when chat/completions returns HTTP error", async () => {
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const urlStr = String(url);
      if (urlStr.endsWith("/models")) {
        return new Response(
          JSON.stringify({
            data: [{ id: "mlx-community/Qwen3.5-2B-4bit", loaded: true }],
          }),
          { status: 200 }
        );
      }
      return new Response("Internal Server Error", { status: 500 });
    }) as unknown as typeof fetch;

    const client = new VlmClient({
      baseUrl: "http://127.0.0.1:8088/v1/",
      fetchFn: fetchMock,
    });
    expect(client.getEndpointMetadata()).toEqual({
      baseUrl: null,
      model: null,
    });

    await expect(
      client.triageVisualBug({ screenshotBuffer: SAMPLE_PNG })
    ).rejects.toThrow(/HTTP 500/);

    expect(client.getEndpointMetadata()).toEqual({
      baseUrl: "http://127.0.0.1:8088/v1",
      model: "mlx-community/Qwen3.5-2B-4bit",
    });
  });
});
