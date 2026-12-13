/**
 * portal-derive.ts — Website-side canonical derivations.
 *
 * This module is the ONLY place in the web portal where financial and
 * academic aggregates are computed. It maps raw database rows onto the
 * canonical engine (the byte-identical port of the desktop domain layer,
 * see src/lib/canonical/) and computes:
 *
 *   - Parent financial summary  → computeParentSummary (INV-1: balances are
 *     replayed from ledger entries, never from installment sums).
 *   - Installment remaining/progress → remaining = max(0, due − paid − pending)
 *     (Invariant 4: uncleared funds never mark a tranche paid).
 *   - Subject average + overall GPA → computeSubjectAverageFromRecipe / computeOverallGpa (T-347)
 *     (coefficient-weighted, extracurricular excluded, (D1+D2+2×Ex)/4 default).
 *   - Attendance rate → calculateAttendanceRate (canonical rounding).
 *
 * Cross-platform equivalence of every function here is enforced by the
 * cross-platform equivalence suite (Android ↔ Desktop ↔ Website ↔ Backend).
 */

import type { LedgerEntryRow, InstallmentRow, AssessmentRow, AttendanceRecordRow } from "@/lib/types/database";
import {
  DEFAULT_GRADING_RECIPE,
  resolveSubjectConfiguration,
  computeSubjectAverageFromRecipe,
  type GradingRecipe,
} from "@/lib/canonical/subject-config";
// T-049: PaymentStatus/PaymentCategory/PaymentMethod are declared (and
// re-exported only via ./model/payment) — "./model/ledger" imports them
// but does not re-export, so importing them from there is TS2459.
import type { LedgerEntry, LedgerEntryType, LedgerSourceType } from "./model/ledger";
import type { PaymentStatus, PaymentCategory, PaymentMethod } from "./model/payment";
import type { ParentLedgerSummary } from "./model/ledger";
import { computeParentSummary } from "./calc/ledger/balance";
import { buildOverdueDueDateMap } from "./calc/ledger/overdue";
// T-405 (financial-rules §15) — the debt-aging analysis port.
import {
  computeDebtAgingAnalysis,
  type DebtAgingAnalysis,
  type AcademicYearWindow,
} from "./calc/ledger/debt-aging";
import { computeOverallGpa, calculateAttendanceRate } from "./model/academic";
import { clampNonNegative } from "./calc/shared/money";
// T-521: the replay's own epoch parser — the future-recorded split must
// apply the SAME date semantics as the as-of filter it complements.
import { toEpochMs } from "./calc/shared/dates";

// ─── Ledger replay ───────────────────────────────────────────────────────────

/**
 * Map a backend `ledger_entries` row onto the canonical engine's LedgerEntry.
 *
 * Wire format notes (kept byte-compatible with the desktop/Android mappers):
 *   - `amount` is DZD (numeric) — the canonical engine uses DZD numbers.
 *   - `entry_type`/`source_type`/`category`/`method` are lowercase wire codes.
 *   - Unknown enum codes fall back the same way Android's `fromCode` totals do.
 */
export function ledgerEntryFromRow(row: LedgerEntryRow): LedgerEntry {
  return {
    id: row.entry_number ?? row.id ?? "",
    tenantId: row.tenant_id,
    accountId: row.account_id,
    parentId: row.parent_id,
    studentId: row.student_id ?? null,
    category: asPaymentCategory(row.category),
    amount: Number(row.amount),
    type: asEntryType(row.entry_type),
    sourceType: asSourceType(row.source_type),
    sourceId: row.source_id ?? "",
    method: row.method ? asPaymentMethod(row.method) : null,
    receiptNumber: row.receipt_number ?? null,
    paymentStatus: row.payment_status ? asPaymentStatus(row.payment_status) : null,
    reversesId: row.reverses_id ?? null,
    description: row.description ?? "",
    actorId: row.actor_id ?? "",
    actorName: row.actor_name ?? "",
    at: row.at,
    // T-049: cast to the declared metadata shape (row.metadata is unknown).
    metadata: (row.metadata ?? {}) as Readonly<Record<string, string | number | boolean | null>>,
  };
}

/**
 * Canonical parent summary for the portal — the SAME function the desktop
 * debt dashboard and the backend `compute_parent_summary` RPC run (INV-10).
 * Overdue detection follows INV-4: balance > 0.001 DZD AND due date < now.
 */
export function parentSummaryFromLedger(
  rows: readonly LedgerEntryRow[],
  parentId: string,
  parentName: string,
  now: Date = new Date(),
): ParentLedgerSummary {
  const entries = rows.map(ledgerEntryFromRow);
  const overdueDueDates = buildOverdueDueDateMap(entries);
  return computeParentSummary(entries, parentId, parentName, overdueDueDates, now);
}

/** Portal KPI values derived from the canonical summary. */
export interface PortalFinancialSummary {
  /** Total owed across every account (ledger replay — INV-1). */
  outstanding: number;
  /** Overdue subset (INV-4). */
  overdue: number;
  /** Banked credit held by the school on the parent's behalf (INV-3, ≤ 0). */
  unallocatedCredit: number;
  totalCharged: number;
  totalPaid: number;
  totalPending: number;
  /**
   * DATA-032 (T-411): the canonical adjustment total (signed — negative
   * = net remises) and the CLEARED-paid total, exposed so the statement
   * PDF and the reconciliation footer consume the same canonical numbers
   * the desktop dossier does (C-10/B5/B7/B11).
   */
  totalAdjusted: number;
  totalCleared: number;
}

export function portalFinancialSummary(
  rows: readonly LedgerEntryRow[],
  parentId: string,
  now: Date = new Date(),
): PortalFinancialSummary {
  const summary = parentSummaryFromLedger(rows, parentId, "", now);
  return {
    outstanding: summary.totalOutstanding,
    overdue: summary.totalOverdue,
    unallocatedCredit: summary.totalUnallocatedCredit,
    totalCharged: summary.totalCharged,
    totalPaid: summary.totalPaid,
    totalPending: summary.totalPending,
    totalAdjusted: summary.totalAdjusted,
    totalCleared: summary.totalCleared,
  };
}

/**
 * T-521 (BUSINESS-111 parity, mirroring desktop T-517's
 * `sumFutureRecordedPaidPayments`): Σ |amount| over the family's CLEARED
 * payment ledger entries (entry_type "payment", payment_status "paid")
 * whose `at` is STRICTLY after `now` — the exact complement of the
 * canonical replay's own `isAtOrBefore(e.at, now)` filter
 * (calc/ledger/balance.ts). The T-502/DATA-062 import remediation anchored
 * corpus-wide payments to future tranche periods (2V → Dec 15, v3 → Mar
 * 15); the as-of replay honestly excludes them, and this figure lets the
 * Facturation tab surface the class as its own labelled line so the
 * arithmetic stays auditable (§15.95a: surface, never rewrite the date).
 *
 * Conservative on dates, like every canonical helper: an unparseable/blank
 * `at` maps to NaN → excluded here and included in the replay's scope
 * (never double-counted, never silently dropped). Entries targeted by a
 * reversal (`reversesId` pointing at them anywhere in the family's rows)
 * are excluded — the canonical reversed-entry convention.
 */
export function futureRecordedClearedFromRows(
  rows: readonly LedgerEntryRow[],
  parentId: string,
  now: Date = new Date(),
): number {
  const parentRows = rows.filter((r) => r.parent_id === parentId);
  const reversedTargets = new Set(
    parentRows
      .map((r) => r.reverses_id)
      .filter((id): id is string => typeof id === "string" && id.length > 0),
  );
  let total = 0;
  for (const r of parentRows) {
    if (r.entry_type !== "payment") continue;
    if (r.payment_status !== "paid") continue;
    const entryId = r.entry_number ?? r.id ?? "";
    if (reversedTargets.has(entryId)) continue;
    const atMs = toEpochMs(r.at);
    if (!Number.isFinite(atMs) || atMs <= now.getTime()) continue;
    total += Math.abs(Number(r.amount));
  }
  return total;
}

/**
 * Remaining amount on one installment — canonical Invariant-4 semantics:
 * uncleared (pending) funds reduce what the parent still owes but never
 * mark the tranche paid. This mirrors the BACKEND waterfall (`amount_due −
 * amount_paid − amount_pending`, migration 0034) and the Android
 * `Installment.remaining` — NOT the desktop's cleared-only variant.
 */
export function installmentRemainingAmount(inst: InstallmentRow): number {
  return clampNonNegative(
    Number(inst.amount_due) - Number(inst.amount_paid) - Number(inst.amount_pending ?? 0),
  );
}

/**
 * T-405 — the parent's OWN cross-year debt-aging analysis, derived from the
 * family's REAL installment rows + ledger rows (the same canonical inputs
 * the staff `compute_debt_aging_summary` RPC consumes — financial-rules
 * §15; the portal is read-only so it derives locally from the same facts,
 * exactly like `parentSummaryFromLedger` derives the balance).
 *
 * The outstanding in the result is the installment-basis §15 number
 * (Σ installmentRemainingAmount over unpaid rows) — the same amount the
 * staff Suivi des Dettes tab shows for the family.
 */
export function parentDebtAgingFromRows(
  installmentRows: readonly InstallmentRow[],
  ledgerRows: readonly LedgerEntryRow[],
  options: {
    parentId: string;
    academicYears?: readonly AcademicYearWindow[];
    now?: Date;
  },
): DebtAgingAnalysis {
  const entries = ledgerRows.map(ledgerEntryFromRow);
  const installments = installmentRows.map((row) => ({
    academicYearId: row.academic_year_id,
    id: row.id,
    parentId: row.parent_id,
    studentId: row.student_id ?? null,
    category: asPaymentCategory(row.category),
    label: row.label ?? `Tranche ${row.tranche_number}`,
    amountDue: Number(row.amount_due),
    amountPaid: Number(row.amount_paid),
    amountPending: Number(row.amount_pending ?? 0),
    dueDate: row.due_date,
    paidDate: row.paid_date ?? null,
    status: row.status,
  }));
  return computeDebtAgingAnalysis({
    parentId: options.parentId,
    installments,
    ledgerEntries: entries,
    academicYears: options.academicYears,
    now: options.now,
  });
}

// ─── Ledger presentation derivations (read-side, pure) ──────────────────────

/**
 * One ledger row prepared for the portal statement timeline.
 *
 * The ledger is the system's source of truth (INV-1): charges raise the
 * balance (+), payments/refunds lower it (−), adjustments move it either
 * way. `runningBalance` is the cumulative parent balance AFTER the entry,
 * replayed in chronological order — the same replay the canonical engine
 * performs, exposed for the statement view.
 */
export interface LedgerTimelineItem {
  readonly entry: LedgerEntryRow;
  /** Cumulative balance after this entry (chronological replay). */
  readonly runningBalance: number;
  /** ISO month bucket (YYYY-MM) for grouping in the UI. */
  readonly month: string;
}

/**
 * Build the chronological statement timeline with a running balance.
 * Entries are sorted by `at` ascending (stable: entry_number tiebreaker)
 * and the balance accumulates the SIGNED amount exactly as stored —
 * payment entries are negative in the wire format, so plain summation
 * matches the canonical balance replay.
 */
export function ledgerTimeline(rows: readonly LedgerEntryRow[]): LedgerTimelineItem[] {
  const sorted = [...rows].sort((a, b) => {
    const at = new Date(a.at).getTime() - new Date(b.at).getTime();
    if (at !== 0) return at;
    return (a.entry_number ?? a.id ?? "").localeCompare(b.entry_number ?? b.id ?? "");
  });
  let balance = 0;
  return sorted.map((row) => {
    balance += Number(row.amount);
    return {
      entry: row,
      runningBalance: balance,
      month: (row.at ?? "").slice(0, 7),
    };
  });
}

/**
 * Adjustment entries for the portal's Adjustments section.
 *
 * WHY: the dedicated `account_adjustments` table is empty in production —
 * every adjustment produced by the Excel import landed in `ledger_entries`
 * (entry_type='adjustment', 318 live rows). Reading the dead table left the
 * portal's Adjustments tab permanently blank; this derivation surfaces the
 * real rows. Newest first for display.
 */
export function ledgerAdjustmentEntries(
  rows: readonly LedgerEntryRow[]
): LedgerEntryRow[] {
  return rows
    .filter((r) => r.entry_type === "adjustment")
    .sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());
}

// ─── Academics ───────────────────────────────────────────────────────────────

export interface PortalAssessmentInput {
  readonly devoir1: number | null;
  readonly devoir2: number | null;
  readonly examen: number | null;
  /** T-347 (ADR-018): the contrôle-continu mark (null = not entered). */
  readonly cc?: number | null;
  readonly coefficient: number;
  readonly isExtracurricular: boolean;
  /**
   * T-347 (ADR-018): the entry-time component-weight snapshot (the recipe
   * in force when the marks were entered). Absent → the DEFAULT recipe
   * {1,1,2,0} — bit-identical to the historical engine.
   */
  readonly recipe?: GradingRecipe;
}

/**
 * Subject average for one assessment row — the recipe-aware canonical rule
 * (T-347 / ADR-018): Σ(mark×weight)/Σ(weight) over the positive-weight
 * components, each REQUIRED; integer-scaled cents (half-up, 2 decimals —
 * matches the SQL trigger of migration 0094 and the desktop/Android engines
 * bit-for-bit). With the DEFAULT recipe this is exactly (D1 + D2 + 2×Ex)/4.
 */
export function subjectAverageFor(assessment: PortalAssessmentInput): number | null {
  return computeSubjectAverageFromRecipe(
    assessment.devoir1,
    assessment.devoir2,
    assessment.examen,
    assessment.cc ?? null,
    assessment.recipe ?? DEFAULT_GRADING_RECIPE,
  );
}

/**
 * Overall GPA across assessments — coefficient-weighted, extracurricular
 * subjects excluded, null subject averages skipped (canonical INV: matches
 * SQL fn_calculate_student_term_gpa and both native engines).
 */
export function overallGpaFor(
  assessments: readonly PortalAssessmentInput[],
  fallbackStoredAverages?: readonly (number | null)[],
): number | null {
  const rows = assessments.map((a, i) => {
    const stored = fallbackStoredAverages?.[i];
    const recomputed = subjectAverageFor(a);
    // Prefer the canonical recomputation; fall back to the stored
    // subject_average for legacy rows where per-component marks are absent.
    const subjectAverage = recomputed ?? (stored != null ? stored : null);
    return {
      subjectAverage,
      coefficient: a.coefficient,
      isExtracurricular: a.isExtracurricular,
    };
  });
  return computeOverallGpa(rows);
}

/** Pass threshold — canonical default 10.00/20 (desktop DEFAULT_PASSING_GRADE). */
export const DEFAULT_PASSING_GRADE = 10.0;

export function isPassing(gpa: number | null, grade: number = DEFAULT_PASSING_GRADE): boolean {
  return gpa != null && gpa >= grade;
}

/**
 * Map an `assessments` row (with its joined subject) to the GPA input.
 * T-347 (ADR-018): the cc mark + the entry-time weight snapshots travel with
 * the row; the coefficient is the SNAPSHOT (history is never re-resolved);
 * a missing snapshot (legacy rows) falls back through the canonical legacy
 * layer — never a bare `?? 1` inline chain.
 */
export function assessmentGpaInput(
  row: Pick<
    AssessmentRow,
    | "devoir1" | "devoir2" | "examen" | "cc"
    | "coefficient" | "subject_average"
    | "coefficient_devoir1" | "coefficient_devoir2"
    | "coefficient_examen" | "coefficient_cc"
  >,
  subjectIsExtracurricular: boolean,
): PortalAssessmentInput {
  const legacy = resolveSubjectConfiguration({
    subject: { isExtracurricular: subjectIsExtracurricular },
    configurations: [],
  });
  const recipe: GradingRecipe | undefined =
    row.coefficient_devoir1 != null ||
    row.coefficient_devoir2 != null ||
    row.coefficient_examen != null ||
    row.coefficient_cc != null
      ? {
          devoir1: row.coefficient_devoir1 ?? DEFAULT_GRADING_RECIPE.devoir1,
          devoir2: row.coefficient_devoir2 ?? DEFAULT_GRADING_RECIPE.devoir2,
          examen: row.coefficient_examen ?? DEFAULT_GRADING_RECIPE.examen,
          cc: row.coefficient_cc ?? DEFAULT_GRADING_RECIPE.cc,
        }
      : undefined;
  return {
    devoir1: row.devoir1 ?? null,
    devoir2: row.devoir2 ?? null,
    examen: row.examen ?? null,
    cc: row.cc ?? null,
    coefficient: row.coefficient ?? legacy.coefficient,
    isExtracurricular: subjectIsExtracurricular,
    recipe,
  };
}

// ─── Attendance ──────────────────────────────────────────────────────────────

export type AttendanceStatus =
  | "present"
  | "absent_excused"
  | "absent_unexcused"
  | "late";

/**
 * Canonical attendance rate (0..1, 2-decimal rounding) — identical to the
 * desktop `calculateAttendanceRate` (present + late count as attended).
 * Returns a PERCENT (0..100) for direct portal display.
 */
export function attendanceRatePercent(
  records: readonly { status: AttendanceStatus | string }[],
): number {
  const mapped = records.map((r, i) => ({
    id: `att-${i}`,
    studentId: "s",
    classId: "c",
    date: "2026-01-01",
    session: "morning" as const,
    status: (r.status === "present" || r.status === "absent_excused"
      ? r.status
      : r.status === "absent_unexcused" ? "absent_unexcused" : "late") as AttendanceStatus,
    // T-049: AttendanceRecord carries audit fields the rate calculation
    // never reads — fill them with neutral placeholders.
    arrivalTime: null,
    note: null,
    recordedBy: "portal",
    recordedAt: "2026-01-01",
    syncedAt: null,
  }));
  return Math.round(calculateAttendanceRate(mapped) * 100);
}

// ─── Wire-code mappers (mirror Android Ledger.fromCode totals) ──────────────
const ENTRY_TYPES: readonly LedgerEntryType[] = [
  "charge",
  "payment",
  "adjustment",
  "refund",
  "reversal",
  "transfer",
];

const SOURCE_TYPES: readonly LedgerSourceType[] = [
  "installment",
  "payment",
  "expense",
  "adjustment",
  "refund",
  "bulk_import",
  "manual_entry",
];

const PAYMENT_STATUSES: readonly PaymentStatus[] = [
  "pending",
  "partial",
  "paid",
  "overdue",
  "refunded",
  "cancelled",
  "pending_clearance",
  "unpaid",
];

const PAYMENT_CATEGORIES: readonly PaymentCategory[] = [
  "tuition",
  "transport",
  "canteen",
  "uniform",
  "books",
  "extracurricular",
  "therapy_psychology",
  "therapy_speech",
  "second_apron",
  "parent_credit",
  "other",
];

const PAYMENT_METHODS: readonly PaymentMethod[] = ["cash", "check", "transfer"];

function asEntryType(v: string | null | undefined): LedgerEntryType {
  return ENTRY_TYPES.find((t) => t === v) ?? "charge";
}
function asSourceType(v: string | null | undefined): LedgerSourceType {
  return SOURCE_TYPES.find((t) => t === v) ?? "adjustment";
}
export function asPaymentStatus(v: string | null | undefined): PaymentStatus {
  return PAYMENT_STATUSES.find((s) => s === v) ?? "pending";
}
export function asPaymentCategory(v: string | null | undefined): PaymentCategory {
  return PAYMENT_CATEGORIES.find((c) => c === v) ?? "other";
}
function asPaymentMethod(v: string | null | undefined): PaymentMethod {
  return PAYMENT_METHODS.find((m) => m === v) ?? "cash";
}

/**
 * DISPLAY-level credit derivation for a parent (ADR-010 / T-104, DATA-009).
 *
 * VERBATIM PORT of the desktop's `displayParentCredit`
 * (elimtiyaz-desktop/src/domain/calc/ledger/balance.ts) — per AGENTS.md §9,
 * cross-platform display rules are ported verbatim with the source recorded.
 *
 * The canonical writer `collect_and_allocate_payment` books the FULL payment
 * entry AND a `parent_credit` adjustment on overpayment, so the raw ledger
 * balance double-counts the credit for canonical-path overpayments; the 0062
 * reconciliation deliberately did NOT materialize credit entries for
 * historical overpayers (raw negative balance exact there). Convention:
 * when the net position is a credit (outstanding < 0), BOOKED unallocated
 * credit wins when present; otherwise the raw negative balance is the credit.
 */
export function displayCredit(outstanding: number, unallocatedCredit: number): number {
  if (outstanding >= 0) return 0;
  return unallocatedCredit < 0 ? -unallocatedCredit : -outstanding;
}

/** Only the positive part is payable. Preserve the signed ledger for displayCredit and reconciliation. */
export function displayBalanceDue(outstanding: number): number {
  return Math.max(0, outstanding);
}
