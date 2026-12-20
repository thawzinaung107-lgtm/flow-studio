import type { AspectRatio, JobKind } from "./catalog";

export interface Example {
  id: string;
  title: string;
  prompt: string;
  kind: JobKind;
  ratio: AspectRatio;
  image: string;
  width: number;
  height: number;
  lang?: string;
  /** Preserve the subject when the gallery crops a thumbnail. */
  previewPosition?: string;
}

// Curated, hand-picked examples. They are illustrations of what a prompt can look like,
// not results produced by a visitor's account.
export const EXAMPLES: Example[] = [
  {
    id: "yangon",
    title: "After the rain, Yangon",
    lang: "my",
    prompt:
      "မိုးရွာပြီးစ ရန်ကုန်မြို့လယ် ညလမ်းမ၊ ရေအိုင်များပေါ်တွင် နီယွန်ဆိုင်းဘုတ်မီးရောင်များ ပြန်ဟပ်နေပုံ၊ မိုးကာအင်္ကျီဝတ် စက်ဘီးစီးသူတစ်ဦး ကင်မရာမှ ဝေးရာသို့ နင်းသွားပုံ၊ ရုပ်ရှင်ဆန်သော အလင်းအမှောင်၊ စိမ်းပြာနှင့် ပယင်းရောင်၊ 35mm ဖလင်အသွင်",
    kind: "image",
    ratio: "16:9",
    image: "/gallery/yangon.jpg",
    width: 1280,
    height: 720,
  },
  {
    id: "fisherman",
    previewPosition: "center top",
    title: "Golden hour on Inle",
    prompt:
      "Vertical portrait film still of an elderly fisherman balancing on the stern of a narrow wooden boat on Inle Lake at golden hour, cone-shaped net in hand, soft backlight, mist on the water, 85mm lens, shallow depth of field, warm amber and deep green grade, film grain",
    kind: "image",
    ratio: "9:16",
    image: "/gallery/fisherman.jpg",
    width: 800,
    height: 1422,
  },
  {
    id: "bagan",
    title: "Bagan at first light",
    prompt:
      "Slow aerial push-in over the brick temples of Bagan at dawn, low golden mist drifting between the spires, three hot air balloons far in the distance, warm rim light, anamorphic widescreen, quiet and epic",
    kind: "video",
    ratio: "16:9",
    image: "/gallery/bagan.jpg",
    width: 1280,
    height: 720,
  },
  {
    id: "beetle",
    title: "Jade beetle, macro",
    prompt:
      "Macro photograph of an iridescent jade-green beetle on a wet dark leaf, water droplets acting as tiny lenses, one hard side light against a near-black background, razor-thin depth of field, emerald and lime highlights",
    kind: "image",
    ratio: "1:1",
    image: "/gallery/beetle.jpg",
    width: 900,
    height: 900,
  },
  {
    id: "ballroom",
    previewPosition: "center 35%",
    title: "The drowned ballroom",
    prompt:
      "A flooded abandoned ballroom seen underwater, a crystal chandelier still glowing, a dancer in a flowing red dress suspended mid-turn, shafts of pale light from tall windows, drifting particles, deep teal with one saturated red accent, dreamlike 35mm",
    kind: "image",
    ratio: "9:16",
    image: "/gallery/ballroom.jpg",
    width: 800,
    height: 1422,
  },
  {
    id: "highway",
    title: "Outrunning the storm",
    prompt:
      "Low tracking shot beside a matte black 1970s coupe speeding down an empty desert highway toward a towering wall of dust, late sun cutting through the haze, desaturated ochre and steel blue, heavy motion blur on the asphalt",
    kind: "video",
    ratio: "16:9",
    image: "/gallery/highway.jpg",
    width: 1280,
    height: 720,
  },
];
