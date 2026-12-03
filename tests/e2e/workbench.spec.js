const { test, expect } = require("@playwright/test");
const fs = require("node:fs/promises");
const path = require("node:path");

const APP_PATH = "/tools/bi-go-workbench.html";
const STORAGE_KEY = "bigo_workbench_alpha_v4";

async function openWorkbench(page) {
  await page.goto(APP_PATH);
  await expect(page.getByRole("heading", { name: "BI&GO Workbench" })).toBeVisible();
}

async function createInitiative(page, name = "Проверка первого ответа") {
  await page.locator('[data-tab="initiatives"]').click();
  await page.locator("#i-name").fill(name);
  await page.locator("#i-owner").fill("Руководитель внедрения");
  await page.locator("#i-benefit-owner").fill("Руководитель процесса");
  await page.locator("#i-metric").fill("Время первого ответа, минут");
  await page.locator("#i-baseline").fill("30 минут");
  await page.locator("#i-target").fill("10 минут");
  await page.locator("#add-initiative").click();
  await expect(page.locator("#initiative-table")).toContainText(name);
}

test.describe("BI&GO Workbench — браузерные пользовательские сценарии", () => {
  test("страница открывается, вкладки переключаются, ошибок JavaScript нет", async ({ page }) => {
    const pageErrors = [];
    page.on("pageerror", error => pageErrors.push(error.message));

    await openWorkbench(page);
    await expect(page.locator("#overview")).toHaveClass(/active/);

    const tabs = [
      ["diagnostic", "Диагностика"],
      ["finance", "Экономика"],
      ["opportunities", "Возможности"],
      ["initiatives", "Инициативы и выгоды"],
      ["decisions", "Журнал решений"],
      ["overview", "Обзор"]
    ];

    for (const [tabId, label] of tabs) {
      await page.locator(`[data-tab="${tabId}"]`).click();
      await expect(page.locator(`#${tabId}`)).toHaveClass(/active/);
      await expect(page.locator(`[data-tab="${tabId}"]`)).toHaveAttribute("aria-selected", "true");
    }

    expect(pageErrors).toEqual([]);
  });

  test("финансовый экран различает незаполненные поля и явно введённые нули", async ({ page }) => {
    await openWorkbench(page);
    await page.locator('[data-tab="finance"]').click();

    const revenueRow = page.locator("#finance-results .metric").filter({
      hasText: "Расчётная выручка"
    });
    await expect(revenueRow.locator("strong")).toHaveText("недостаточно данных");
    await expect(page.locator("#ov-revenue")).toHaveText("—");

    await page.locator("#f-leads").fill("0");
    await page.locator("#f-conv").fill("0");
    await page.locator("#f-aov").fill("0");

    await expect(revenueRow.locator("strong")).not.toHaveText("недостаточно данных");
    await expect(revenueRow.locator("strong")).toContainText("0");

    const flags = await page.evaluate(key => {
      const state = JSON.parse(localStorage.getItem(key));
      return state.financeProvided;
    }, STORAGE_KEY);
    expect(flags.leads).toBe(true);
    expect(flags.conversionPct).toBe(true);
    expect(flags.averageOrderValue).toBe(true);

    await page.reload();
    await page.locator('[data-tab="finance"]').click();
    await expect(page.locator("#f-leads")).toHaveValue("0");
    await expect(page.locator("#f-conv")).toHaveValue("0");
    await expect(page.locator("#f-aov")).toHaveValue("0");
    await expect(page.locator("#finance-results .metric").filter({
      hasText: "Расчётная выручка"
    }).locator("strong")).not.toHaveText("недостаточно данных");
  });

  test("оценка диагностики сохраняется после перезагрузки страницы", async ({ page }) => {
    await openWorkbench(page);
    await page.locator('[data-tab="diagnostic"]').click();
    await page.locator("#diag-score-0").selectOption("4");

    await expect.poll(async () => {
      return page.evaluate(key => {
        const state = JSON.parse(localStorage.getItem(key));
        return state.diagnostic[0].score;
      }, STORAGE_KEY);
    }).toBe("4");

    await page.reload();
    await page.locator('[data-tab="diagnostic"]').click();
    await expect(page.locator("#diag-score-0")).toHaveValue("4");
    await expect(page.locator("#ov-coverage")).toHaveText("1/9");
  });

  test("нельзя отметить выгоду подтверждённой без Actual, источника и даты", async ({ page }) => {
    await openWorkbench(page);
    await createInitiative(page);

    const benefitStatus = page.locator('select[data-benefit]');
    let benefitGuardMessage = "";
    page.once("dialog", async dialog => {
      benefitGuardMessage = dialog.message();
      await dialog.accept();
    });
    await benefitStatus.selectOption("Realized");
    expect(benefitGuardMessage).toContain("Actual");
    await expect(benefitStatus).toHaveValue("Planned");

    await page.locator('input[data-actual]').fill("8");
    await page.locator('input[data-actual]').blur();
    await page.locator('input[data-actual-source]').fill("CRM, недельный отчёт");
    await page.locator('input[data-actual-source]').blur();
    await page.locator('input[data-actual-date]').fill("2026-12-03");
    await page.locator('input[data-actual-date]').blur();

    await benefitStatus.selectOption("Realized");
    await expect(benefitStatus).toHaveValue("Realized");
    await page.reload();
    await page.locator('[data-tab="initiatives"]').click();
    await expect(page.locator('select[data-benefit]')).toHaveValue("Realized");
    await expect(page.locator('input[data-actual]')).toHaveValue("8");
  });

  test("JSON v4 экспортируется, невалидный импорт отклоняется, валидный импорт заменяет данные после подтверждения", async ({ page }, testInfo) => {
    await openWorkbench(page);
    await createInitiative(page, "Существующая инициатива");

    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.locator("#export-json").click()
    ]);
    expect(download.suggestedFilename()).toBe("bigo-backup-v4.json");

    const backupPath = testInfo.outputPath("bigo-backup-v4.json");
    await download.saveAs(backupPath);
    const backup = JSON.parse(await fs.readFile(backupPath, "utf8"));
    expect(backup.schemaVersion).toBe(4);
    expect(backup.data.schemaVersion).toBe(4);
    expect(backup.data.financeProvided).toBeTruthy();
    expect(backup.data.initiatives[0].name).toBe("Существующая инициатива");

    const invalidPath = testInfo.outputPath("invalid.json");
    await fs.writeFile(invalidPath, "{ invalid json", "utf8");

    let invalidImportMessage = "";
    page.once("dialog", async dialog => {
      invalidImportMessage = dialog.message();
      await dialog.accept();
    });
    await page.locator("#import-file").setInputFiles(invalidPath);
    await expect.poll(() => invalidImportMessage).toContain("Не удалось импортировать JSON");
    await expect(page.locator("#initiative-table")).toContainText("Существующая инициатива");

    backup.data.initiatives = [{
      id: "e2e-imported-initiative",
      name: "Импортированная инициатива",
      owner: "Владелец внедрения",
      benefitOwner: "Владелец выгоды",
      goal: "Проверка импорта",
      metric: "Число ошибок импорта",
      baseline: "1",
      target: "0",
      actual: "",
      actualSource: "",
      actualDate: "",
      due: "",
      budget: 0,
      status: "Запланировано",
      benefitStatus: "Planned"
    }];

    const validPath = testInfo.outputPath("valid-v4.json");
    await fs.writeFile(validPath, JSON.stringify(backup), "utf8");

    const importDialogs = [];
    page.on("dialog", async dialog => {
      importDialogs.push({ type: dialog.type(), message: dialog.message() });
      await dialog.accept();
    });
    await page.locator("#import-file").setInputFiles(validPath);
    await expect(page.locator("#initiative-table")).toContainText("Импортированная инициатива");
    expect(importDialogs.some(item => item.type === "confirm" && item.message.includes("Версия источника: 4"))).toBe(true);
    expect(importDialogs.some(item => item.type === "alert" && item.message.includes("Импорт завершён"))).toBe(true);

    await page.reload();
    await page.locator('[data-tab="initiatives"]').click();
    await expect(page.locator("#initiative-table")).toContainText("Импортированная инициатива");
    await expect(page.locator("#initiative-table")).not.toContainText("Существующая инициатива");
  });

  test("повреждённое локальное хранилище сохраняется в резервную копию и показывает предупреждение", async ({ page }) => {
    await page.addInitScript(key => {
      localStorage.setItem(key, "{ broken json");
    }, STORAGE_KEY);

    await openWorkbench(page);
    await expect(page.getByRole("alert")).toContainText("Не удалось прочитать локальную запись");

    const recovery = await page.evaluate(key => localStorage.getItem("bigo_workbench_recovery_backup_" + key), STORAGE_KEY);
    expect(recovery).toBe("{ broken json");
    await expect(page.locator("#ov-coverage")).toHaveText("0/9");
  });

  test("полный сброс требует подтверждения и очищает профиль", async ({ page }) => {
    await openWorkbench(page);
    await page.locator('[data-tab="diagnostic"]').click();
    await page.locator("#diag-score-0").selectOption("5");

    page.once("dialog", async dialog => {
      expect(dialog.type()).toBe("confirm");
      expect(dialog.message()).toContain("Удалить все локальные данные");
      await dialog.accept();
    });
    await page.locator("#reset").click();

    await expect(page.locator("#ov-coverage")).toHaveText("0/9");
    await page.locator('[data-tab="diagnostic"]').click();
    await expect(page.locator("#diag-score-0")).toHaveValue("");
  });

  test("интерфейс не создаёт горизонтальный overflow на узком экране", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openWorkbench(page);
    const dimensions = await page.evaluate(() => ({
      viewport: document.documentElement.clientWidth,
      document: document.documentElement.scrollWidth
    }));
    expect(dimensions.document).toBeLessThanOrEqual(dimensions.viewport);
  });
});
