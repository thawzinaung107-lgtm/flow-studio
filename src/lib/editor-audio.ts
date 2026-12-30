import { z } from "zod";

export const spokenLanguage = z.enum(["", "my", "en", "th", "zh", "ja", "ko", "vi", "id"]);
export type SpokenLanguage = z.infer<typeof spokenLanguage>;
export const voiceSettingsSchema = z.strictObject({
  stability: z.literal([0, 0.5, 1]).optional(),
  speed: z.number().min(0.85).max(1.15).optional(),
});
export type VoiceSettings = z.infer<typeof voiceSettingsSchema>;
export const voiceFields = {
  voiceId: z.string().trim().min(1).max(200).optional(),
  languageCode: spokenLanguage.optional(),
  voiceSettings: voiceSettingsSchema.optional(),
  conceptLanguage: z.enum(["my", "en"]).optional(),
  followConcept: z.boolean().optional(),
};
export const voiceoverSchema = z.object({
  projectId: z.string().uuid(),
  script: z.string().trim().min(1).max(20000),
  ...voiceFields,
});

const musicOptions = z.object({
  mode: z.enum(["simple", "custom"]).optional(),
  title: z.string().trim().max(80).optional(),
  tags: z.string().trim().max(1000).optional(),
  negativeTags: z.string().trim().max(1000).optional(),
  lyrics: z.string().trim().max(5000).optional(),
});
export type MusicOptions = z.infer<typeof musicOptions>;
export function musicSettings(instrumental: boolean, options: MusicOptions): MusicOptions {
  const { mode = "simple", title, tags, negativeTags, lyrics } = options;
  if (mode === "simple") return { mode };
  return {
    mode,
    ...(title && { title }),
    ...(tags && { tags }),
    ...(negativeTags && { negativeTags }),
    ...(!instrumental && lyrics && { lyrics }),
  };
}
export const bgmSchema = musicOptions
  .extend({
    projectId: z.string().uuid(),
    prompt: z.string().trim().min(1).max(3000),
    instrumental: z.boolean().optional(),
  })
  .refine((x) => x.lyrics === undefined || (x.mode === "custom" && x.instrumental === false));

// Only these user-editable fields may round-trip through project metadata.
export const audioFields = {
  ...voiceFields,
  musicSettings: musicOptions.optional(),
  instrumental: z.boolean().optional(),
};
export const audioPreferences = z.object(audioFields).transform((prefs) => ({
  ...prefs,
  ...(prefs.musicSettings && {
    musicSettings: musicSettings(prefs.instrumental ?? true, prefs.musicSettings),
  }),
}));
export type AudioPreferences = z.infer<typeof audioPreferences>;
