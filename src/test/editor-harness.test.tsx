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
    const text = document.body.textContent ?? "";
    expect(text).not.toMatch(/Vibi|MySandbox|Suno|TopAPI/i);
  });
});
