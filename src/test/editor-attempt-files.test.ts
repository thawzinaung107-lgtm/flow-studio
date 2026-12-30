import { expect, it, vi } from "vitest";
import { projectFile, type Project } from "@/lib/server/editor-project.server";
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: {} }));
const base = "owner/editor/project/";
it.each(["voice-over", "bgm"] as const)("accepts legacy and UUID %s assets only", (name) => {
  for (const filename of [`${name}.mp3`, `${name}-12345678-abcd-4abc-8abc-123456789abc.mp3`]) {
    const p = {
      user_id: "owner",
      id: "project",
      audio_path: base + filename,
      bgm_path: base + filename,
    } as Project;
    expect(projectFile(p, name)).toBe(base + filename);
  }
  for (const filename of [
    `${name}-junk.mp3`,
    `${name}-12345678-abcd-4abc-8abc-123456789abc.mp3/evil`,
    `${name}.txt`,
    `../${name}.mp3`,
  ]) {
    const p = {
      user_id: "owner",
      id: "project",
      audio_path: base + filename,
      bgm_path: base + filename,
    } as Project;
    expect(() => projectFile(p, name)).toThrow("Invalid project file");
  }
});
