import { expect, it, vi } from "vitest";
import { quotaAwareFetch } from "./quota-fetch";

it("limits restricted reads without suppressing writes, auth or later recovery", async () => {
  const origin = "https://example.test";
  const get = origin + "/rest/v1/payments";
  const network = vi.fn(async () => new Response(null, { status: 200 }));
  network.mockResolvedValueOnce(new Response(null, { status: 402 }));
  const request = quotaAwareFetch(origin, network);
  vi.useFakeTimers();
  try {
    expect((await request(get)).status).toBe(402);
    expect((await request(get)).status).toBe(402);
    expect(network).toHaveBeenCalledTimes(1);
    await request(get, { method: "POST" });
    await request(origin + "/auth/v1/user");
    expect(network).toHaveBeenCalledTimes(3);
    vi.advanceTimersByTime(900000);
    expect((await request(get)).status).toBe(200);
    expect(network).toHaveBeenCalledTimes(4);
  } finally {
    vi.useRealTimers();
  }
});
