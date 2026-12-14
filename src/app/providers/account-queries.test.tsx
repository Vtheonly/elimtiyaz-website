import { renderHook } from "@testing-library/react";
import { useQueryClient } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import { AccountQueries } from "./index";

const auth = vi.hoisted(() => ({
  state: "active", user: { id: "a", tenant_id: "one" }, parent: { id: "family" },
}));
vi.mock("./auth-provider", () => ({ useAuth: () => auth }));

it("isolates the same calendar key between accounts, tenants, families and guests", () => {
  const { result, rerender } = renderHook(() => useQueryClient(), { wrapper: AccountQueries });
  for (const change of [
    () => { auth.user.id = "b"; },
    () => { auth.user.tenant_id = "two"; },
    () => { auth.parent.id = "other"; },
    () => { auth.state = "unauthenticated"; },
  ]) {
    const key = ["calendar-events"];
    result.current.setQueryData(key, "private");
    rerender();
    expect(result.current.getQueryData(key)).toBe("private");
    change();
    rerender();
    expect(result.current.getQueryData(key)).toBeUndefined();
  }
});
