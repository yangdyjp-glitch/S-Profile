import { createHash, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { compress } from "hono/compress";
import { api, reconcileChannels } from "../dist/railway/server/api.mjs";
import { startChannelSync } from "./channel-sync.mjs";
import { openStorage } from "./storage.mjs";
import { readTyai, oldEntry, TyaiAssertionError } from "./tyai-assertion.mjs";
import { profileIdentity } from "./tyai-users.mjs";
import { managementEvents } from "./overview.mjs";
import { createMail } from "./mail.mjs";
import { teacherLinks } from "../lib/profile/teacher-links.mjs";

export async function createRailwayApp({ directory, origin, secret, ownerDigest, databaseUrl, planFlags = process.env }) {
  if (!directory || !secret || secret.length < 32) {
    throw new Error("A persistent data directory and a session secret of at least 32 characters are required.");
  }
  const base = new URL(origin);
  const ownerHash = /^[0-9a-f]{64}$/i.test(ownerDigest || "")
    ? Buffer.from(ownerDigest, "hex")
    : null;
  const storage = await openStorage(directory, databaseUrl);
  const {initMailboxTypes}=await import("./professor-email-registry.mjs");
  await initMailboxTypes(storage.DB).catch(()=>console.warn("faculty-email-types hold startup"));
  const links = teacherLinks(planFlags.APP_TEACHER_LINKS);
  const mail = createMail(directory, process.env.SPROFILE_MAIL_KEY || secret, storage.DB, undefined, { teacherLinks: links });
  const bindings = { APP_PLAN_ENABLED: planFlags.APP_PLAN_ENABLED, APP_PLAN_USERS: planFlags.APP_PLAN_USERS, TEACHER_LINKS: links, DB: storage.DB, BUCKET: storage.BUCKET, BETTER_AUTH_SECRET: secret, CRM_TAIL_SYNC: storage.backend === "postgresql", MAIL:mail };
  const app = new Hono();
  const mode = process.env.SPROFILE_CHANNEL_SYNC ?? "audit";
  const stopChannels = storage.backend === "postgresql" && process.env.RAILWAY_ENVIRONMENT_ID && mode !== "off"
    ? startChannelSync(storage.DB, reconcileChannels, mode === "apply") : null;
  bindings.CRM_CHANNEL_SYNC = !!stopChannels && mode === "apply";
  app.use("*", async (c, next) => {
    if(c.req.path==="/healthz")return next();
    try {
      const url=new URL(c.req.url);
      const claim=readTyai(c.req.header("x-tyai-identity"),"s-profile",c.req.method,url.pathname+url.search);
      if(url.pathname==="/api/tyai/identities"){
        if(claim?.kind!=="directory"&&claim?.kind!=="provision")return c.json({error:"需要平台授权"},403);
        return c.json(await profileIdentity(storage.DB,claim));
      }
      if(claim){
        if(claim.kind!=="user")return c.json({error:"请求用途无效"},403);
        c.set("tyai",claim);
      } else if(process.env.TYAI_ONLY==="1"){
        if(c.req.method==="GET"&&!url.pathname.startsWith("/api/"))return c.redirect(oldEntry("s-profile",url.pathname+url.search),302);
        return c.json({error:"请通过 TYAI 登录"},401);
      }
    } catch(error){
      if(error instanceof TyaiAssertionError){
        console.warn("TYAI assertion rejected", { reason: error.reason, issuedAheadSeconds: error.issuedAheadSeconds });
        c.header("Cache-Control", "private, no-store");
        // Only a signed, request-bound assertion rejected for time can be retried before dispatch.
        if(error.issuedAheadSeconds !== undefined)c.header("X-TYAI-Assertion-Rejected-At", String(Date.now()));
      }
      if(error.status)return c.json({error:error.message},error.status);
      throw error;
    }
    return next();
  });
  if (mail.publicKey) app.get("/.well-known/mail-deployment-key", (c) =>
    c.json(mail.publicKey, 200, { "Cache-Control": "no-store" }));
  app.get("/healthz", async (c) => {
    await storage.ready();
    c.header("X-TYAI-Clock-Ms", String(Date.now()));
    return c.json({ status: "ok", database: storage.backend }, 200, { "Cache-Control": "no-store" });
  });
  const compressData = compress({ threshold: 1500, contentTypeFilter: /^application\/json\b/ });
  app.use("/api/*", (c, next) => /^\/api\/(?:auth|setup)\//.test(c.req.path) ? next() : compressData(c, next));
  app.get("/api/tyai/overview",async c=>{
    const claim=c.get("tyai");
    if(!claim?.overview||!claim.local||!claim.sid||!["admin","admin_academic_supervisor","academic_supervisor"].includes(claim.role))return c.json({error:"需要管理总览权限"},403);
    try{await profileIdentity(storage.DB,claim)}
    catch(error){if(error.status)return c.json({error:error.message},error.status);throw error;}
    c.header("Cache-Control","private, no-store");
    return c.json(await managementEvents(storage.DB,claim.overview));
  });
  app.all("/api/*", async (c) => {
    const req = c.req.raw;
    const claim=c.get("tyai");
    const url = new URL(claim ? process.env.TYAI_ORIGIN : base);
    const incoming = new URL(req.url);
    url.pathname = incoming.pathname;
    url.search = incoming.search;
    const headers = new Headers(req.headers);
    const setupKey = headers.get("x-s-profile-setup");
    const isOwner = Boolean(
      ownerHash && setupKey &&
      timingSafeEqual(ownerHash, createHash("sha256").update(setupKey).digest()),
    );
    headers.delete("x-s-profile-setup");
    headers.delete("oai-authenticated-user-email");
    headers.delete("cf-connecting-ip");
    const ip = headers.get("x-real-ip");
    if (ip && isIP(ip)) headers.set("cf-connecting-ip", ip);
    const request = new Request(url, {
      method: req.method,
      headers,
      signal: req.signal,
      body: req.method === "GET" || req.method === "HEAD" ? undefined : req.body,
      duplex: "half",
    });
    if(!claim)return api(request, bindings, isOwner);
    try {
      const member=await profileIdentity(storage.DB,claim);
      return api(request,bindings,false,{member,crmLocalId:claim.crmLocalId,platformAdmin:claim.platformAdmin===true});
    }
    catch(error){if(error.status)return c.json({error:error.message},error.status);throw error;}
  });
  app.use("*", async (c, next) => {
    await next();
    if (!c.res.ok) return;
    const asset = c.req.path.startsWith("/assets/");
    // A relative URL also resolves under the TYAI /s-profile/ mount. This is a
    // same-document preload. The authenticated API response remains private/no-store.
    if (c.req.method === "GET" && ["/", "/index.html"].includes(c.req.path) &&
      (c.get("tyai") || /(?:^|;\s*)(?:__Secure-)?better-auth\.session_token=/.test(c.req.header("cookie") || ""))) {
      c.header("Link", '<./api/access?workspace=1>; rel=preload; as=fetch; crossorigin=anonymous');
      c.header("Cache-Control", "private, no-store");
      c.header("Vary", "Cookie");
      return;
    }
    const cache = asset ? "public, max-age=31536000, immutable"
      : c.req.path === "/campus.webp" ? "public, max-age=86400" : "no-cache";
    c.header("Cache-Control", cache);
    if (asset && /\.(js|css)$/.test(c.req.path)) c.header("Vary", "Accept-Encoding");
  });
  app.use("*", serveStatic({ root: "./dist/railway/client", precompressed: true }));
  return { app, close: async () => { mail.close(); await stopChannels?.(); return storage.close(); } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.umask(0o077);
  const env = process.env;
  const mount = env.RAILWAY_VOLUME_MOUNT_PATH;
  if (env.RAILWAY_ENVIRONMENT_ID && !mount) {
    throw new Error("Attach a Railway volume before starting the student service.");
  }
  if (env.RAILWAY_ENVIRONMENT_ID && !env.DATABASE_URL) {
    throw new Error("Configure DATABASE_URL before starting the Railway service.");
  }
  const { app, close } = await createRailwayApp({
    directory: mount ? join(mount, "s-profile") : env.SPROFILE_DATA_DIR,
    origin: env.SPROFILE_ORIGIN || (env.RAILWAY_PUBLIC_DOMAIN && "https://" + env.RAILWAY_PUBLIC_DOMAIN),
    secret: env.BETTER_AUTH_SECRET,
    ownerDigest: env.SPROFILE_SETUP_SHA256,
    databaseUrl: env.DATABASE_URL,
  });
  const server = serve({
    fetch: app.fetch,
    hostname: "0.0.0.0",
    port: Number(env.PORT || 8787),
    overrideGlobalObjects: false,
  }, ({ port }) => console.log("S-Profile listening on port " + port));
  const stop = () => server.close(close);
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
}
