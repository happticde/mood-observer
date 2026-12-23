// One instance per open page and selected service. Only the account ID leaves this closure.
export function createSession(origin: string) {
  const service = new URL(origin);
  if (service.protocol !== "https:" || service.origin !== origin)
    throw new Error("Select an HTTPS origin without credentials, path, query or fragment");

  let session: { handle: string; locked: boolean } | undefined;
  let pending = false;
  async function request(path: "/login" | "/session" | "/logout", body?: string): Promise<string | null> {
    if (pending) throw new Error("A session request is already in progress");
    pending = true;
    try {
      const headers = new Headers();
      if (session) headers.set("Authorization", "Bearer " + session.handle);
      if (body) headers.set("Content-Type", "application/json");
      // On a failed switch or logout, retain the handle only for rotation or revocation.
      if (session && path !== "/session") session.locked = true;
      const response = await fetch(service.origin + path, {
        method: path === "/session" ? "GET" : "POST", headers, body,
        credentials: "omit", redirect: "error", cache: "no-store", referrerPolicy: "no-referrer",
      });
      if ((path !== "/login" && response.status === 401) || (path === "/logout" && response.status === 204)) {
        session = undefined;
        return null;
      }
      if (response.status !== 200 || path === "/logout") throw new Error("Session request failed");
      // A JSON parser error can include an excerpt of the response.
      const data: unknown = await response.json().catch(() => null);
      if (data && typeof data === "object" && Object.keys(data).length === 1) {
        if (path === "/login" && "handle" in data && typeof data.handle === "string" &&
            /^[a-f0-9]{64}$/.test(data.handle)) {
          session = { handle: data.handle, locked: false };
          return null;
        }
        if (path === "/session" && "accountId" in data && typeof data.accountId === "string" &&
            /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(data.accountId))
          return data.accountId;
      }
      throw new Error("Invalid session response");
    } finally {
      pending = false;
    }
  }

  return {
    async login(username: string, password: string): Promise<void> {
      await request("/login", JSON.stringify({ username, password }));
    },
    async account(): Promise<string | null> {
      return session && !session.locked ? request("/session") : null;
    },
    async logout(): Promise<void> {
      await request("/logout");
    },
  };
}
