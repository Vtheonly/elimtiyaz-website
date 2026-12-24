// One browser client, one Supabase project. Never cache a response body.
// Avoid repeating REST reads while the project is refusing service.
export function quotaAwareFetch(origin: string, network: typeof fetch): typeof fetch {
  let resumeAt = 0;
  return async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input), origin);
    const method = init?.method ?? (input instanceof Request ? input.method : "GET");
    const read = url.origin === origin && url.pathname.startsWith("/rest/v1/") && method === "GET";
    if (read && Date.now() < resumeAt) {
      return Response.json({ code: "402", message: "Service temporarily restricted" }, { status: 402 });
    }
    const response = await network(input, init);
    if (read && response.status === 402) resumeAt = Date.now() + 15 * 60_000;
    return response;
  };
}
