import { expect, it } from "vitest";
import { normalizeBurmeseForTts } from "@/lib/server/burmese-tts-normalize.server";

it("recognizes the longer Burmese vowel spelling before its prefix", () => {
  expect(normalizeBurmeseForTts("သြော်၊ သြဂုတ်လ သြော်။ ဩ ဪ")).toBe("ဪ၊ ဩဂုတ်လ ဪ။ ဩ ဪ");
});

it("removes stacked production labels, timecodes and markdown without losing speech", () => {
  expect(
    normalizeBurmeseForTts(
      "  ## **Scene 1:** [00:00] __မင်္ဂလာပါ__ ။\r\n- Screen: **ဒီနေ့**\n• [00:05] လာပါ။\n* နားထောင်ပါ။",
    ),
  ).toBe("မင်္ဂလာပါ။\nဒီနေ့\nလာပါ။\nနားထောင်ပါ။");
  expect(normalizeBurmeseForTts("Screen:\nScene ၂: [၀၀:၀၅]")).toBe("");
});

it("keeps short pauses, sentence breaks and paragraphs while tidying excess whitespace", () => {
  const clean = "မင်္ဂလာပါ၊ ဒီနေ့ နေကောင်းလား။\nခဏလေး...\n\nစလိုက်ရအောင်။";
  expect(normalizeBurmeseForTts(clean)).toBe(clean);
  expect(
    normalizeBurmeseForTts(
      "  မင်္ဂလာပါ  ၊\t ဒီနေ့  နေကောင်းလား ။ \n ခဏလေး...\n \n\n\nစလိုက်ရအောင်။ ",
    ),
  ).toBe(clean);
});

it("attaches isolated particles but not similar words, Latin text or words after a pause", () => {
  expect(normalizeBurmeseForTts("သူ ရဲ့ အိမ် မှာ ကျွန်တော် နဲ့ သူ က စာ ကို ဖတ် တယ် ။")).toBe(
    "သူရဲ့ အိမ်မှာ ကျွန်တော်နဲ့ သူက စာကို ဖတ်တယ်။",
  );
  expect(normalizeBurmeseForTts("သူ ကစားတယ်။ သူ ကိုယ်တိုင် မှာထားတယ်။ AI က\nသူ၊ က ပါ။")).toBe(
    "သူ ကစားတယ်။ သူ ကိုယ်တိုင် မှာထားတယ်။ AI က\nသူ၊ ကပါ။",
  );
});

it("limits UTF-16 length without splitting surrogate pairs or Burmese vowel marks", () => {
  const prefix = "က".repeat(2999);
  expect(normalizeBurmeseForTts(prefix + "ကခ")).toBe(prefix + "က");
  expect(normalizeBurmeseForTts(prefix + "𐐀ခ")).toBe(prefix);
  expect(normalizeBurmeseForTts(prefix + "ကိုခ")).toBe(prefix);
});
