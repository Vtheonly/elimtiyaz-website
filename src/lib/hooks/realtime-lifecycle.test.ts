import { renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useRealtimeInvalidation } from "./use-realtime";

const state = vi.hoisted(() => ({
  user: { id: "first" },
  client: { invalidateQueries: vi.fn() },
  removeChannel: vi.fn(),
  subscriptions: new Map<string, () => void>(),
}));
vi.mock("@/app/providers/auth-provider", () => ({ useAuth: () => state }));
vi.mock("@tanstack/react-query", () => ({ useQueryClient: () => state.client }));
vi.mock("@/lib/supabase/client", () => ({
  supabase: {
    removeChannel: state.removeChannel,
    channel: (name: string) => ({
      on(_event: string, _filter: unknown, callback: () => void) {
        state.subscriptions.set(name, callback);
        return this;
      },
      subscribe() {},
    }),
  },
}));

it("isolates simultaneous subscriptions and ignores late callbacks after account changes", () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(42);
  const hook = renderHook((key: string) => {
    useRealtimeInvalidation("chat_messages", [[key]]);
    useRealtimeInvalidation("chat_messages", [["unread"]]);
  }, { initialProps: "old" });
  try {
    expect(state.subscriptions.size).toBe(2);
    const old = [...state.subscriptions.values()];
    state.user = { id: "second" };
    hook.rerender("new");
    expect(state.removeChannel).toHaveBeenCalledTimes(2);
    old.forEach(callback => callback());
    expect(state.client.invalidateQueries).not.toHaveBeenCalled();
    hook.rerender("latest");
    expect(state.subscriptions.size).toBe(4);
    vi.useFakeTimers();
    const deliver = [...state.subscriptions.values()][2];
    for (let i = 0; i < 500; i++) deliver();
    expect(state.client.invalidateQueries).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1000);
    expect(state.client.invalidateQueries).toHaveBeenCalledTimes(2);
    deliver();
    expect(state.client.invalidateQueries).toHaveBeenCalledWith({ queryKey: ["latest"] });
  } finally {
    hook.unmount();
    vi.advanceTimersByTime(2000);
    vi.useRealTimers();
    clock.mockRestore();
  }
  state.subscriptions.forEach(callback => callback());
  expect(state.client.invalidateQueries).toHaveBeenCalledTimes(2);
});
