// Only join standalone particles after Burmese text, not prefixes such as က in ကစား.
const particleGap =
  /(?<=[က-၉]) (?=(?:က|ကို|မှာ|နဲ့|ရဲ့|မှ|ကနေ|သို့|တွင်|ဖြင့်|လည်း|ပဲ|ပါ|တယ်)(?:\s|[၊။!?]|$))/gu;

export function normalizeBurmeseForTts(text: string): string {
  const spoken = text
    .replace(/သြော်/g, "ဪ")
    .replace(/သြ/g, "ဩ")
    .replace(/\p{Cs}/gu, "")
    .replace(/\r\n?/g, "\n")
    .replace(/\*\*|__/g, "")
    .replace(/\[(?:[0-9၀-၉]{1,2}:){1,2}[0-9၀-၉]{2}\]/g, " ")
    .replace(/[^\S\n]+/g, " ")
    // Strip stacked line prefixes, not the speech following a scene label.
    .replace(/^ *(?:(?:#+|•|[-*+] |[0-9၀-၉]+[.)] |(?:screen|scene [0-9၀-၉]+) *:) *)+/gim, "")
    .replace(/^ | $/gm, "")
    .replace(/ ([၊။])/g, "$1")
    .replace(particleGap, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  if (spoken.length <= 3000) return spoken;
  // The API limit counts UTF-16 units. Back up to a whole grapheme at the cut.
  const segments = new Intl.Segmenter("my").segment(spoken);
  return spoken.slice(0, segments.containing(3000)!.index).trimEnd();
}
