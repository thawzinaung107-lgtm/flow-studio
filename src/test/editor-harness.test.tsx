import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { StageSetup } from "@/components/editor/stage-setup";
import { StudioTopBar } from "@/components/editor/studio-top-bar";

describe("Core Harness studio", () => {
  it("keeps the four stage stepper navigable", () => {
    const onStage = vi.fn();
    render(
      <StudioTopBar
        stage="setup"
        onStage={onStage}
        onProjects={vi.fn()}
        onAssets={vi.fn()}
        onNext={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /Produce/ }));
    expect(onStage).toHaveBeenCalledWith("produce");
    expect(screen.getByRole("button", { name: /Setup/ })).toHaveAttribute("aria-current", "step");
  });

  it("omits voiceover and music cards when either track is off", () => {
    const { rerender } = render(
      <StageSetup
        voiceoverMode="off"
        bgmMode="ai"
        onVoiceover={vi.fn()}
        onBgm={vi.fn()}
        onPlan={vi.fn()}
        onNext={vi.fn()}
      />,
    );
    expect(screen.queryByText("Voiceover")).not.toBeInTheDocument();
    expect(screen.getByText("Background Music")).toBeInTheDocument();
    rerender(
      <StageSetup
        voiceoverMode="ai"
        bgmMode="off"
        onVoiceover={vi.fn()}
        onBgm={vi.fn()}
        onPlan={vi.fn()}
        onNext={vi.fn()}
      />,
    );
    expect(screen.getByText("Voiceover")).toBeInTheDocument();
    expect(screen.queryByText("Background Music")).not.toBeInTheDocument();
  });

  it("does not expose provider implementation names in the harness UI", () => {
    render(
      <StageSetup
        voiceoverMode="ai"
        bgmMode="ai"
        onVoiceover={vi.fn()}
        onBgm={vi.fn()}
        onPlan={vi.fn()}
        onNext={vi.fn()}
      />,
    );
    const spoken = screen.getByRole("combobox", { name: "Spoken Language" });
    expect([...spoken.querySelectorAll("option")].map((o) => [o.value, o.textContent])).toEqual([
      ["", "Auto"],
      ["my", "Burmese"],
      ["en", "English"],
      ["th", "Thai"],
      ["zh", "Chinese"],
      ["ja", "Japanese"],
      ["ko", "Korean"],
      ["vi", "Vietnamese"],
      ["id", "Indonesian"],
    ]);
    expect(spoken).toHaveValue("en");
    fireEvent.change(screen.getByLabelText("Language"), { target: { value: "my" } });
    expect(spoken).toHaveValue("my");
    fireEvent.change(spoken, { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("Language"), { target: { value: "en" } });
    expect(spoken).toHaveValue("");
    expect(screen.getByText("Voice tuning").closest("details")).not.toHaveAttribute("open");
    fireEvent.click(screen.getByText("Voice tuning"));
    expect(screen.getByLabelText("Stability")).toHaveValue("0.5");
    expect(screen.getByLabelText("Speed")).toHaveValue("1");
    expect(screen.getByLabelText("BGM mood prompt")).toHaveAttribute("maxlength", "3000");
    expect(screen.getByLabelText("BGM volume")).toHaveAttribute("min", "-36");
    expect(screen.getByLabelText("BGM volume")).toHaveAttribute("max", "0");
    for (const mood of [
      "Cinematic",
      "Lofi Chill",
      "Warm Acoustic",
      "Upbeat Tech",
      "Dramatic Suspense",
    ]) {
      fireEvent.click(screen.getByText(mood));
      expect(screen.getByLabelText("BGM mood prompt")).toHaveValue(mood);
    }
    fireEvent.click(screen.getByText("Custom"));
    expect(screen.queryByLabelText("Lyrics")).not.toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("Instrumental"));
    expect(screen.getByLabelText("Lyrics")).toHaveAttribute("maxlength", "5000");
    expect(document.body.textContent).not.toMatch(/Vibi|ElevenLabs|MySandbox|Suno|TopAPI/i);
    fireEvent.click(screen.getByText("Simple"));
    expect(screen.queryByLabelText("Lyrics")).not.toBeInTheDocument();
    expect(screen.getByLabelText("BGM mood prompt")).toHaveValue("Dramatic Suspense");
    expect(document.body.textContent).not.toMatch(/Vibi|ElevenLabs|MySandbox|Suno|TopAPI/i);
  });
});
