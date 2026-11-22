#!/usr/bin/env node
/**
 * prepare-cutover-commit.mjs — T-614/P4 (hub lane): the WEBSITE reconnect
 * tool — the §A.7 cutover-commit generator (steps 1 committed-defaults + 5
 * the pinning re-pins), the executable half of T-614 that can be prepared
 * TODAY because it is INERT until the owner's window.
 *
 * WHAT THIS IS: the ONE-COMMAND operator tool that re-points the portal's
 * committed Supabase identity (URL + publishable key) from the current live
 * project (`vebfehrpzajhstyhinnw`) to the relocation target
 * (`gvuvibcsfjhwcjikgxql`) — generating EXACTLY the commit §A.7 describes:
 *
 *   1. src/lib/public-config.ts        — the committed defaults (URL + key)
 *                                         + the dated doc note;
 *   2. src/test/t-516-…-cutover.test.ts— CURRENT_LIVE_PROJECT_REF/_PUBLISHABLE_KEY
 *                                         re-pinned (the URL derives);
 *   3. src/lib/t-096-…-config.test.ts  — the committed-default URL pin;
 *   4. .env.example                    — the two Supabase lines.
 *
 * §A.7's "choose exactly ONE; never leave the OLD defaults effective" is
 * honored BY DESIGN: the tool changes NOTHING without the operator's env
 * values, never pushes, never commits — `--apply` rewrites the files in
 * place so `git diff` shows exactly the cutover; the operator then runs the
 * portal's own vitest gate and commits per the repo's standard.
 *
 * FAIL-CLOSED (the hub's relocate-auth/preflight-target conventions):
 *   - SUPABASE_TARGET_URL + SUPABASE_TARGET_PUBLISHABLE_KEY from the
 *     environment ONLY; either missing → refuse with the remedy;
 *   - the URL must be https://<ref>.supabase.co; a secret/service-role key
 *     is ALWAYS refused; a legacy anon JWT is refused unless
 *     --allow-legacy-anon-jwt (owner-explicit);
 *   - every edit is ANCHORED on the exact current bytes — any drifted or
 *     missing anchor refuses the whole run (never guess);
 *   - DRY-RUN default: prints the planned edits, writes nothing.
 *
 * ZERO NETWORK I/O (OPS-015/G2 honored — the redeploy is the owner's action).
 */

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const TARGET_URL_ENV = "SUPABASE_TARGET_URL";
export const TARGET_KEY_ENV = "SUPABASE_TARGET_PUBLISHABLE_KEY";

export const CURRENT_LIVE_PROJECT_REF = "gvuvibcsfjhwcjikgxql";
export const CURRENT_LIVE_URL = `https://${CURRENT_LIVE_PROJECT_REF}.supabase.co`;
export const CURRENT_LIVE_KEY = "sb_publishable_d-0XZQsTuzr3r2-kFxw-rA__BuQAvAa";

export const FILES = Object.freeze({
  publicConfig: "src/lib/public-config.ts",
  t516: "src/test/t-516-website-supabase-cutover.test.ts",
  t096: "src/lib/t-096-portal-default-config.test.ts",
  envExample: ".env.example",
});

/** The pure URL shape check — https://<ref>.supabase.co exactly. */
export function isValidSupabaseProjectUrl(value) {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:") return false;
  if (parsed.hash || parsed.pathname !== "/") return false;
  return parsed.hostname.toLowerCase().endsWith(".supabase.co") && parsed.hostname.length > ".supabase.co".length;
}

/** The pure key classifier — PUBLIC keys only, fail-closed on secret material. */
export function classifyPublicKey(value, { allowLegacyAnonJwt = false } = {}) {
  const key = typeof value === "string" ? value.trim() : "";
  if (!key) return { ok: false, reason: "the publishable key is empty" };
  if (key.startsWith("sb_secret_") || key.includes("service_role")) {
    return { ok: false, reason: "REFUSED: that looks like a SECRET/service-role key — the portal carries the PUBLIC (publishable) key only" };
  }
  if (key.startsWith("sb_publishable_")) return { ok: true, shape: "sb_publishable" };
  if (/^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(key)) {
    if (!allowLegacyAnonJwt) {
      return { ok: false, reason: "REFUSED: legacy anon-JWT key shape — the new project issues sb_publishable_… keys (pass --allow-legacy-anon-jwt ONLY if the owner explicitly supplies the old-style key)" };
    }
    return { ok: true, shape: "legacy-anon-jwt" };
  }
  return { ok: false, reason: "unrecognized key shape — expected sb_publishable_… (the NEW project's publishable key from Settings → API)" };
}

/**
 * The pure planner: from the operator env to the EXACT anchored edits.
 * reader(relPath) → file content (injectable for the suite; the CLI reads
 * the real tree). Returns { ok: true, plan } | { ok: false, reason }.
 * The plan is a list of { file, find, replace, description } — applying it
 * is a pure string replacement (each find must occur EXACTLY ONCE).
 */
export function buildCutoverPlan(env, reader, { allowLegacyAnonJwt = false, cutoverDate } = {}) {
  const url = (env[TARGET_URL_ENV] ?? "").trim();
  const key = (env[TARGET_KEY_ENV] ?? "").trim();
  if (!url) return { ok: false, reason: `missing ${TARGET_URL_ENV} — export the relocation target's https://<ref>.supabase.co URL` };
  if (!key) return { ok: false, reason: `missing ${TARGET_KEY_ENV} — export the relocation target's sb_publishable_… key (Settings → API; read from the OPERATOR environment, never committed)` };
  if (!isValidSupabaseProjectUrl(url)) {
    return { ok: false, reason: `REFUSED: ${TARGET_URL_ENV} must be exactly https://<ref>.supabase.co — got: ${url}` };
  }
  const keyVerdict = classifyPublicKey(key, { allowLegacyAnonJwt });
  if (!keyVerdict.ok) return { ok: false, reason: keyVerdict.reason };

  const normalizedUrl = new URL(url).origin;
  const newRef = normalizedUrl.slice("https://".length, -".supabase.co".length);
  if (normalizedUrl === CURRENT_LIVE_URL) {
    return { ok: false, reason: `REFUSED: the target IS the current live project (${CURRENT_LIVE_PROJECT_REF}) — nothing to cut over` };
  }

  const date = cutoverDate ?? new Date().toISOString().slice(0, 10);
  const edits = [];
  const push = (file, find, replace, description) => edits.push({ file, find, replace, description });

  // 1. public-config.ts — the committed defaults + the dated doc note.
  // (Post-T-614 re-pin: the live identity is now gvuvibcsfjhwcjikgxql; the
  // anchors track the CURRENT tree so the next cutover stays drift-refusing.)
  push(
    FILES.publicConfig,
    `  // T-614 (hub lane, 2026-11-22): the relocation cutover — the committed
  // default re-points from \`vebfehrpzajhstyhinnw\` (live 2026-09-17 → the
  // relocation window) to \`gvuvibcsfjhwcjikgxql\`. History: T-516 / CONFIG-500
  // (2026-10-13) cut over from the abandoned \`hkvkefubghbbotgnteir\`
  // project; that project's key remains a permanent scan target (t-516).
  NEXT_PUBLIC_SUPABASE_URL: "https://gvuvibcsfjhwcjikgxql.supabase.co",`,
    `  // Cutover (${date}): the committed default re-points from
  // \`gvuvibcsfjhwcjikgxql\` (live 2026-11-22 → this window) to
  // \`<NEW_REF>\`. History: T-614 (2026-11-22) relocated from
  // \`vebfehrpzajhstyhinnw\` (itself the T-516 / CONFIG-500 2026-10-13
  // successor of the abandoned \`hkvkefubghbbotgnteir\` project).
  NEXT_PUBLIC_SUPABASE_URL: "<NEW_URL>",`,
    "public-config.ts: the URL default + the dated doc note",
  );
  push(
    FILES.publicConfig,
    `  NEXT_PUBLIC_SUPABASE_ANON_KEY:
    "sb_publishable_d-0XZQsTuzr3r2-kFxw-rA__BuQAvAa",`,
    `  NEXT_PUBLIC_SUPABASE_ANON_KEY:
    "<NEW_KEY>",`,
    "public-config.ts: the publishable-key default",
  );

  // 2. t-516 — the pinning constants (the URL derives from the ref).
  push(
    FILES.t516,
    `const CURRENT_LIVE_PROJECT_REF = "gvuvibcsfjhwcjikgxql";`,
    `const CURRENT_LIVE_PROJECT_REF = "<NEW_REF>";`,
    "t-516: CURRENT_LIVE_PROJECT_REF re-pinned",
  );
  push(
    FILES.t516,
    `const CURRENT_LIVE_PUBLISHABLE_KEY = "sb_publishable_d-0XZQsTuzr3r2-kFxw-rA__BuQAvAa";`,
    `const CURRENT_LIVE_PUBLISHABLE_KEY = "<NEW_KEY>";`,
    "t-516: CURRENT_LIVE_PUBLISHABLE_KEY re-pinned",
  );

  // 3. t-096 — the committed-default URL pin.
  push(
    FILES.t096,
    `expect(env.NEXT_PUBLIC_SUPABASE_URL).toBe("https://gvuvibcsfjhwcjikgxql.supabase.co");`,
    `expect(env.NEXT_PUBLIC_SUPABASE_URL).toBe("<NEW_URL>");`,
    "t-096: the URL pin re-pinned",
  );

  // 4. .env.example — the two Supabase lines.
  push(
    FILES.envExample,
    `NEXT_PUBLIC_SUPABASE_URL=https://gvuvibcsfjhwcjikgxql.supabase.co`,
    `NEXT_PUBLIC_SUPABASE_URL=<NEW_URL>`,
    ".env.example: the URL line",
  );
  push(
    FILES.envExample,
    `NEXT_PUBLIC_SUPABASE_ANON_KEY=sb_publishable_d-0XZQsTuzr3r2-kFxw-rA__BuQAvAa`,
    `NEXT_PUBLIC_SUPABASE_ANON_KEY=<NEW_KEY>`,
    ".env.example: the key line",
  );

  // Materialize the placeholders + verify every anchor occurs EXACTLY once.
  const materialized = edits.map((e) => ({
    ...e,
    find: e.find,
    replace: e.replace.replaceAll("<NEW_URL>", normalizedUrl).replaceAll("<NEW_KEY>", key).replaceAll("<NEW_REF>", newRef),
  }));
  const missing = [];
  for (const e of materialized) {
    let content;
    try {
      content = reader(e.file);
    } catch {
      missing.push(`${e.file}: unreadable`);
      continue;
    }
    const occurrences = content.split(e.find).length - 1;
    if (occurrences === 0) missing.push(`${e.file}: anchor not found — ${e.description}`);
    if (occurrences > 1) missing.push(`${e.file}: anchor is ambiguous (${occurrences}×) — ${e.description}`);
  }
  if (missing.length > 0) {
    return { ok: false, reason: `REFUSED — the tree drifted from the anchored shape (the tool never guesses):\n  - ${missing.join("\n  - ")}` };
  }
  return { ok: true, plan: materialized, targetUrl: normalizedUrl, targetRef: newRef };
}

/** Apply the plan to content maps (pure; the suite's proof surface). */
export function applyPlan(plan, reader) {
  const written = new Map();
  for (const e of plan) {
    const content = written.get(e.file) ?? reader(e.file);
    const next = content.replace(e.find, e.replace);
    written.set(e.file, next);
  }
  return written;
}

function usage() {
  return [
    "prepare-cutover-commit.mjs — T-614/P4: the website cutover-commit generator (§A.7 steps 1+5)",
    "",
    "  env (REQUIRED, both):",
    `    ${TARGET_URL_ENV}                 the target's https://<ref>.supabase.co URL`,
    `    ${TARGET_KEY_ENV}    the target's sb_publishable_… key`,
    "",
    "  flags:",
    "    --apply                    rewrite the files in place (default: dry-run, writes nothing)",
    "    --allow-legacy-anon-jwt    permit an old-style anon JWT key (owner-explicit only)",
    "",
    "  After --apply: git diff shows exactly the cutover; run `npm run test`",
    "  (the re-pinned t-516/t-096/t-107 gates must be green), then commit per",
    "  the repo standard. The Vercel env/redeploy is the owner's step (§A.7.2).",
  ].join("\n");
}

export function main(argv = process.argv.slice(2), env = process.env, io = { readFileSync, writeFileSync }, root = process.cwd()) {
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(usage());
    return { exitCode: 0 };
  }
  const reader = (rel) => io.readFileSync(join(root, rel), "utf8");
  const verdict = buildCutoverPlan(env, reader, { allowLegacyAnonJwt: argv.includes("--allow-legacy-anon-jwt") });
  if (!verdict.ok) {
    console.error(`✗ ${verdict.reason}\n\n${usage()}`);
    return { exitCode: 2 };
  }
  const { plan, targetUrl, targetRef } = verdict;

  if (!argv.includes("--apply")) {
    console.log(`DRY-RUN (nothing written) — the cutover to ${targetRef} would make ${plan.length} anchored edits:`);
    for (const e of plan) {
      console.log(`\n--- ${e.file} — ${e.description}`);
      console.log(`- ${e.find.split("\n").map((l) => l.trim()).join("\n- ")}`);
      console.log(`+ ${e.replace.split("\n").map((l) => l.trim()).join("\n+ ")}`);
    }
    console.log(`\nPass --apply to write; then npm run test + the commit per the repo standard.`);
    return { exitCode: 0, dryRun: true, plan };
  }

  const written = applyPlan(plan, reader);
  for (const [file, content] of written) io.writeFileSync(join(root, file), content, "utf8");
  console.log(`✓ ${written.size} files rewritten (${plan.length} anchored edits) — the cutover to ${targetRef} is staged.`);
  console.log("  Next: git diff (verify), npm run test (the re-pinned gates must be green), commit, then the owner's Vercel env/redeploy (§A.7.2).");
  return { exitCode: 0, applied: [...written.keys()], plan };
}

// CLI entry (guarded so the vitest import exercises the pure surface only).
if (process.argv[1] && process.argv[1].endsWith("prepare-cutover-commit.mjs")) {
  const result = main();
  process.exit(result.exitCode ?? 0);
}
