import { createRemoteJWKSet, jwtVerify } from "jose";
import type { MiddlewareHandler } from "hono";
import type { AppEnv } from "./types";

let jwks: ReturnType<typeof createRemoteJWKSet> | undefined;

// Cloudflare Access sits in front of the domain; this re-checks its JWT so the
// Worker never trusts a request that did not come through Access.
export const requireAccess: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (c.env.DEV_BYPASS === "1") {
    c.set("identity", { email: "dev@local", service: false });
    return next();
  }
  const token = c.req.header("Cf-Access-Jwt-Assertion");
  if (!token || !c.env.ACCESS_AUD) return c.json({ error: "unauthorized" }, 401);
  const issuer = `https://${c.env.ACCESS_TEAM}.cloudflareaccess.com`;
  jwks ??= createRemoteJWKSet(new URL(`${issuer}/cdn-cgi/access/certs`));
  try {
    const { payload } = await jwtVerify(token, jwks, { issuer, audience: c.env.ACCESS_AUD });
    const email = typeof payload.email === "string" ? payload.email : "";
    c.set("identity", { email, service: !email });
  } catch {
    return c.json({ error: "unauthorized" }, 401);
  }
  return next();
};

// Runner endpoints additionally need the runner's own shared secret.
export const requireRunner: MiddlewareHandler<AppEnv> = async (c, next) => {
  const expected = c.env.RUNNER_TOKEN;
  const got = c.req.header("X-Runner-Token");
  if (!expected || !got || !timingSafeEqual(got, expected)) {
    return c.json({ error: "forbidden" }, 403);
  }
  return next();
};

function timingSafeEqual(a: string, b: string): boolean {
  const ea = new TextEncoder().encode(a);
  const eb = new TextEncoder().encode(b);
  if (ea.length !== eb.length) return false;
  let diff = 0;
  for (let i = 0; i < ea.length; i++) diff |= ea[i] ^ eb[i];
  return diff === 0;
}
