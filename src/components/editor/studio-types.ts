import type { EditorAsset, Storyboard } from "@/lib/editor-storyboard";
import type { RenderProgress } from "@/lib/render-progress";
import type { MusicOptions, SpokenLanguage, VoiceSettings } from "@/lib/editor-audio";

export interface VoiceDraft {
  voiceId: string;
  // null follows the concept; an empty string explicitly requests auto-detection.
  spokenLanguage: SpokenLanguage | null;
  voiceSettings: Required<VoiceSettings>;
}
export interface MusicDraft {
  mode: NonNullable<MusicOptions["mode"]>;
  prompt: string;
  title: string;
  tags: string;
  negativeTags: string;
  lyrics: string;
  instrumental: boolean;
}

export type HarnessMode = "ai" | "upload" | "off";
export type Stage = "setup" | "storyboard" | "produce" | "export";
export interface StudioSceneItem {
  status?: string | null;
  kind?: "image" | "video" | null;
  clipUrl?: string | null;
  previewUrl?: string | null;
  previewType?: "image" | "video" | null;
}
export interface HarnessProject {
  style?: string;
  id: string;
  title: string;
  status: string;
  harnessStage?: Stage | "done" | "failed";
  voiceoverMode: HarnessMode;
  bgmMode: HarnessMode;
  bgmVolumeDb?: number;
  bgmPrompt?: string | null;
  topicPrompt?: string | null;
  aspectRatio: string;
  brandColor?: string | null;
  audioSeconds?: number | null;
  audioPath?: string | null;
  bgmPath?: string | null;
  storyboard?: Storyboard | null;
  assets?: EditorAsset[];
  scriptDraft?: string | null;
  sceneItems?: StudioSceneItem[];
  scenes?: {
    done?: number;
    active?: number;
    failed?: number;
    render?: { value: RenderProgress } | null;
  } | null;
  outputUrl?: string | null;
  revision?: string;
  renderProgress?: RenderProgress | null;
  downloadUrl?: string | null;
  llm?: {
    configured?: boolean;
    capabilities?: { extractAssets?: boolean; polishPrompt?: boolean };
  };
}

export interface StudioModelQuote {
  modelKey: string;
  label: string;
  perScene: number;
  credits: number;
  free?: number;
  singleCredits?: number;
}
export interface StudioModeQuote {
  credits: number;
  count?: number;
  perScene?: number;
  free?: number;
  singleCredits?: number;
  modelKey?: string;
  label?: string;
  models?: StudioModelQuote[];
}
export type StudioQuote = Record<"image" | "video", StudioModeQuote | null>;
