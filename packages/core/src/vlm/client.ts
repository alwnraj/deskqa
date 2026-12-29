import {
  GroundingActionSchema,
  type GroundingAction,
} from "../schema/grounding.js";
import {
  VisualBugTriageSchema,
  type VisualBugTriage,
} from "../schema/triage.js";

export interface VlmClientOptions {
  baseUrl?: string;
  apiKey?: string;
  model?: string;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}

export interface GroundActionInput {
  screenshotBuffer: Buffer;
  instruction: string;
  prunedAxTree: string;
  validAxIndices: number[];
  stepId?: string;
  expectedRole?: string;
  roleByAxIndex?: Record<number, string>;
}

export interface TriageVisualBugInput {
  screenshotBuffer: Buffer;
  contextText?: string;
}

interface JsonSchemaResponseFormat {
  type: "json_schema";
  json_schema: {
    name: string;
    strict: true;
    schema: Record<string, unknown>;
  };
}

const DEFAULT_FALLBACK_MODEL = "mlx-community/Qwen3.5-2B-4bit";
const DEFAULT_ENDPOINTS = [
  "http://127.0.0.1:8088/v1",
  "http://127.0.0.1:11434/v1",
];

const GROUNDING_ACTION_RESPONSE_FORMAT: JsonSchemaResponseFormat = {
  type: "json_schema",
  json_schema: {
    name: "GroundingAction",
    strict: true,
    schema: {
      anyOf: [
        {
          type: "object",
          additionalProperties: false,
          required: ["strategy", "ax_index", "norm_x", "norm_y", "reasoning"],
          properties: {
            strategy: { const: "ax_index" },
            ax_index: { type: "integer", minimum: 0 },
            norm_x: { type: "null" },
            norm_y: { type: "null" },
            reasoning: { type: "string", minLength: 1 },
          },
        },
        {
          type: "object",
          additionalProperties: false,
          required: ["strategy", "ax_index", "norm_x", "norm_y", "reasoning"],
          properties: {
            strategy: { const: "pixel" },
            ax_index: { type: "null" },
            norm_x: { type: "number", minimum: 0, maximum: 1 },
            norm_y: { type: "number", minimum: 0, maximum: 1 },
            reasoning: { type: "string", minLength: 1 },
          },
        },
      ],
    },
  },
};

const VISUAL_BUG_TRIAGE_RESPONSE_FORMAT: JsonSchemaResponseFormat = {
  type: "json_schema",
  json_schema: {
    name: "VisualBugTriage",
    strict: true,
    schema: {
      anyOf: [
        {
          type: "object",
          additionalProperties: false,
          required: [
            "has_bug",
            "bug_category",
            "severity",
            "evidence_box",
            "reasoning",
          ],
          properties: {
            has_bug: { const: false },
            bug_category: { const: "none" },
            severity: { const: "none" },
            evidence_box: { type: "null" },
            reasoning: { type: "string", minLength: 1 },
          },
        },
        {
          type: "object",
          additionalProperties: false,
          required: [
            "has_bug",
            "bug_category",
            "severity",
            "evidence_box",
            "reasoning",
          ],
          properties: {
            has_bug: { const: true },
            bug_category: {
              enum: [
                "text_overlap",
                "clipped_modal",
                "stuck_spinner",
                "unexpected_error_dialog",
                "broken_layout_blank",
                "disabled_primary_cta",
              ],
            },
            severity: { enum: ["minor", "major", "blocker"] },
            evidence_box: {
              anyOf: [
                { type: "null" },
                {
                  type: "array",
                  minItems: 4,
                  maxItems: 4,
                  items: { type: "number", minimum: 0, maximum: 1 },
                },
              ],
            },
            reasoning: { type: "string", minLength: 1 },
          },
        },
      ],
    },
  },
};

export function stripThinkAndExtractJson(raw: string): unknown {
  let cleaned = raw.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();

  // Strip optional markdown code fences
  const fenceMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (fenceMatch && fenceMatch[1]) {
    cleaned = fenceMatch[1].trim();
  }

  try {
    return JSON.parse(cleaned);
  } catch {
    // Attempt to extract the first balanced JSON object
    const firstBrace = cleaned.indexOf("{");
    const lastBrace = cleaned.lastIndexOf("}");
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      const candidate = cleaned.slice(firstBrace, lastBrace + 1);
      return JSON.parse(candidate);
    }
    throw new Error(`Model output did not contain valid JSON: ${cleaned.slice(0, 200)}`);
  }
}

function normalizeBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, "");
}

export class VlmClient {
  private readonly configuredBaseUrl?: string;
  private readonly configuredApiKey?: string;
  private readonly configuredModel?: string;
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;
  private resolvedBaseUrl?: string;
  private resolvedModel?: string;

  constructor(options?: VlmClientOptions) {
    this.configuredBaseUrl = options?.baseUrl;
    this.configuredApiKey = options?.apiKey;
    this.configuredModel = options?.model;
    this.fetchFn = options?.fetchFn ?? globalThis.fetch;
    this.timeoutMs = options?.timeoutMs ?? 60000;
  }

  getEndpointMetadata(): { baseUrl: string | null; model: string | null } {
    return {
      baseUrl: this.resolvedBaseUrl ?? null,
      model: this.resolvedModel ?? null,
    };
  }

  private getAuthHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    const apiKey = this.configuredApiKey ?? process.env["DESKQA_VLM_API_KEY"];
    if (apiKey && apiKey.trim().length > 0) {
      headers["Authorization"] = `Bearer ${apiKey.trim()}`;
    }
    return headers;
  }

  private async fetchWithTimeout(
    url: string,
    init: RequestInit,
    timeoutMs: number
  ): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await this.fetchFn(url, { ...init, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  }

  private async probeEndpoint(baseUrl: string): Promise<string | null> {
    try {
      const res = await this.fetchWithTimeout(
        `${baseUrl}/models`,
        {
          method: "GET",
          headers: this.getAuthHeaders(),
        },
        3000
      );
      if (!res.ok) {
        return null;
      }
      const data = (await res.json()) as {
        data?: Array<{ id?: string; loaded?: boolean }>;
        models?: Array<{ id?: string; name?: string; loaded?: boolean }>;
      };
      const loadedDataModel = data.data?.find((m) => m.loaded === true)?.id;
      const loadedAltModel = data.models?.find((m) => m.loaded === true);
      const firstId =
        loadedDataModel ??
        loadedAltModel?.id ??
        loadedAltModel?.name ??
        data.data?.[0]?.id ??
        data.models?.[0]?.id ??
        data.models?.[0]?.name;
      return firstId ?? DEFAULT_FALLBACK_MODEL;
    } catch {
      return null;
    }
  }

  async resolveEndpointAndModel(): Promise<{ baseUrl: string; model: string }> {
    const envBaseUrl = process.env["DESKQA_VLM_BASE_URL"];
    const explicitBase = this.configuredBaseUrl ?? envBaseUrl;
    const explicitModel =
      this.configuredModel ?? process.env["DESKQA_VLM_MODEL"];

    if (this.resolvedBaseUrl && this.resolvedModel) {
      return { baseUrl: this.resolvedBaseUrl, model: this.resolvedModel };
    }

    if (explicitBase && explicitBase.trim().length > 0) {
      const baseUrl = normalizeBaseUrl(explicitBase);
      let model = explicitModel?.trim();
      if (!model) {
        const probed = await this.probeEndpoint(baseUrl);
        model = probed ?? DEFAULT_FALLBACK_MODEL;
      }
      this.resolvedBaseUrl = baseUrl;
      this.resolvedModel = model;
      return { baseUrl, model };
    }

    for (const candidate of DEFAULT_ENDPOINTS) {
      const probedModel = await this.probeEndpoint(candidate);
      if (probedModel !== null) {
        this.resolvedBaseUrl = candidate;
        this.resolvedModel = explicitModel?.trim() || probedModel;
        return { baseUrl: this.resolvedBaseUrl, model: this.resolvedModel };
      }
    }

    throw new Error(
      `No reachable VLM endpoint found (probed ${DEFAULT_ENDPOINTS.join(", ")}). ` +
        "Set DESKQA_VLM_BASE_URL to an OpenAI-compatible multimodal endpoint or start the local specialist via `deskqa serve-specialist`."
    );
  }

  private async postChatCompletion(
    baseUrl: string,
    body: Record<string, unknown>
  ): Promise<Response> {
    try {
      return await this.fetchWithTimeout(
        `${baseUrl}/chat/completions`,
        {
          method: "POST",
          headers: this.getAuthHeaders(),
          body: JSON.stringify(body),
        },
        this.timeoutMs
      );
    } catch (err) {
      throw new Error(
        `Failed to reach VLM endpoint at ${baseUrl}/chat/completions (${(err as Error).message}). ` +
          "Check DESKQA_VLM_BASE_URL or start `deskqa serve-specialist`."
      );
    }
  }

  private async requestChatCompletion(
    baseUrl: string,
    model: string,
    messages: Array<{ role: string; content: unknown }>,
    responseFormat?: JsonSchemaResponseFormat
  ): Promise<string> {
    const baseBody: Record<string, unknown> = {
      model,
      temperature: 0.0,
      max_tokens: 512,
      enable_thinking: false,
      messages,
      ...(responseFormat ? { response_format: responseFormat } : {}),
    };

    let response = await this.postChatCompletion(baseUrl, baseBody);

    // Graceful fallback if an external / Ollama server rejects response_format or enable_thinking
    if (
      (response.status === 400 || response.status === 422) &&
      responseFormat
    ) {
      const withoutFormat = {
        model,
        temperature: 0.0,
        max_tokens: 512,
        enable_thinking: false,
        messages,
      };
      response = await this.postChatCompletion(baseUrl, withoutFormat);
    }

    if (response.status === 400 || response.status === 422) {
      const minimalBody = {
        model,
        temperature: 0.0,
        max_tokens: 512,
        messages,
      };
      response = await this.postChatCompletion(baseUrl, minimalBody);
    }

    if (!response.ok) {
      const body = await response.text().catch(() => "");
      throw new Error(
        `VLM endpoint ${baseUrl}/chat/completions returned HTTP ${response.status}: ${body.slice(0, 300)}`
      );
    }

    const payload = (await response.json()) as {
      choices?: Array<{ message?: { content?: string | null } }>;
    };
    const content = payload.choices?.[0]?.message?.content;
    if (typeof content !== "string" || content.trim().length === 0) {
      throw new Error("VLM response did not include message content.");
    }
    return content;
  }

  async groundAction(input: GroundActionInput): Promise<GroundingAction> {
    const { baseUrl, model } = await this.resolveEndpointAndModel();
    const imageB64 = input.screenshotBuffer.toString("base64");

    const hasAxCandidates = input.validAxIndices.length > 0;
    const systemPrompt =
      "You are a desktop UI grounding specialist. Given a window screenshot, a target instruction, and a numbered pruned accessibility tree, return ONLY valid JSON matching:\n" +
      '{"strategy":"ax_index"|"pixel","ax_index":number|null,"norm_x":number|null,"norm_y":number|null,"reasoning":string}\n' +
      "Rules:\n" +
      '- Prefer "ax_index" when a matching interactive element appears in the pruned accessibility tree (set norm_x=null and norm_y=null).\n' +
      '- During self-healing, if the exact old label was renamed, match by semantic intent/description, role, ancestor context (prefer action buttons over list items), and visual appearance.\n' +
      '- When previous_target specifies ancestors, prefer controls sharing those ancestor roles rather than data items inside AXList or AXTable.\n' +
      '- Use "pixel" ONLY if no matching element exists in the tree (set ax_index=null, norm_x and norm_y as floats in [0.0, 1.0]).\n' +
      "- Output strict JSON only, with no extra keys.\n" +
      (hasAxCandidates
        ? "Example:\n" +
          '- AX match: {"strategy":"ax_index","ax_index":2,"norm_x":null,"norm_y":null,"reasoning":"Button labeled \'Save\' at index 2 matches the target instruction."}'
        : 'Format for pixel fallback when tree is empty: {"strategy":"pixel","ax_index":null,"norm_x":<float_0_to_1>,"norm_y":<float_0_to_1>,"reasoning":"<brief reason>"}');

    const userText = [
      `Target instruction: ${input.instruction}`,
      `Valid ax_index values: [${input.validAxIndices.join(", ")}]`,
      "Pruned accessibility tree:",
      input.prunedAxTree || "(empty)",
    ].join("\n\n");

    const messages: Array<{ role: string; content: unknown }> = [
      { role: "system", content: systemPrompt },
      {
        role: "user",
        content: [
          {
            type: "image_url",
            image_url: { url: `data:image/png;base64,${imageB64}` },
          },
          { type: "text", text: userText },
        ],
      },
    ];

    let lastError: Error | null = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const raw = await this.requestChatCompletion(
        baseUrl,
        model,
        messages,
        GROUNDING_ACTION_RESPONSE_FORMAT
      );
      try {
        const parsedJson = stripThinkAndExtractJson(raw);
        const action = GroundingActionSchema.parse(parsedJson);
        if (
          action.strategy === "ax_index" &&
          (action.ax_index === null ||
            !input.validAxIndices.includes(action.ax_index))
        ) {
          throw new Error(
            `ax_index ${String(action.ax_index)} is not in validAxIndices [${input.validAxIndices.join(", ")}]`
          );
        }
        const hasMatchingRoleInTree =
          Boolean(input.expectedRole) &&
          Object.values(input.roleByAxIndex ?? {}).includes(input.expectedRole!);
        if (hasMatchingRoleInTree) {
          const actualRole =
            action.strategy === "ax_index" && action.ax_index !== null
              ? input.roleByAxIndex?.[action.ax_index]
              : undefined;
          if (action.strategy === "pixel" || actualRole !== input.expectedRole) {
            throw new Error(
              `Matching role '${input.expectedRole}' exists in the pruned AX tree. Return strategy='ax_index' pointing to a '${input.expectedRole}' element (preferring matching previous_target ancestors over AXList/AXTable items).`
            );
          }
        }
        return action;
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err));
        if (attempt === 0) {
          messages.push({ role: "assistant", content: raw });
          messages.push({
            role: "user",
            content: `Your previous output was invalid: ${lastError.message}. Return ONLY corrected strict JSON.`,
          });
        }
      }
    }

    throw new Error(
      `VLM grounding failed after retry${input.stepId ? ` for step "${input.stepId}"` : ""}: ${lastError?.message}`
    );
  }

  async triageVisualBug(input: TriageVisualBugInput): Promise<VisualBugTriage> {
    const { baseUrl, model } = await this.resolveEndpointAndModel();
    const imageB64 = input.screenshotBuffer.toString("base64");

    const systemPrompt =
      "You are a desktop UI visual QA specialist. Inspect the screenshot for visual or state bugs and return ONLY valid JSON matching:\n" +
      '{"has_bug":boolean,"bug_category":"none"|"text_overlap"|"clipped_modal"|"stuck_spinner"|"unexpected_error_dialog"|"broken_layout_blank"|"disabled_primary_cta","severity":"none"|"minor"|"major"|"blocker","evidence_box":[x1,y1,x2,y2]|null,"reasoning":string}\n' +
      "Rules:\n" +
      '- Valid severity values are ONLY "none", "minor", "major", "blocker" (never use "low", "medium", "high", or "critical").\n' +
      '- A clean/minimalist UI or an editor/document/whitespace area with visible buttons, labels, or sidebar controls is normal and NOT "broken_layout_blank".\n' +
      '- Report "broken_layout_blank" ONLY when the entire window is completely empty/unrendered with no visible interactive UI controls.\n' +
      '- If a popup/modal dialog displays an error message over a dimmed backdrop, classify as "unexpected_error_dialog" with severity "blocker" and its [left, top, right, bottom] evidence_box (NOT "broken_layout_blank").\n' +
      '- Report "has_bug": true ONLY when a clear visual defect is actually visible (overlapping text, clipped modal, stuck loading spinner, unexpected error dialog, blank unrendered window, or disabled primary CTA when expected active).\n' +
      '- If has_bug is false, bug_category MUST be "none", severity MUST be "none", and evidence_box MUST be null.\n' +
      '- If has_bug is true, bug_category and severity MUST NOT be "none".\n' +
      "- evidence_box MUST be [x1, y1, x2, y2] = [left, top, right, bottom] in [0.0, 1.0] (NOT [x, y, width, height]!), with x1 < x2 and y1 < y2, or null if unsure.\n" +
      "- Output strict JSON only, with no extra keys.\n" +
      "Examples:\n" +
      '- Clean UI: {"has_bug":false,"bug_category":"none","severity":"none","evidence_box":null,"reasoning":"Controls and text render cleanly with no errors or overlap."}\n' +
      '- Buggy UI: {"has_bug":true,"bug_category":"unexpected_error_dialog","severity":"blocker","evidence_box":[0.2,0.3,0.8,0.7],"reasoning":"Blocking error dialog interrupts workflow."}';

    const userText = input.contextText
      ? `Inspect this application window screenshot for visual/state bugs. Context: ${input.contextText}`
      : "Inspect this application window screenshot for visual/state bugs.";

    const messages: Array<{ role: string; content: unknown }> = [
      { role: "system", content: systemPrompt },
      {
        role: "user",
        content: [
          {
            type: "image_url",
            image_url: { url: `data:image/png;base64,${imageB64}` },
          },
          { type: "text", text: userText },
        ],
      },
    ];

    let lastError: Error | null = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const raw = await this.requestChatCompletion(
        baseUrl,
        model,
        messages,
        VISUAL_BUG_TRIAGE_RESPONSE_FORMAT
      );
      try {
        const parsedJson = stripThinkAndExtractJson(raw);
        return VisualBugTriageSchema.parse(parsedJson);
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err));
        if (attempt === 0) {
          messages.push({ role: "assistant", content: raw });
          messages.push({
            role: "user",
            content: `Your previous output was invalid: ${lastError.message}. Note: evidence_box must be [left, top, right, bottom] with x1 < x2 and y1 < y2 (or null). Return ONLY corrected strict JSON.`,
          });
        }
      }
    }

    throw new Error(
      `VLM visual bug triage failed after retry: ${lastError?.message}`
    );
  }
}
