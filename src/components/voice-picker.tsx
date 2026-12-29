import { useEffect, useRef, useState } from "react";
import { Play, Square, Check } from "lucide-react";

export type VoiceOption = {
  id: string;
  name: string;
  gender: string | null;
  accent: string | null;
  previewUrl: string | null;
};
export function VoicePicker({
  voices,
  value,
  onChange,
  search,
  onSearch,
  admin = false,
  loading = false,
}: {
  voices: VoiceOption[];
  value: string;
  onChange: (id: string) => void;
  search: string;
  onSearch: (text: string) => void;
  admin?: boolean;
  loading?: boolean;
}) {
  const audio = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState("");
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);
  const selected = voices.find((v) => v.id === value);
  const [last, setLast] = useState<VoiceOption>();
  useEffect(() => {
    if (selected) setLast(selected);
  }, [selected]);
  const current = selected ?? (last?.id === value ? last : undefined);
  const label = (v: VoiceOption) =>
    [v.name, v.gender, v.accent, admin ? v.id : null].filter(Boolean).join(" · ");
  function stop() {
    audio.current?.pause();
    audio.current = null;
    setPlaying("");
    setFailed(false);
  }
  useEffect(
    () => () => {
      audio.current?.pause();
      audio.current = null;
    },
    [],
  );
  useEffect(() => {
    stop();
  }, [value, search]);
  async function preview(v: VoiceOption) {
    stop();
    if (playing === v.id || !v.previewUrl) return;
    const player = new Audio(v.previewUrl);
    audio.current = player;
    setPlaying(v.id);
    const fail = () => {
      if (audio.current === player) {
        stop();
        setFailed(true);
      }
    };
    player.onended = () => {
      if (audio.current === player) stop();
    };
    player.onerror = fail;
    try {
      await player.play();
    } catch {
      fail();
    }
  }
  const play = (v: VoiceOption) =>
    v.previewUrl && (
      <button
        type="button"
        className="grid size-10 shrink-0 place-items-center rounded hover:bg-current/10"
        aria-label={`${playing === v.id ? "Stop" : "Preview"} ${v.name}`}
        onClick={() => void preview(v)}
      >
        {playing === v.id ? <Square className="size-4" /> : <Play className="size-4" />}
      </button>
    );
  return (
    <div className="min-w-0 space-y-1 text-sm">
      <div className="flex items-center rounded-md border border-current/15">
        <button
          type="button"
          aria-expanded={open}
          className="min-h-10 min-w-0 flex-1 truncate px-3 text-left"
          onClick={() => {
            stop();
            setOpen(!open);
          }}
        >
          {" "}
          {current
            ? label(current)
            : value
              ? "Selected voice"
              : admin
                ? "Select voice"
                : "Default voice"}{" "}
          ▾
        </button>
        {current && !open && play(current)}
      </div>
      {open && (
        <div className="space-y-1 rounded-md border border-current/15 p-1">
          <input
            aria-label="Search voices"
            type="search"
            maxLength={120}
            className="h-10 w-full rounded bg-transparent px-2 outline-offset-[-2px]"
            placeholder="Search voices"
            value={search}
            onChange={(e) => onSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                stop();
                setOpen(false);
              }
              if (e.key === "Enter") e.preventDefault();
            }}
          />
          <div className="max-h-52 overflow-y-auto" role="group" aria-label="Available voices">
            {loading ? (
              <p role="status" className="p-2 text-xs">
                Loading voices…
              </p>
            ) : voices.length ? (
              voices.map((v) => (
                <div className="flex items-center rounded hover:bg-current/5" key={v.id}>
                  <button
                    type="button"
                    aria-pressed={v.id === value}
                    className="flex min-h-10 min-w-0 flex-1 items-center gap-2 px-2 text-left text-xs [overflow-wrap:anywhere]"
                    onClick={() => {
                      stop();
                      setLast(v);
                      onChange(v.id);
                      setOpen(false);
                      onSearch("");
                    }}
                  >
                    {value === v.id && <Check className="size-3 shrink-0" />}
                    {label(v)}
                  </button>
                  {play(v)}
                </div>
              ))
            ) : (
              <p className="p-2 text-xs">
                {search ? "No matching voices." : "Voice list unavailable."}
              </p>
            )}
          </div>
        </div>
      )}
      {failed && (
        <p role="status" className="text-xs">
          Preview unavailable.
        </p>
      )}
    </div>
  );
}
