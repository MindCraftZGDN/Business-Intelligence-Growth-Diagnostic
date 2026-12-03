const test = require("node:test");
const assert = require("node:assert/strict");
const core = require("../tools/bigo-core.js");

test("finance model computes the transparent sample case", () => {
  const r = core.calculateFinance({
    leads: 500,
    conversionPct: 6,
    averageOrderValue: 1000,
    variableCostPerOrder: 650,
    fixedCostsExMarketing: 8000,
    acquisitionCosts: 3000,
    newCustomers: 30,
    investment: 5000,
    additionalFixedPerPeriod: 500,
    additionalOrders: 10,
    periodMonths: 1
  });
  assert.equal(r.orders, 30);
  assert.equal(r.revenue, 30000);
  assert.equal(r.variableCosts, 19500);
  assert.equal(r.contribution, 10500);
  assert.equal(r.resultBeforeTaxAndUnmodelledItems, -500);
  assert.equal(r.cac, 100);
  assert.ok(Math.abs(r.breakEvenOrders - 31.4285714286) < 1e-8);
  assert.equal(r.incrementalContribution, 3500);
  assert.equal(r.incrementalNetPerPeriod, 3000);
  assert.equal(r.netAfterInitialInvestment, -2000);
  assert.equal(r.roiForSelectedPeriod, -0.4);
  assert.ok(Math.abs(r.paybackMonths - 5 / 3) < 1e-8);
});

test("legacy marketingSpend is accepted during migration", () => {
  const r = core.calculateFinance({
    marketingSpend: 1200,
    newCustomers: 12
  });
  assert.equal(r.acquisitionCosts, 1200);
  assert.equal(r.cac, 100);
});

test("CAC is unknown when new-customer attribution is unavailable", () => {
  const r = core.calculateFinance({
    leads: 100,
    conversionPct: 10,
    acquisitionCosts: 1200,
    newCustomers: 0
  });
  assert.equal(r.cac, null);
  assert.ok(r.warnings.some(x => x.includes("CAC не рассчитывается")));
});

test("break-even is not presented when contribution per order is non-positive", () => {
  const r = core.calculateFinance({
    averageOrderValue: 100,
    variableCostPerOrder: 120
  });
  assert.equal(r.breakEvenOrders, null);
});

test("invalid conversion is bounded and explicitly warned", () => {
  const r = core.calculateFinance({
    leads: 100,
    conversionPct: 125,
    averageOrderValue: 100
  });
  assert.equal(r.orders, 100);
  assert.ok(r.warnings.some(x => x.includes("ограничена 100%")));
});

test("negative inputs are bounded and warned", () => {
  const r = core.calculateFinance({
    leads: -10,
    conversionPct: 10,
    averageOrderValue: 100,
    variableCostPerOrder: 20,
    acquisitionCosts: -500
  });
  assert.equal(r.orders, 0);
  assert.equal(r.acquisitionCosts, 0);
  assert.ok(r.warnings.some(x => x.includes("ограничено нулём")));
});

test("critical risk blocks opportunity even with high scores", () => {
  const p = {
    impact: 5,
    evidence: 5,
    strategicFit: 5,
    feasibility: 5,
    urgency: 5,
    riskGate: "Критический риск"
  };
  const r = core.scoreOpportunity(p);
  assert.equal(r.score, null);
  assert.match(r.status, /Заблокировано/);
});

test("opportunity is not scored when risk gate has not been checked", () => {
  const p = {
    impact: 5,
    evidence: 5,
    strategicFit: 5,
    feasibility: 5,
    urgency: 5,
    riskGate: "Не оценён"
  };
  const r = core.scoreOpportunity(p);
  assert.equal(r.score, null);
  assert.match(r.status, /проверка рисков/);
});

test("opportunity gets a screening score only when scores and risk gate are complete", () => {
  const p = {
    impact: 4,
    evidence: 3,
    strategicFit: 5,
    feasibility: 4,
    urgency: 2,
    riskGate: "Нет критического риска"
  };
  const r = core.scoreOpportunity(p);
  assert.equal(r.score, 3.75);
  assert.equal(r.status, "Допущено к сравнению");
});

test("diagnostic coverage is not an average maturity score", () => {
  const rows = [
    { score: 4, evidence: "A — подтверждено" },
    { score: 2, evidence: "C — гипотеза" },
    { score: "", evidence: "D — неизвестно" }
  ];
  const r = core.diagnosticCoverage(rows);
  assert.equal(r.total, 9);
  assert.equal(r.filled, 2);
  assert.equal(r.evidenceReady, 1);
  assert.equal(r.unknown, 7);
});

test("not-applicable diagnostic areas count as processed but not evidence-backed", () => {
  const rows = [
    { score: "", applicability: "Не применима", evidence: "D — неизвестно" },
    { score: 3, applicability: "Применима", evidence: "B — хорошо подтверждено" }
  ];
  const r = core.diagnosticCoverage(rows);
  assert.equal(r.filled, 2);
  assert.equal(r.notApplicable, 1);
  assert.equal(r.evidenceReady, 1);
});

test("invalid diagnostic scores do not count as processed", () => {
  const rows = [
    { score: 0, evidence: "A — подтверждено" },
    { score: 6, evidence: "B — хорошо подтверждено" },
    { score: "not-a-score", evidence: "A — подтверждено" }
  ];
  const r = core.diagnosticCoverage(rows);
  assert.equal(r.filled, 0);
  assert.equal(r.evidenceReady, 0);
});

test("legacy diagnostic migration avoids averaging merged areas", () => {
  const legacy = [
    { score: 4, evidence: "B — хорошо подтверждено", note: "Стратегия", source: "Интервью" },
    { score: 3, evidence: "A — подтверждено", note: "Финансы", source: "P&L" },
    { score: 2, evidence: "C — гипотеза", note: "Маркетинг", source: "CRM" },
    { score: 4, evidence: "B — хорошо подтверждено", note: "Продажи", source: "CRM" },
    { score: 3, evidence: "B — хорошо подтверждено", note: "Операции", source: "SOP" },
    { score: 5, evidence: "A — подтверждено", note: "Команда", source: "Интервью" },
    { score: 4, evidence: "A — подтверждено", note: "Технологии", source: "IT" },
    { score: 5, evidence: "C — гипотеза", note: "AI", source: "Идеи" }
  ];
  const migrated = core.normalizeDiagnosticRows(legacy);
  assert.equal(migrated.length, 9);
  assert.equal(migrated[0].score, "4");
  assert.equal(migrated[1].score, "");
  assert.equal(migrated[2].score, "");
  assert.equal(migrated[3].score, "3");
  assert.equal(migrated[4].score, "");
  assert.match(migrated[4].note, /разные баллы/);
  assert.equal(migrated[5].score, "3");
  assert.equal(migrated[6].score, "5");
  assert.equal(migrated[7].score, "");
  assert.equal(migrated[8].score, "");
});

test("finance presence flags preserve an explicitly entered zero", () => {
  const raw = { acquisitionCosts: 0, newCustomers: 0, periodMonths: 1 };
  const flags = core.normalizeFinancePresence(raw, {
    acquisitionCosts: true,
    newCustomers: false
  });
  assert.equal(flags.acquisitionCosts, true);
  assert.equal(flags.newCustomers, false);
  assert.equal(flags.leads, false);
  assert.equal(flags.periodMonths, true);
});

test("legacy finance presence is inferred conservatively", () => {
  const flags = core.normalizeFinancePresence({
    leads: 0,
    conversionPct: 12,
    marketingSpend: 900,
    period: 1
  }, {});
  assert.equal(flags.leads, false);
  assert.equal(flags.conversionPct, true);
  assert.equal(flags.acquisitionCosts, true);
  assert.equal(flags.periodMonths, true);
});

test("schema v4 JSON backup passes strict import validation", () => {
  const financeProvided = Object.fromEntries(core.FINANCE_INPUT_KEYS.map(key => [key, false]));
  financeProvided.leads = true;
  financeProvided.conversionPct = true;
  financeProvided.averageOrderValue = true;
  const payload = {
    schemaVersion: 4,
    data: {
      schemaVersion: 4,
      diagnostic: Array.from({ length: 9 }, () => ({
        score: "",
        applicability: "Применима",
        evidence: "D — неизвестно",
        note: "",
        source: ""
      })),
      finance: { ...core.DEFAULT_FINANCE, leads: 0, conversionPct: 0, averageOrderValue: 0 },
      financeProvided,
      priorities: [],
      initiatives: [],
      decisions: []
    }
  };
  const result = core.validateImportPayload(payload);
  assert.equal(result.valid, true);
  assert.deepEqual(result.errors, []);
  assert.equal(result.schemaVersion, 4);
  assert.equal(result.counts.diagnostic, 9);
});

test("schema v3 backup remains importable and reports migration ambiguity", () => {
  const payload = {
    schemaVersion: 3,
    data: {
      schemaVersion: 3,
      diagnostic: Array.from({ length: 9 }, () => ({})),
      finance: { ...core.DEFAULT_FINANCE, periodMonths: 1 },
      priorities: [],
      initiatives: []
    }
  };
  const result = core.validateImportPayload(payload);
  assert.equal(result.valid, true);
  assert.ok(result.warnings.some(message => message.includes("старых финансовых нулей")));
  assert.ok(result.warnings.some(message => message.includes("журнал решений")));
});

test("import validation rejects unsafe structures and invalid numeric fields", () => {
  const payload = {
    schemaVersion: 4,
    data: {
      schemaVersion: 4,
      diagnostic: Array.from({ length: 9 }, () => ({})),
      finance: { ...core.DEFAULT_FINANCE, leads: { unexpected: true } },
      financeProvided: Object.fromEntries(core.FINANCE_INPUT_KEYS.map(key => [key, false])),
      priorities: [{ id: "same" }, { id: "same", riskGate: "maybe" }],
      initiatives: [],
      decisions: []
    }
  };
  const result = core.validateImportPayload(payload);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some(message => message.includes("finance.leads")));
  assert.ok(result.errors.some(message => message.includes("повторяется идентификатор")));
  assert.ok(result.errors.some(message => message.includes("riskGate")));
});

test("import validation rejects future and inconsistent schema versions", () => {
  const baseData = {
    diagnostic: Array.from({ length: 9 }, () => ({})),
    finance: { ...core.DEFAULT_FINANCE },
    financeProvided: Object.fromEntries(core.FINANCE_INPUT_KEYS.map(key => [key, false])),
    priorities: [],
    initiatives: [],
    decisions: []
  };
  const future = core.validateImportPayload({ schemaVersion: 5, data: baseData });
  assert.equal(future.valid, false);
  assert.ok(future.errors.some(message => message.includes("более новой версией")));
  const mismatch = core.validateImportPayload({ schemaVersion: 4, data: { ...baseData, schemaVersion: 3 } });
  assert.equal(mismatch.valid, false);
  assert.ok(mismatch.errors.some(message => message.includes("не совпадают")));
});

test("import validation returns a clear error for a null data block", () => {
  const result = core.validateImportPayload({ schemaVersion: 4, data: null });
  assert.equal(result.valid, false);
  assert.ok(result.errors.some(message => message.includes("data")));
});

test("import validation rejects non-object collection records", () => {
  const payload = {
    schemaVersion: 4,
    data: {
      schemaVersion: 4,
      diagnostic: Array.from({ length: 9 }, () => ({})),
      finance: { ...core.DEFAULT_FINANCE },
      financeProvided: Object.fromEntries(core.FINANCE_INPUT_KEYS.map(key => [key, false])),
      priorities: [null],
      initiatives: [],
      decisions: []
    }
  };
  const result = core.validateImportPayload(payload);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some(message => message.includes("priorities[0]")));
});

test("invalid legacy score values are not migrated as a maturity rating", () => {
  const legacy = Array.from({ length: 8 }, () => ({
    score: null,
    evidence: "D — неизвестно"
  }));
  const migrated = core.normalizeDiagnosticRows(legacy);
  assert.equal(migrated[0].score, "");
});
