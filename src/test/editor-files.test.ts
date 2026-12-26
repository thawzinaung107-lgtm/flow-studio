import { expect, it, vi } from "vitest";
import { projectFile, projectReferences, type Project } from "@/lib/server/editor-project.server";

vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: {} }));

it("only previews references and signs worker inputs inside this project", () => {
  const p = {
    user_id: "owner",
    id: "p",
    audio_path: "owner/editor/p/voice-over.mp3",
    logo_path: "owner/editor/other/logo.png",
    reference_paths: [
      "owner/editor/p/reference-1.jpg",
      "owner/editor/other/reference-2.jpg",
      "someone/editor/p/reference-3.png",
      "owner/editor/p/../reference-4.webp",
    ],
  } as Project;
  expect(projectFile(p, "voice-over")).toBe(p.audio_path);
  expect(() => projectFile(p, "logo")).toThrow();
  expect(projectReferences(p)).toEqual(["owner/editor/p/reference-1.jpg"]);
});
