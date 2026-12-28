export type Instance = Readonly<{ origin: string; instance: string }>;

// The trusted publisher supplies the reference. Never adopt an ID from the network.
export async function probe(setup: Instance, request = fetch) {
  try {
    const reply = await request(setup.origin + "/instance", {
      cache: "no-store", credentials: "omit", redirect: "error", signal: AbortSignal.timeout(5000),
    });
    if (reply.status === 200 && reply.headers.get("content-type")?.split(";")[0] === "text/plain") {
      const id = await reply.text();
      if (/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id))
        return id === setup.instance ? "Instance reachable" : "Unexpected instance";
    }
  } catch {
    // Transport failures and interrupted responses both leave the instance unconfirmed.
  }
  return "Service unavailable";
}
