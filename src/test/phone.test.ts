import { describe, expect, it } from "vitest";
import { normalizePhone } from "@/lib/phone";

describe("normalizePhone", () => {
  it("normalises Myanmar numbers to +95 form", () => {
    expect(normalizePhone("09 123 456 789")).toBe("+959123456789");
    expect(normalizePhone("+959123456789")).toBe("+959123456789");
    expect(normalizePhone("959123456789")).toBe("+959123456789");
  });
  it("rejects things that are not phone numbers", () => {
    expect(normalizePhone("hello")).toBeNull();
    expect(normalizePhone("123")).toBeNull();
    expect(normalizePhone("")).toBeNull();
  });
});
