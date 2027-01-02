// Stateless tool registry. Every tool is deterministic and local: the runtime
// has enableInternet=false, so paid/external provider calls land in Phase 3.
export const TOOL_VERSION = "0.2.0-phase2";

export const TOOL_MANIFEST = [
  {
    name: "extract_brief",
    description:
      "Extract a structured creative brief (title, audience, tone, keywords, scene count) from free-form text.",
    parameters: {
      type: "object",
      required: ["text"],
      properties: {
        text: { type: "string", description: "The user's brief" },
        scenes: { type: "number", description: "Desired scene count, 1-12" },
      },
    },
    cost: 0,
    requiresApproval: false,
  },
  {
    name: "plan_storyboard",
    description: "Turn a structured brief into an ordered list of scene prompts.",
    parameters: {
      type: "object",
      required: ["title", "scenes"],
      properties: {
        title: { type: "string", description: "Project title" },
        scenes: { type: "number", description: "Number of scenes, 1-12" },
        tone: { type: "string", description: "Visual tone, e.g. cinematic" },
      },
    },
    cost: 1,
    requiresApproval: false,
  },
  {
    name: "draft_scene_prompt",
    description: "Expand one scene outline into a detailed generation prompt.",
    parameters: {
      type: "object",
      required: ["scene"],
      properties: {
        scene: { type: "string", description: "Scene outline" },
        style: { type: "string", description: "Optional visual style" },
      },
    },
    cost: 0,
    requiresApproval: false,
  },
  {
    name: "estimate_budget",
    description: "Estimate credit spend for a storyboard before running paid tools.",
    parameters: {
      type: "object",
      required: ["scenes", "creditsPerImage"],
      properties: {
        scenes: { type: "number", description: "Number of scenes" },
        imagesPerScene: { type: "number", description: "Images per scene, 1-10" },
        creditsPerImage: { type: "number", description: "Credits per image, 0-100" },
      },
    },
    cost: 0,
    requiresApproval: false,
  },
  {
    name: "generate_image",
    description:
      "Queue an image generation for a prompt (simulated in Phase 2; spends credits and requires approval).",
    parameters: {
      type: "object",
      required: ["prompt"],
      properties: {
        prompt: { type: "string", description: "Image prompt" },
        style: { type: "string", description: "Optional visual style" },
      },
    },
    cost: 5,
    requiresApproval: true,
  },
  {
    name: "render_summary",
    description: "Produce a final text summary of the completed run.",
    parameters: {
      type: "object",
      required: ["title", "sceneCount"],
      properties: {
        title: { type: "string", description: "Project title" },
        sceneCount: { type: "number", description: "Number of scenes produced" },
        highlights: { type: "string", description: "Optional highlights" },
      },
    },
    cost: 0,
    requiresApproval: false,
  },
];

const TOOLS_BY_NAME = new Map(TOOL_MANIFEST.map((tool) => [tool.name, tool]));
const MAX_STRING_LENGTH = 4000;
const NUMBER_LIMITS = {
  scenes: [1, 12],
  imagesPerScene: [1, 10],
  creditsPerImage: [0, 100],
  sceneCount: [1, 100],
};

export function getTool(name) {
  return TOOLS_BY_NAME.get(name);
}

/** Workers AI expects a flat name/description/parameters shape. */
export function aiToolDefinitions() {
  return TOOL_MANIFEST.map(({ name, description, parameters }) => ({
    name,
    description,
    parameters,
  }));
}

/** Strict allowlist validation: reject unknown keys, types and out-of-range values. */
export function validateArgs(toolName, args) {
  const tool = TOOLS_BY_NAME.get(toolName);
  if (!tool) return { ok: false, error: "unknown_tool", detail: toolName };
  if (args === null || typeof args !== "object" || Array.isArray(args)) {
    return { ok: false, error: "invalid_arguments", detail: "arguments must be an object" };
  }
  const schema = tool.parameters;
  for (const key of Object.keys(args)) {
    if (!Object.hasOwn(schema.properties, key)) {
      return { ok: false, error: "unknown_argument", detail: key };
    }
  }
  for (const key of schema.required ?? []) {
    if (!Object.hasOwn(args, key)) {
      return { ok: false, error: "missing_argument", detail: key };
    }
  }
  const value = {};
  for (const [key, definition] of Object.entries(schema.properties)) {
    if (!Object.hasOwn(args, key)) continue;
    const input = args[key];
    if (definition.type === "string") {
      if (typeof input !== "string" || input.length > MAX_STRING_LENGTH) {
        return { ok: false, error: "invalid_argument", detail: key };
      }
      value[key] = input.trim();
    } else if (definition.type === "number") {
      const [min, max] = NUMBER_LIMITS[key] ?? [0, 1000];
      if (
        typeof input !== "number" ||
        !Number.isFinite(input) ||
        !Number.isInteger(input) ||
        input < min ||
        input > max
      ) {
        return { ok: false, error: "invalid_argument", detail: key };
      }
      value[key] = input;
    } else {
      return { ok: false, error: "unsupported_argument", detail: key };
    }
  }
  return { ok: true, value, tool };
}

function truncate(text, length = 120) {
  return text.length <= length ? text : `${text.slice(0, length)}…`;
}

const HANDLERS = {
  extract_brief({ text, scenes = 3 }) {
    const clean = text.replace(/\s+/g, " ").trim();
    const words = clean.split(/[^\p{L}\p{N}']+/u).filter((word) => word.length > 3);
    const counts = new Map();
    for (const word of words) {
      const key = word.toLowerCase();
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const keywords = [...counts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 8)
      .map(([word]) => word);
    return {
      title: truncate(clean.split(/[.!?]/)[0] || "Untitled", 80),
      audience: "general",
      tone: "cinematic",
      keywords,
      sceneCount: scenes,
      sourceLength: clean.length,
    };
  },
  plan_storyboard({ title, scenes, tone = "cinematic" }) {
    return Array.from({ length: scenes }, (_, index) => ({
      index: index + 1,
      title: `${title} — scene ${index + 1}`,
      outline: `${tone} shot ${index + 1} of ${scenes} for ${title}`,
      durationSec: 5,
    }));
  },
  draft_scene_prompt({ scene, style = "cinematic" }) {
    return {
      prompt: `${truncate(scene, 400)}. Style: ${style}. High detail, consistent lighting, no text overlays.`,
      negativePrompt: "blurry, watermark, distorted text",
    };
  },
  estimate_budget({ scenes, imagesPerScene = 1, creditsPerImage }) {
    const images = scenes * imagesPerScene;
    return {
      scenes,
      imagesPerScene,
      creditsPerImage,
      estimatedCredits: images * creditsPerImage,
      breakdown: `${scenes} scenes x ${imagesPerScene} images x ${creditsPerImage} credits`,
    };
  },
  generate_image({ prompt, style = "cinematic" }) {
    return {
      status: "queued",
      simulated: true,
      prompt: truncate(prompt, 400),
      style,
      note: "No external provider call in Phase 2; wire provider adapters in Phase 3.",
    };
  },
  render_summary({ title, sceneCount, highlights = "" }) {
    return {
      summary: `${title}: ${sceneCount} scenes prepared${highlights ? `, highlights: ${truncate(highlights, 200)}` : ""}.`,
    };
  },
};

/** Validate then execute. Never throws for bad input; returns a structured error. */
export function executeStep(toolName, args) {
  const check = validateArgs(toolName, args);
  if (!check.ok) return { ok: false, ...check, cost: 0, durationMs: 0 };
  const startedAt = Date.now();
  try {
    const result = HANDLERS[check.tool.name](check.value);
    return {
      ok: true,
      tool: check.tool.name,
      args: check.value,
      result,
      cost: check.tool.cost,
      requiresApproval: check.tool.requiresApproval,
      durationMs: Date.now() - startedAt,
    };
  } catch (error) {
    return {
      ok: false,
      error: "tool_failed",
      detail: error instanceof Error ? error.message : String(error),
      cost: 0,
      durationMs: Date.now() - startedAt,
    };
  }
}
