import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { WorkbenchHealthBar } from "@/components/editor/workbench-health-bar";

afterEach(cleanup);

it("separates canceled and ungenerated beats from active and refunded jobs", () => {
  render(
    <WorkbenchHealthBar
      title="Film"
      ready={1}
      total={6}
      refunded={1}
      canceled={1}
      loading={1}
      locked
      onRender={() => {}}
    />,
  );
  expect(
    screen.getByText("1 loading · 1 refunded · 1 canceled · 2 not generated"),
  ).toBeInTheDocument();
});

it("explains the render gate and unlocks when all scenes are ready", () => {
  const onRender = vi.fn();
  const view = render(
    <WorkbenchHealthBar
      title="Film"
      ready={1}
      total={2}
      refunded={0}
      locked={false}
      onRender={onRender}
    />,
  );
  expect(screen.getByText("50% · 1/2 ready")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Compose / Render" })).toBeDisabled();
  expect(screen.getByText("Generate all scenes before rendering.")).toBeInTheDocument();
  view.rerender(
    <WorkbenchHealthBar
      title="Film"
      ready={2}
      total={2}
      refunded={0}
      locked={false}
      onRender={onRender}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Compose / Render" }));
  expect(onRender).toHaveBeenCalledOnce();
});

it("keeps rendering locked while another action is active", () => {
  render(
    <WorkbenchHealthBar title="Film" ready={2} total={2} refunded={0} locked onRender={() => {}} />,
  );
  expect(screen.getByRole("button", { name: "Compose / Render" })).toBeDisabled();
  expect(
    screen.getByText("Finish the current action and save changes to render."),
  ).toBeInTheDocument();
});

it("shows the exact ready percentage and project progress while analyzing", () => {
  render(
    <WorkbenchHealthBar
      title="Film"
      ready={3}
      total={5}
      refunded={0}
      loading={2}
      locked
      status="analyzing"
      createdAt={new Date(Date.now() - 25_000).toISOString()}
      onRender={() => {}}
    />,
  );
  expect(screen.getByText("60% · 3/5 ready")).toBeInTheDocument();
  expect(screen.getByRole("progressbar", { name: "Scenes ready" })).toHaveAttribute(
    "aria-valuenow",
    "60",
  );
  expect(screen.getByRole("progressbar", { name: "Analyzing audio" })).toHaveAttribute(
    "aria-valuenow",
    "71",
  );
});
