import { test, expect } from "./fixtures.mjs";
import { emptyData } from "../src/domain/model.ts";

test("expense trend connects monthly totals and respects manual overrides and refunds", async ({
  page,
}) => {
  const response = await page.request.get("/api/household");
  const state = await response.json();
  const data = emptyData();
  data.categories = [{ id: "groceries", name: "Groceries" }];
  data.monthlyExpenses = [
    {
      id: "manual",
      month: "2026-09",
      categoryId: "groceries",
      amount: 10000,
      note: "",
    },
  ];
  data.payments = [
    {
      id: "overridden",
      date: "2026-09-10",
      description: "Shop",
      amount: 90000,
      direction: "debit",
      categoryId: "groceries",
    },
    {
      id: "expense",
      date: "2026-10-10",
      description: "Shop",
      amount: 25000,
      direction: "debit",
      categoryId: "groceries",
    },
    {
      id: "refund",
      date: "2026-10-11",
      description: "Refund",
      amount: 5000,
      direction: "credit",
      refund: true,
      categoryId: "groceries",
    },
  ];
  const saved = await page.request.put("/api/household", {
    headers: {
      Origin: "http://127.0.0.1:5173",
      "If-Match": `"${state.revision}"`,
    },
    data: { data },
  });
  expect(saved.ok()).toBe(true);
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "Main navigation" })
    .getByRole("button", { name: "Expenses", exact: true })
    .click();
  const chart = page.getByRole("img", {
    name: "Monthly expense totals over time",
  });
  await expect(chart).toBeVisible();
  await expect(chart.locator(".recharts-area-curve")).toHaveAttribute("d", /L/);
  const dots = chart.locator(".recharts-area-dot");
  await expect(dots).toHaveCount(2);
  await dots.nth(0).hover();
  await expect(chart.locator(".chart-tip")).toContainText("100");
  await dots.nth(1).hover();
  await expect(chart.locator(".chart-tip")).toContainText("200");
  await page.getByLabel("Expense month", { exact: true }).fill("2026-09");
  await expect(dots).toHaveCount(2);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect
    .poll(() => page.evaluate(() => document.body.scrollWidth <= innerWidth))
    .toBe(true);
});
