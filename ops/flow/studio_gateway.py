"""Scene Flow's scoped API. Only inline input images, never client-provided URLs."""
import asyncio
import base64
import hmac
import json
import os
import re
import tempfile
from datetime import datetime, timezone, timedelta
from pathlib import Path
from fastapi import Request
from fastapi.responses import JSONResponse
from .services.generation_handler import _VIDEO_MEDIA_ORIGINS

KEY = Path.home() / ".config/scene-flow/fpi02.key"
SOURCES = Path.home() / ".local/share/scene-flow/sources"
VEO, OMNI, EXTEND = "veo-3.1-lite", "omni-1.2-flash", "omni-1.2-flash-extend"
IMAGES = ("nano-banana-3", "gemini-3.1-flash-image", "gemini-3.1-flash-lite-image",
          "gemini-3.0-pro-image", "gemini-3.1-flash-image-thinking-low", "gemini-3.1-flash-image-thinking-high")
MODELS = (VEO, OMNI, EXTEND, *IMAGES)
UUID = re.compile(r"[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}")
HEADERS = {"Cache-Control": "no-store"}


def fail(code):
    return JSONResponse({"error": {"message": "Generation unavailable", "code": "fpi_unavailable"}},
                        status_code=code, headers=HEADERS)


def authorized(req):
    try:
        key = KEY.read_text().strip()
        return len(key) == 64 and not req.url.query and hmac.compare_digest(
            req.headers.get("authorization", "").encode(), ("Bearer " + key).encode())
    except OSError:
        return False


def ready(t, now, image=False):
    expiry = t.at_expires
    if not (t.is_active and (t.image_enabled if image else t.video_enabled) and
            t.at and expiry and t.last_st_refresh_result == "success"):
        return False
    if expiry.tzinfo is None:
        expiry = expiry.replace(tzinfo=timezone.utc)
    return expiry > now + timedelta(seconds=120)


def require(ok):
    if not ok:
        raise ValueError("invalid input")


def parse(body, model):
    controls = body.get("scene", {})
    require(isinstance(controls, dict) and set(controls) <= {"mode", "seconds", "size", "ratio", "job", "source"})
    parts = body["contents"][0]["parts"]
    text = parts[0]["text"]
    require(isinstance(text, str) and text.strip() and len(text) <= 4000)
    require(body == {"contents": [{"parts": parts}], **({"scene": controls} if "scene" in body else {})})
    require(isinstance(parts, list) and len(parts) <= 4 and parts[0] == {"text": text})
    mode = controls.get("mode", "text")
    count = len(parts)-1
    require(count in {"text": (0,), "reference": (1,2,3), "startFrame": (1,), "startAndEnd": (2,)}[mode])
    ratio = controls.get("ratio", "16:9")
    seconds = controls.get("seconds", 8)
    size = controls.get("size", "720p")
    require(type(seconds) is int)
    job, source = controls.get("job"), controls.get("source")
    if job is not None:
        require(UUID.fullmatch(job))
    require(source is None if model != EXTEND else UUID.fullmatch(source))
    orientation = "portrait" if ratio == "9:16" else "landscape"
    if model in IMAGES:
        require(ratio in ("16:9", "9:16", "4:3", "1:1") and not count)
        require("seconds" not in controls and "size" not in controls)
        variant = model
    else:
        require(ratio in ("9:16", "16:9"))
        if model == VEO:
            require(size == "720p")
            require(seconds in ((8,) if mode == "reference" else (4,6) if count else (4,6,8)))
            family = "-r2v" if mode == "reference" else "-i2v" if count else ""
            variant = f"{model}{family}-{seconds}s-{orientation}"
        else:
            require(mode in ("text", "reference") and (model == OMNI or count == 0))
            require(size in ("360p", "720p") and 3 <= seconds <= (15 if model == OMNI else 10))
            variant = f"{model}-{seconds}s-{orientation}" + ("-360p" if size == "360p" else "")
    images = []
    for part in parts[1:]:
        inline = part["inlineData"]
        require(set(part) == {"inlineData"} and set(inline) == {"mimeType", "data"})
        image = base64.b64decode(inline["data"], validate=True)
        require(0 < len(image) <= 8388608)
        require((inline["mimeType"] == "image/png" and image.startswith(b"\x89PNG\r\n\x1a\n")) or
                (inline["mimeType"] == "image/jpeg" and image.startswith(b"\xff\xd8\xff")) or
                (inline["mimeType"] == "image/webp" and image[:4] == b"RIFF" and image[8:12] == b"WEBP"))
        images.append(image)
    return variant, text, images, ratio, job, source


async def clip(routes, variant, text, images, ratio, job, source):
    media_id = None
    if source:
        try:
            prior = json.loads((SOURCES/source).read_text())
            if prior["ratio"] != ratio:
                return fail(422)
            media_id = prior["id"]
            _VIDEO_MEDIA_ORIGINS[media_id] = tuple(prior["origin"])
        except (OSError, KeyError, ValueError):
            return fail(422)

    # The final streaming chunk retains the opaque upstream ID needed by Extend.
    output = ""
    async for chunk in routes._ensure_generation_handler().handle_generation(
            model=variant, prompt=text, images=images or None, stream=True,
            video_media_id=media_id,
            base_url_override=os.environ.get("STUDIO_GATEWAY_BASE_URL", "https://flow2.uiuiufs.site")):
        raw = chunk.removeprefix("data:").strip()
        if raw in ("", "[DONE]"):
            continue
        result = json.loads(raw)
        if "error" in result:
            code = routes._get_error_status_code(result)
            return fail(422 if code in (400, 403, 422) else 502)
        for choice in result.get("choices", []):
            output += choice.get("delta", {}).get("content") or ""
    links = routes.HTML_VIDEO_RE.findall(output)
    if not links or not links[0].startswith("https://"):
        return fail(502)
    found = re.search(r"""data-media-id=['"]([^'"]+)""", output)
    if job and variant.startswith(OMNI) and found and found[1] in _VIDEO_MEDIA_ORIGINS:
        SOURCES.mkdir(mode=0o700, parents=True, exist_ok=True)
        tmp_path = None
        try:
            fd, tmp_name = tempfile.mkstemp(dir=SOURCES, prefix=f".{job}.", suffix=".tmp")
            tmp_path = Path(tmp_name)
            os.fchmod(fd, 0o600)
            with os.fdopen(fd, "w") as f:
                json.dump({"id":found[1], "origin":_VIDEO_MEDIA_ORIGINS[found[1]], "ratio":ratio}, f)
                f.flush()
                os.fsync(f.fileno())
            os.replace(tmp_path, SOURCES / job)
            tmp_path = None
        finally:
            if tmp_path is not None:
                try:
                    tmp_path.unlink()
                except FileNotFoundError:
                    pass
    return JSONResponse({"candidates":[{"content":{"parts":routes._build_video_parts_from_uri(links[0])}}]},
                        headers=HEADERS)


def install(app, routes, manager):
    busy = asyncio.Lock()

    async def available():
        now = datetime.now(timezone.utc)
        tokens = await manager.get_all_tokens()
        live = {m["id"] for m in routes._get_openai_model_catalog()}
        return [m for m in MODELS if (m in live or ("-thinking-" in m and "nano-banana-3" in live))
                and any(ready(t, now, m in IMAGES) for t in tokens)]

    @app.get("/studio/v1/models", include_in_schema=False)
    async def models(request: Request):
        if not authorized(request):
            return fail(401)
        ids = await available()
        if not ids:
            return fail(503)
        return JSONResponse({"object":"list", "data":[{"id":m,"object":"model"} for m in ids]}, headers=HEADERS)

    @app.post("/studio/v1beta/models/{model}:generateContent", include_in_schema=False)
    async def generate(model: str, request: Request):
        if not authorized(request):
            return fail(401)
        if model not in MODELS:
            return fail(403)
        if not request.headers.get("content-length", "").isdigit() or int(request.headers["content-length"]) > 34000000:
            return fail(413)
        try:
            variant, text, images, ratio, job, source = parse(await request.json(), model)
            if model not in IMAGES:
                require(variant in routes.MODEL_CONFIG)
        except (KeyError, TypeError, IndexError, ValueError, AttributeError):
            return fail(400)
        if model not in await available() or busy.locked():
            return fail(429)
        async with busy:
            try:
                if model not in IMAGES:
                    return await clip(routes, variant, text, images, ratio, job, source)
                cfg = {"imageConfig": {"aspectRatio":ratio}}
                if "-thinking-" in model:
                    cfg["thinkingConfig"] = {"thinkingLevel":model.rsplit("-",1)[1]}
                    variant = "nano-banana-3"
                payload = routes.GeminiGenerateContentRequest(
                    contents=[{"parts":[{"text":text}]}], generationConfig=cfg)
                response = await routes.generate_content(variant, payload, request, api_key="studio")
                if response.status_code != 200:
                    return fail(422 if response.status_code in (400,403,422) else 502)
                response.headers["Cache-Control"] = "no-store"
                return response
            except Exception:
                return fail(502)
