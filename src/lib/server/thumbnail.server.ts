import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { sniffMime, validateBytes } from "./media.server";
import { thumbnailPath } from "../thumbnails";

const run = promisify(execFile);

// Seekable input also handles MP4 files whose index is at the end. Never pass a URL,
// storage credentials or user-provided filenames to the decoder.
export async function renderThumbnail(bytes: Uint8Array): Promise<Buffer> {
  const source = validateBytes(bytes, sniffMime(bytes)?.startsWith("image/") ? "image" : "video");
  if (!source.ok) throw new Error("Invalid thumbnail source");
  const format = (
    {
      "image/png": "png_pipe",
      "image/jpeg": "jpeg_pipe",
      "image/webp": "webp_pipe",
      "video/mp4": "mov",
      "video/webm": "matroska",
    } as Record<string, string>
  )[source.mime];
  if (!format) throw new Error("Unsupported thumbnail format");
  const bundled = resolve(".output/tools/ffmpeg");
  const dir = await mkdtemp(join(tmpdir(), "scene-frame-"));
  try {
    const input = join(dir, "input");
    await writeFile(input, bytes, { mode: 0o600 });
    const { stdout } = await run(
      existsSync(bundled) ? bundled : "ffmpeg",
      [
        "-nostdin",
        "-v",
        "error",
        "-protocol_whitelist",
        "file",
        "-threads",
        "1",
        "-max_pixels",
        "16777216",
        "-f",
        format,
        "-i",
        input,
        "-map",
        "0:v:0",
        "-an",
        "-sn",
        "-dn",
        "-frames:v",
        "1",
        "-filter_threads",
        "1",
        "-vf",
        "scale=480:480:force_original_aspect_ratio=decrease",
        "-threads",
        "1",
        "-q:v",
        "5",
        "-c:v",
        "mjpeg",
        "-f",
        "image2pipe",
        "pipe:1",
      ],
      {
        cwd: dir,
        encoding: "buffer",
        env: { PATH: process.env["PATH"] },
        timeout: 10000,
        killSignal: "SIGKILL",
        maxBuffer: 1024 * 1024,
      },
    );
    if (sniffMime(stdout) !== "image/jpeg") throw new Error("Invalid thumbnail");
    return stdout;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

type Upload = (key: string, data: Uint8Array, type: string) => Promise<boolean>;

// An optional poster must never cause a successful generation to be retried or refunded.
export async function savePoster(path: string, bytes: Uint8Array, upload: Upload): Promise<number> {
  try {
    const jpg = await renderThumbnail(bytes);
    return (await upload(thumbnailPath(path), jpg, "image/jpeg")) ? jpg.length : 0;
  } catch {
    return 0;
  }
}
