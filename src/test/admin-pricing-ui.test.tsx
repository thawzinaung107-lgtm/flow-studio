import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_VIDEO_RATES } from "@/lib/catalog";

const state = vi.hoisted(() => ({
  busy: false,
  outcome: "idle" as "idle" | "saved" | "failed",
  save: vi.fn(),
}));
vi.mock("@/components/ui/switch", () => ({
  Switch: (props: {
    "aria-label": string;
    checked: boolean;
    disabled?: boolean;
    onCheckedChange: (v: boolean) => void;
  }) => (
    <button
      type="button"
      aria-label={props["aria-label"]}
      aria-pressed={props.checked}
      disabled={props.disabled}
      onClick={() => props.onCheckedChange(!props.checked)}
    />
  ),
}));
vi.mock("@/components/ui/button", () => ({
  Button: ({
    children,
    ...props
  }: React.ButtonHTMLAttributes<HTMLButtonElement> & { children: React.ReactNode }) => (
    <button {...props}>{children}</button>
  ),
}));
import { AdminPricingRateFields } from "@/routes/_authenticated/admin";
afterEach(() => {
  cleanup();
  state.busy = false;
  state.outcome = "idle";
  state.save.mockReset();
});

describe("admin per-second price controls", () => {
  it("associates invalid rate guidance with the field and blocks saving", () => {
    render(
      <AdminPricingRateFields
        label="Omni Flash"
        rates={DEFAULT_VIDEO_RATES}
        extend={false}
        active
        busy={false}
        saving={false}
        saved={false}
        failed={false}
        onSave={state.save}
      />,
    );
    const field = screen.getByRole("spinbutton", { name: /Omni Flash: 360p · first 10s/ });
    fireEvent.change(field, { target: { value: "1.5" } });
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByText(/whole number from 1 to 10,000/)).toHaveAttribute(
      "id",
      field.getAttribute("aria-describedby"),
    );
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    expect(state.save).not.toHaveBeenCalled();
  });
  it("shows saving, success, and failure states and omits extra tiers for Extend", () => {
    const props = {
      label: "Omni Extend",
      rates: DEFAULT_VIDEO_RATES,
      extend: true,
      active: true,
      onSave: state.save,
    };
    const { rerender } = render(
      <AdminPricingRateFields {...props} busy saving saved={false} failed={false} />,
    );
    expect(screen.getByText("Saving rates…")).toBeInTheDocument();
    expect(screen.queryByRole("spinbutton", { name: /after 10s/ })).not.toBeInTheDocument();
    rerender(
      <AdminPricingRateFields {...props} busy={false} saving={false} saved failed={false} />,
    );
    expect(screen.getByText("Rates saved.")).toBeInTheDocument();
    rerender(
      <AdminPricingRateFields {...props} busy={false} saving={false} saved={false} failed />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent(/previous rates are unchanged/);
  });
});
