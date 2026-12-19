/**
 * A platform for tests: a migrated in-memory database connected as the app role, Better Auth on it,
 * and helpers that sign people up and create organizations through the real HTTP handler.
 */
import { createTestDatabase } from "@triage/db/testing";
import { type Auth, createAuth } from "./auth";
import { membershipsOf } from "./workspaces";

export const TEST_ORIGIN = "http://localhost:3040";
export const TEST_PASSWORD = "correct-horse-battery-staple";
export const TEST_SECRET = "test-only-auth-secret-0123456789abcdef";

export interface Session {
  headers: Headers;
  userId: string;
}

export type TestPlatform = Awaited<ReturnType<typeof createTestDatabase>> & {
  auth: Auth;
  links: Array<{ to: string; url: string; purpose: string }>;
  /** POST or GET to the auth handler, with the session's cookies and the trusted origin. */
  call(path: string, body?: unknown, session?: Session): Promise<Response>;
  signUp(email: string, name?: string): Promise<Session>;
  signIn(email: string, password?: string): Promise<Response>;
  visitor(): Promise<Session>;
  createOrg(s: Session, name: string): Promise<{ organizationId: string; workspaceId: string }>;
};

export function cookiesOf(res: Response, previous?: Headers): Headers {
  const jar = new Map<string, string>();
  for (const part of (previous?.get("cookie") ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) jar.set(part.slice(0, i).trim(), part.slice(i + 1).trim());
  }
  for (const c of res.headers.getSetCookie()) {
    const [pair] = c.split(";");
    const i = pair!.indexOf("=");
    const name = pair!.slice(0, i).trim();
    const value = pair!.slice(i + 1).trim();
    if (value === "" || /max-age=0/i.test(c)) jar.delete(name);
    else jar.set(name, value);
  }
  return new Headers({
    cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; "),
    origin: TEST_ORIGIN,
  });
}

export async function testPlatform(): Promise<TestPlatform> {
  const database = await createTestDatabase();
  const links: TestPlatform["links"] = [];
  const auth = createAuth({
    db: database.db,
    secret: TEST_SECRET,
    baseURL: TEST_ORIGIN,
    rateLimit: false,
    sendLink: async (to, url, purpose) => {
      links.push({ to, url, purpose });
    },
  });
  const call = (path: string, body?: unknown, session?: Session) =>
    auth.handler(
      new Request(`${TEST_ORIGIN}/api/auth${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          origin: TEST_ORIGIN,
          ...(body === undefined ? {} : { "content-type": "application/json" }),
          ...(session ? { cookie: session.headers.get("cookie") ?? "" } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    );
  const session = async (res: Response): Promise<Session> => {
    if (!res.ok) throw new Error(`auth ${res.status}: ${await res.text()}`);
    const json = (await res.json()) as { user: { id: string } };
    return { headers: cookiesOf(res), userId: json.user.id };
  };
  return {
    ...database,
    auth,
    links,
    call,
    signUp: async (email, name = "Priya Sharma") =>
      session(await call("/sign-up/email", { email, password: TEST_PASSWORD, name })),
    signIn: (email, password = TEST_PASSWORD) => call("/sign-in/email", { email, password }),
    visitor: async () => session(await call("/sign-in/anonymous", {})),
    async createOrg(s, name) {
      const res = await call(
        "/organization/create",
        { name, slug: name.toLowerCase().replace(/\W+/g, "-") },
        s,
      );
      if (!res.ok) throw new Error(`create org ${res.status}: ${await res.text()}`);
      const org = (await res.json()) as { id: string };
      s.headers = cookiesOf(res, s.headers);
      const m = (await membershipsOf(database.db, s.userId)).find((x) => x.organizationId === org.id);
      if (!m) throw new Error("no workspace for the new organization");
      return { organizationId: org.id, workspaceId: m.workspaceId };
    },
  };
}

export { type FakePasskey, fakePasskey, registerPasskey } from "./testing-passkey";
