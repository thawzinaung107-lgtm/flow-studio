import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { BeatCard } from "@/components/editor/beat-card";

afterEach(cleanup);

const scene = {
  start: 0,
  end: 2,
  narration: "Hello",
  visualPrompt: "Sky",
  motion: "",
  onScreenText: "",
};

function renderCard(status: string) {
  return render(
    <BeatCard
      index={0}
      scene={scene}
      item={{
        index: 0,
        jobId: "job-0",
        status,
        kind: "image",
        createdAt: new Date("2026-01-01T00:00:00.000Z").toISOString(),
        updatedAt: new Date("2026-01-01T00:00:00.000Z").toISOString(),
        previewUrl: null,
        previewType: null,
      }}
      assets={[]}
      locked
      canPolish={false}
      onChange={() => {}}
      onPolish={() => {}}
      credits={undefined}
      onRegenerate={() => {}}
      nowMs={Date.parse("2026-01-01T00:00:00.000Z")}
    />,
  );
}

it("shows a percentage badge and accessible progress bar for an active scene", () => {
  renderCard("running");
  expect(screen.getByText("Loading · 30%")).toBeInTheDocument();
  expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "30");
});

it("does not show a progress bar for refunded or canceled scenes", () => {
  const { rerender } = renderCard("failed");
  expect(screen.getByText("Refunded")).toBeInTheDocument();
  expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
  rerender(
    <BeatCard
      index={0}
      scene={scene}
      item={{
        index: 0,
        jobId: "job-0",
        status: "canceled",
        kind: "image",
        createdAt: null,
        updatedAt: null,
        previewUrl: null,
        previewType: null,
      }}
      assets={[]}
      locked
      canPolish={false}
      onChange={() => {}}
      onPolish={() => {}}
      credits={undefined}
      onRegenerate={() => {}}
    />,
  );
  expect(screen.getByText("Canceled")).toBeInTheDocument();
  expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
});
