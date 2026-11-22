/**
 * T-614/P4 (hub lane) — the website cutover-commit generator's suite.
 *
 * The tool is INERT by design: it changes nothing without the operator's
 * env values (§A.7's "never leave the OLD defaults effective" — no premature
 * cutover). This suite proves:
 *   A. the plan is EXACTLY the six anchored edits across the four §A.7
 *      surfaces, against the REAL current tree;
 *   B. applying the plan yields the re-pinned tree (the new URL/key in every
 *      surface; the history preserved; nothing else moves);
 *   C. fail-closed lanes: missing env, secret key, legacy JWT without the
 *      explicit flag, a non-supabase URL, a no-op target, a drifted anchor;
 *   D. the CLI: dry-run writes nothing; --apply writes exactly the four
 *      files.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  TARGET_URL_ENV,
  TARGET_KEY_ENV,
  CURRENT_LIVE_PROJECT_REF,
  CURRENT_LIVE_URL,
  CURRENT_LIVE_KEY,
  FILES,
  isValidSupabaseProjectUrl,
  classifyPublicKey,
  buildCutoverPlan,
  applyPlan,
  main,
} from "../../scripts/prepare-cutover-commit.mjs";

// Post-T-614 re-pin: the cutover LANDED (the live identity is now
// gvuvibcsfjhwcjikgxql); the plan exercises the NEXT hypothetical target.
const NEW_PROJECT_URL = "https://nextrelocationtarget.supabase.co";
const NEW_PROJECT_REF = "nextrelocationtarget";
const NEW_KEY = "sb_publishable_0000000000000000000000000000test";

function repoReader(rel) {
  // The repo root from this test file: src/test/ → ../../
  return readFileSync(path.join(__dirname, "..", "..", rel), "utf8");
}

function envWith(url?: string, key?: string): Record<string, string> {
  const env: Record<string, string> = {};
  if (url !== undefined) env[TARGET_URL_ENV] = url;
  if (key !== undefined) env[TARGET_KEY_ENV] = key;
  return env;
}

// ============================================================================
// A. The plan — exactly six anchored edits on the four §A.7 surfaces.
// ============================================================================

describe("T-614/P4 A — the plan's shape (against the REAL current tree)", () => {
  it("plans exactly 7 edits across exactly the 4 §A.7 files", () => {
    const verdict = buildCutoverPlan(envWith(NEW_PROJECT_URL, NEW_KEY), repoReader, { cutoverDate: "2026-11-22" });
    expect(verdict.ok).toBe(true);
    if (!verdict.ok) return;
    expect(verdict.plan).toHaveLength(7);
    expect(new Set(verdict.plan.map((e) => e.file))).toEqual(new Set([FILES.publicConfig, FILES.t516, FILES.t096, FILES.envExample]));
    expect(verdict.targetUrl).toBe(NEW_PROJECT_URL);
    expect(verdict.targetRef).toBe(NEW_PROJECT_REF);
  });

  it("every anchor occurs EXACTLY once in the real tree (the never-guess gate)", () => {
    const verdict = buildCutoverPlan(envWith(NEW_PROJECT_URL, NEW_KEY), repoReader);
    expect(verdict.ok).toBe(true);
    if (!verdict.ok) return;
    for (const e of verdict.plan) {
      const occurrences = repoReader(e.file).split(e.find).length - 1;
      expect(occurrences, `${e.file}: ${e.description}`).toBe(1);
    }
  });
});

// ============================================================================
// B. The applied tree — the re-pin is complete and surgical.
// ============================================================================

describe("T-614/P4 B — applyPlan (the re-pinned tree, in memory)", () => {
  const verdict = buildCutoverPlan(envWith(NEW_PROJECT_URL, NEW_KEY), repoReader, { cutoverDate: "2026-11-22" });

  it("applies cleanly and every surface carries the NEW identity", () => {
    expect(verdict.ok).toBe(true);
    if (!verdict.ok) return;
    const written = applyPlan(verdict.plan, repoReader);

    const publicConfig = written.get(FILES.publicConfig) ?? "";
    expect(publicConfig).toContain(`NEXT_PUBLIC_SUPABASE_URL: "${NEW_PROJECT_URL}"`);
    expect(publicConfig).toContain(`"${NEW_KEY}"`);
    expect(publicConfig).not.toContain(`NEXT_PUBLIC_SUPABASE_URL: "${CURRENT_LIVE_URL}"`);
    // The dated note + the preserved history:
    expect(publicConfig).toContain("T-614");
    expect(publicConfig).toContain(NEW_PROJECT_REF);
    expect(publicConfig).toContain("hkvkefubghbbotgnteir"); // the T-516 history anchor stays

    const t516 = written.get(FILES.t516) ?? "";
    expect(t516).toContain(`const CURRENT_LIVE_PROJECT_REF = "${NEW_PROJECT_REF}";`);
    expect(t516).toContain(`const CURRENT_LIVE_PUBLISHABLE_KEY = "${NEW_KEY}";`);

    const t096 = written.get(FILES.t096) ?? "";
    expect(t096).toContain(`expect(env.NEXT_PUBLIC_SUPABASE_URL).toBe("${NEW_PROJECT_URL}");`);
    expect(t096).not.toContain(`"${CURRENT_LIVE_URL}"`);

    const envExample = written.get(FILES.envExample) ?? "";
    expect(envExample).toContain(`NEXT_PUBLIC_SUPABASE_URL=${NEW_PROJECT_URL}`);
    expect(envExample).toContain(`NEXT_PUBLIC_SUPABASE_ANON_KEY=${NEW_KEY}`);
    expect(envExample).not.toContain(`NEXT_PUBLIC_SUPABASE_URL=${CURRENT_LIVE_URL}`);
  });

  it("the applied public-config still satisfies the t-107 key-shape contract (sb_publishable, not a JWT)", () => {
    expect(verdict.ok).toBe(true);
    if (!verdict.ok) return;
    const publicConfig = applyPlan(verdict.plan, repoReader).get(FILES.publicConfig) ?? "";
    const match = publicConfig.match(/NEXT_PUBLIC_SUPABASE_ANON_KEY:\s*"([^"]+)"/);
    const value = match?.[1] ?? "";
    expect(value).toMatch(/^sb_publishable_[A-Za-z0-9_-]+$/);
    expect(value).not.toContain("eyJ");
  });

  it("the diff is SURGICAL — nothing moves beyond the six edits (per-file byte accounting)", () => {
    expect(verdict.ok).toBe(true);
    if (!verdict.ok) return;
    const written = applyPlan(verdict.plan, repoReader);
    for (const [file, next] of written) {
      const before = repoReader(file);
      // Reconstruct: replacing the replacements back must yield the original.
      let reconstructed = next;
      for (const e of verdict.plan.filter((x) => x.file === file)) {
        reconstructed = reconstructed.replace(e.replace, e.find);
      }
      expect(reconstructed, `${file} moved beyond the anchored edits`).toBe(before);
    }
  });
});

// ============================================================================
// C. Fail-closed — every refusal lane, with the exact reason.
// ============================================================================

describe("T-614/P4 C — fail-closed lanes", () => {
  it("missing env → the exact remedy", () => {
    const noUrl = buildCutoverPlan(envWith(undefined, NEW_KEY), repoReader);
    expect(noUrl.ok).toBe(false);
    if (!noUrl.ok) expect(noUrl.reason).toContain(TARGET_URL_ENV);
    const noKey = buildCutoverPlan(envWith(NEW_PROJECT_URL, undefined), repoReader);
    expect(noKey.ok).toBe(false);
    if (!noKey.ok) expect(noKey.reason).toContain(TARGET_KEY_ENV);
  });

  it("secret material ALWAYS refused; the legacy JWT needs the explicit flag", () => {
    const secret = buildCutoverPlan(envWith(NEW_PROJECT_URL, "sb_secret_deadbeef"), repoReader);
    expect(secret.ok).toBe(false);
    const legacy = buildCutoverPlan(
      envWith(NEW_PROJECT_URL, "eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoiYW5vbiJ9.sig"),
      repoReader,
    );
    expect(legacy.ok).toBe(false);
    if (!legacy.ok) expect(legacy.reason).toContain("legacy anon-JWT");
    const legacyAllowed = classifyPublicKey("eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoiYW5vbiJ9.sig", { allowLegacyAnonJwt: true });
    expect(legacyAllowed.ok).toBe(true);
  });

  it("a non-supabase URL and a no-op target (the current live project) both refuse", () => {
    expect(buildCutoverPlan(envWith("https://example.com", NEW_KEY), repoReader).ok).toBe(false);
    expect(buildCutoverPlan(envWith(CURRENT_LIVE_URL, CURRENT_LIVE_KEY), repoReader).ok).toBe(false);
    expect(isValidSupabaseProjectUrl("http://x.supabase.co")).toBe(false);
    expect(isValidSupabaseProjectUrl("https://supabase.co")).toBe(false);
  });

  it("a drifted anchor refuses the WHOLE run (never guess)", () => {
    const driftedReader = (rel) => {
      const content = repoReader(rel);
      // Simulate drift: the URL anchor disappears from public-config.ts.
      if (rel === FILES.publicConfig) return content.replace(`NEXT_PUBLIC_SUPABASE_URL: "${CURRENT_LIVE_URL}"`, "NEXT_PUBLIC_SUPABASE_URL: /* drifted */");
      return content;
    };
    const verdict = buildCutoverPlan(envWith(NEW_PROJECT_URL, NEW_KEY), driftedReader);
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.reason).toContain("anchor not found");
  });
});

// ============================================================================
// D. The CLI — dry-run default; --apply writes exactly the four files.
// ============================================================================

describe("T-614/P4 D — the CLI", () => {
  function fakeIo(root = "/repo") {
    const files = new Map<string, string>();
    const writes: string[] = [];
    return {
      files,
      writes,
      io: {
        readFileSync: (p: string) => {
          const content = files.get(p);
          if (content !== undefined) return content;
          const rel = p.startsWith(`${root}/`) ? p.slice(root.length + 1) : p;
          return repoReader(rel);
        },
        writeFileSync: (p: string, content: string) => {
          writes.push(p);
          files.set(p, content);
        },
      },
    };
  }

  it("dry-run (default): writes NOTHING, exit 0, names the target ref", () => {
    const { io, writes } = fakeIo();
    const result = main([], envWith(NEW_PROJECT_URL, NEW_KEY), io, "/repo");
    expect(result.exitCode).toBe(0);
    expect((result as { dryRun?: boolean }).dryRun).toBe(true);
    expect(writes).toEqual([]);
  });

  it("missing env: exit 2", () => {
    const { io } = fakeIo();
    const result = main([], {}, io, "/repo");
    expect(result.exitCode).toBe(2);
  });

  it("--apply: writes exactly the four §A.7 files with the re-pinned content", () => {
    const { io, writes, files } = fakeIo();
    const result = main(["--apply"], envWith(NEW_PROJECT_URL, NEW_KEY), io, "/repo");
    expect(result.exitCode).toBe(0);
    const applied = (result as { applied?: string[] }).applied ?? [];
    expect(new Set(applied.map((p) => p.replace("/repo/", "")))).toEqual(
      new Set([FILES.publicConfig, FILES.t516, FILES.t096, FILES.envExample]),
    );
    expect(writes).toHaveLength(4);
    expect((files.get(`/repo/${FILES.publicConfig}`) ?? "")).toContain(NEW_PROJECT_URL);
  });
});
