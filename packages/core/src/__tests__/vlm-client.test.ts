import { describe, expect, it, vi } from "vitest";
import { VlmClient, stripThinkAndExtractJson } from "../vlm/client.js";

const SAMPLE_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64"
);

describe("stripThinkAndExtractJson", () => {
  it("strips <think> blocks and markdown code fences", () => {
    const raw = `<think>
Let me inspect the screenshot carefully.
The button sits near the upper left.
</think>
\`\`\`json
{"norm_x":0.15,"norm_y":0.22,"target_box":[0.05,0.18,0.25,0.26],"reasoning":"Matched button visually."}
\`\`\``;
    const parsed = stripThinkAndExtractJson(raw) as Record<string, unknown>;
    expect(parsed["norm_x"]).toBe(0.15);
    expect(parsed["norm_y"]).toBe(0.22);
  });
});

describe("VlmClient (v2 pure vision)", () => {
  it("sends Authorization header only when apiKey is non-empty and parses GroundingAction with optional previousPatchBuffer", async () => {
    let seenImages = 0;
    const fetchMock = vi.fn(
      async (url: string | URL | Request, init?: RequestInit) => {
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
        const body = JSON.parse(String(init?.body)) as {
          messages: Array<{ content: unknown }>;
        };
        const userParts = body.messages[1]?.content as Array<{ type: string }>;
        seenImages = userParts.filter((p) => p.type === "image_url").length;
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content:
                    '<think>Thinking...</think>{"norm_x":0.25,"norm_y":0.35,"target_box":[0.15,0.3,0.35,0.4],"reasoning":"Matched shifted control"}',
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
      apiKey: "",
      fetchFn: fetchMock,
    });

    const action = await client.groundVisualTarget({
      screenshotBuffer: SAMPLE_PNG,
      previousPatchBuffer: SAMPLE_PNG,
      previousBox: [0.1, 0.2, 0.3, 0.3],
      instruction: "Click Submit",
      stepId: "click-submit",
    });
    expect(seenImages).toBe(2);
    expect(action).toEqual({
      norm_x: 0.25,
      norm_y: 0.35,
      target_box: [0.15, 0.3, 0.35, 0.4],
      reasoning: "Matched shifted control",
    });

    const authedFetch = vi.fn(
      async (_url: string | URL | Request, init?: RequestInit) => {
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
      }
    ) as unknown as typeof fetch;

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
                    '{"norm_x":0.4,"norm_y":0.5,"target_box":null,"reasoning":"Fallback succeeded."}',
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

    const action = await client.groundVisualTarget({
      screenshotBuffer: SAMPLE_PNG,
      instruction: "Click OK",
    });
    expect(action.norm_x).toBe(0.4);
    expect(chatCalls).toBe(2);
  });

  it("retries once on invalid legacy AX JSON or out-of-range coordinates", async () => {
    let callCount = 0;
    const fetchMock = vi.fn(async () => {
      callCount += 1;
      const content =
        callCount === 1
          ? '{"strategy":"ax_index","ax_index":0,"norm_x":null,"norm_y":null,"reasoning":"legacy"}'
          : '{"norm_x":0.3,"norm_y":0.6,"target_box":[0.2,0.55,0.4,0.65],"reasoning":"Corrected pure vision"}';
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

    const action = await client.groundVisualTarget({
      screenshotBuffer: SAMPLE_PNG,
      instruction: "Click OK",
    });
    expect(action.norm_x).toBe(0.3);
    expect(callCount).toBe(2);
  });

  it("fails closed when no endpoint is reachable and tracks endpoint metadata on HTTP errors", async () => {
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

      const errFetch = vi.fn(async (url: string | URL | Request) => {
        if (String(url).endsWith("/models")) {
          return new Response(
            JSON.stringify({
              data: [{ id: "mlx-community/Qwen3.5-2B-4bit", loaded: true }],
            }),
            { status: 200 }
          );
        }
        return new Response("Internal Server Error", { status: 500 });
      }) as unknown as typeof fetch;

      const errClient = new VlmClient({
        baseUrl: "http://127.0.0.1:8088/v1/",
        fetchFn: errFetch,
      });
      await expect(
        errClient.triageVisualBug({ screenshotBuffer: SAMPLE_PNG })
      ).rejects.toThrow(/HTTP 500/);
      expect(errClient.getEndpointMetadata()).toEqual({
        baseUrl: "http://127.0.0.1:8088/v1",
        model: "mlx-community/Qwen3.5-2B-4bit",
      });
    } finally {
      if (prevBase !== undefined) {
        process.env["DESKQA_VLM_BASE_URL"] = prevBase;
      }
    }
  });
});
