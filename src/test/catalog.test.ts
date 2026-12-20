import { describe, expect, it } from "vitest";
import { customerModelLabel, customerText, customerLedgerNote, outputCost, walletAllowance, STARTER, modelReady, promptLength, providerConnected, quote, readiness, splitBatchPrompts, type ModelOption } from "@/lib/catalog";

const model: ModelOption = { model_key: "image.grok.medium", kind: "image", provider: "topapi", label: "Grok", blurb: "", credits: 6 };

describe("credit quote", () => {
  it("counts free outputs per kind across models and prices only the remainder", () => {
    expect(outputCost({ ...model, credits: 1 }, 4, STARTER)).toEqual({ free: 3, paid: 1, total: 1 });
    const video = { ...model, kind: "video" as const, credits: 30 };
    expect(outputCost(video, 2, STARTER).total).toBe(0);
    expect(outputCost(video, 3, STARTER).total).toBe(30);
    expect(outputCost(video, 2, walletAllowance({ free_videos: 0, free_images: 3 })).total).toBe(60);
    expect(outputCost(video, 1, walletAllowance({ balance: 100 })).total).toBe(30);
    expect(walletAllowance(null)).toBeNull();
  });
  it("charges the model's whole-credit price once per prompt", () => {
    const q = quote(model, ["a", "b", "c"]);
    expect(q.total).toBe(18);
    expect(Number.isInteger(q.total)).toBe(true);
    expect(q.lines).toHaveLength(3);
  });
  it("quotes nothing without a model or prompts", () => {
    expect(quote(undefined, ["a"]).total).toBe(0);
    expect(quote(model, []).total).toBe(0);
  });
});

describe("batch prompts", () => {
  it("makes one prompt per non-empty line", () => {
    expect(splitBatchPrompts("one\n\n  two  \r\nthree\n")).toEqual(["one", "two", "three"]);
  });
  it("keeps Burmese text intact and counts characters, not bytes", () => {
    const burmese = "မိုးရွာပြီးစ ရန်ကုန်";
    expect(splitBatchPrompts(`${burmese}\nsecond`)).toEqual([burmese, "second"]);
    expect(promptLength("မြန်")).toBe(4);
    expect(new TextEncoder().encode("မြန်").length).toBe(12);
  });
});

describe("provider readiness", () => {
  const image = { kind: "image", provider: "topapi" } as const;
  const flow = { kind: "video", provider: "flow2api" } as const;
  const top = { kind: "video", provider: "topapi" } as const;
  const on = { commercial: true, image: true, video: true, topapiVideo: true };

  it("lets TopAPI video run with no Flow sandbox and the image switch off", () => {
    const r = readiness({ ...on, image: false }, { topapiKey: true, flowSandbox: false });
    expect(r).toEqual({ image: false, flowVideo: false, topapiVideo: true });
    expect(modelReady(top, r)).toBe(true);
    expect(modelReady(flow, r)).toBe(false);
  });
  it("keeps TopAPI video off until its own switch, the video switch and the commercial switch are all on", () => {
    const conn = { topapiKey: true, flowSandbox: true };
    expect(readiness({ ...on, topapiVideo: false }, conn)).toEqual({ image: true, flowVideo: true, topapiVideo: false });
    expect(readiness({ ...on, video: false }, conn)).toMatchObject({ flowVideo: false, topapiVideo: false });
    expect(readiness({ ...on, commercial: false }, conn)).toEqual({ image: false, flowVideo: false, topapiVideo: false });
  });
  it("never lets one provider stand in for the other", () => {
    expect(providerConnected(flow, { topapiKey: true, flowSandbox: false })).toBe(false);
    expect(providerConnected(top, { topapiKey: false, flowSandbox: true })).toBe(false);
    expect(providerConnected(image, { topapiKey: false, flowSandbox: true })).toBe(false);
    expect(providerConnected({ kind: "image", provider: "flow2api" }, { topapiKey: true, flowSandbox: true })).toBe(false);
  });
});

it("shows routing codes after model names and masks historical messages", () => {
  expect(customerModelLabel("ChatGPT Image · Medium", "topapi")).toBe("ChatGPT Image · Medium · TPI");
  expect(customerModelLabel("TopAPI · Omni Flash · 10s", "topapi")).toBe("Omni Flash · 10s · TPI");
  expect(customerModelLabel("Flow2API · Veo 3.1 · Lite", "flow2api")).toBe("Veo 3.1 · Lite · FPI");
  expect(customerLedgerNote("Free video used for Flow2API · Omni 1.2 · Flash")).toBe("Free video used for Omni 1.2 · Flash · FPI");
  expect(customerLedgerNote("Reserved for Grok Image · Plus")).toBe("Reserved for Grok Image · Plus · TPI");
  expect(customerText("TopAPI error, flow2api unavailable")).toBe("TPI error, FPI unavailable");
});
