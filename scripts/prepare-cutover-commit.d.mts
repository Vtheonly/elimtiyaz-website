/**
 * Type declarations for scripts/prepare-cutover-commit.mjs (T-614/P4 — the
 * website cutover-commit generator, the hub lane's §A.7 steps 1+5 tool).
 * Gives tsc the surface while vitest imports the real module (the hub's
 * preflight-target.d.mts convention).
 */

export declare const TARGET_URL_ENV: string;
export declare const TARGET_KEY_ENV: string;
export declare const CURRENT_LIVE_PROJECT_REF: string;
export declare const CURRENT_LIVE_URL: string;
export declare const CURRENT_LIVE_KEY: string;

export interface FilesMap {
  readonly publicConfig: string;
  readonly t516: string;
  readonly t096: string;
  readonly envExample: string;
}
export declare const FILES: FilesMap;

export interface CutoverEdit {
  file: string;
  find: string;
  replace: string;
  description: string;
}

export type BuildCutoverPlanResult =
  | { ok: true; plan: CutoverEdit[]; targetUrl: string; targetRef: string }
  | { ok: false; reason: string };

export interface PublicKeyClassification {
  ok: boolean;
  reason?: string;
  shape?: "sb_publishable" | "legacy-anon-jwt";
}

export interface MainIo {
  readFileSync(path: string, encoding: string): string;
  writeFileSync(path: string, content: string, encoding?: string): void;
}

export interface MainResult {
  exitCode: number;
  dryRun?: boolean;
  applied?: string[];
  plan?: CutoverEdit[];
}

export declare function isValidSupabaseProjectUrl(value: unknown): boolean;
export declare function classifyPublicKey(
  value: unknown,
  options?: { allowLegacyAnonJwt?: boolean },
): PublicKeyClassification;
export declare function buildCutoverPlan(
  env: Record<string, string | undefined>,
  reader: (relPath: string) => string,
  options?: { allowLegacyAnonJwt?: boolean; cutoverDate?: string },
): BuildCutoverPlanResult;
export declare function applyPlan(
  plan: CutoverEdit[],
  reader: (relPath: string) => string,
): Map<string, string>;
export declare function main(
  argv?: string[],
  env?: Record<string, string | undefined>,
  io?: MainIo,
  root?: string,
): MainResult;
