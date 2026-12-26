import { expect, it, vi } from "vitest";
import { savePoster } from "@/lib/server/thumbnail.server";
import { thumbnailPath } from "@/lib/thumbnails";

it("keeps thumbnails private and distinct from provider test listings", () => {
  expect(thumbnailPath("first/job.png")).toBe("first/thumbs/job.png.jpg");
  expect(thumbnailPath("first/job.jpg")).toBe("first/thumbs/job.jpg.jpg");
  expect(thumbnailPath("first/job.mp4")).toBe("first/thumbs/job.mp4.jpg");
  expect(thumbnailPath("second/smoke-tests/run/a.webm")).toBe("second/thumbs/t/run/a.webm.jpg");
});
it("does not upload invalid input or fail the original job", async () => {
  const send = vi.fn();
  expect(await savePoster("owner/job.mp4", new Uint8Array([0, 1]), send)).toBe(0);
  expect(send).not.toHaveBeenCalled();
});
