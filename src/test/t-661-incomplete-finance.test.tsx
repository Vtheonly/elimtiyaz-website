import { expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { FinancialView } from "@/features/financial/financial-view";

const retry = vi.hoisted(() => vi.fn());
vi.mock("@/app/providers/auth-provider", () => ({
  useAuth: () => ({ parent: { id: "family", first_name: "Test", last_name: "Family" }, children: [] }),
}));
vi.mock("@/lib/i18n/use-t", () => ({ useT: () => ({ t: (key: string) => key }) }));
vi.mock("@/lib/hooks/use-realtime", () => ({ useFinancialRealtime: vi.fn() }));
vi.mock("@/lib/hooks/portal-queries", () => ({
  useLedgerEntries: () => ({ isError: true, error: { code: "55000" }, refetch: retry }),
  useInstallments: () => ({ data: [], refetch: vi.fn() }),
  usePayments: () => ({ data: [{ id: "cached" }], refetch: vi.fn() }),
  useDebtYears: () => ({}),
  useClassesByIds: () => ({}),
  usePricingCatalog: () => ({}),
}));

it("withholds settled KPIs and statement download while the ledger is unavailable", () => {
  render(<FinancialView />);
  expect(screen.getByText("common.error.title")).toBeTruthy();
  expect(screen.queryByText("finance.balance.settled")).toBeNull();
  fireEvent.click(screen.getByRole("button"));
  expect(retry).toHaveBeenCalledOnce();
});
