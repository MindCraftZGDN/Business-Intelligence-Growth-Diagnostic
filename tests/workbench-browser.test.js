"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const core = require("../tools/bigo-core.js");

let chromium = null;
try {
  ({ chromium } = require("playwright"));
} catch {
  // Playwright is optional for the fast Node-only suite; CI installs it in the browser job.
}

if (!chromium) {
  test("Workbench browser E2E prerequisites", { skip: "Playwright не установлен; браузерные сценарии выполняются отдельной CI-задачей." }, () => {});
} else {
  const toolsDir = path.join(__dirname, "..", "tools");
  let server;
  let browser;
  let baseUrl;

  test.before(async () => {
    server = http.createServer((req, res) => {
      const pathname = new URL(req.url, "http://127.0.0.1").pathname;
      const files = {
        "/bi-go-workbench.html": ["bi-go-workbench.html", "text/html; charset=utf-8"],
        "/bigo-core.js": ["bigo-core.js", "text/javascript; charset=utf-8"]
      };
      const entry = files[pathname];
      if (!entry) {
        res.writeHead(404);
        res.end("Not found");
        return;
      }
      fs.readFile(path.join(toolsDir, entry[0]), (error, content) => {
        if (error) {
          res.writeHead(500);
          res.end("Unable to read test fixture");
          return;
        }
        res.writeHead(200, { "content-type": entry[1], "cache-control": "no-store" });
        res.end(content);
      });
    });

    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    baseUrl = "http://127.0.0.1:" + address.port;
    browser = await chromium.launch({ headless: true });
  });

  test.after(async () => {
    if (browser) await browser.close();
    if (server) await new Promise(resolve => server.close(resolve));
  });

  async function withPage(run, beforeNavigation) {
    const context = await browser.newContext({ acceptDownloads: true });
    const page = await context.newPage();
    const pageErrors = [];
    page.on("pageerror", error => pageErrors.push(error.message));
    try {
      if (beforeNavigation) await beforeNavigation(context, page);
      await page.goto(baseUrl + "/bi-go-workbench.html", { waitUntil: "load" });
      await page.locator("header h1").waitFor({ state: "visible" });
      await run(page);
      assert.deepEqual(pageErrors, [], "Необработанные ошибки браузера: " + pageErrors.join("\n"));
    } finally {
      await context.close();
    }
  }

  test("Workbench загружается, пустые финансы не маскируются нулями, введённый ноль считается заполненным", async () => {
    await withPage(async page => {
      assert.equal(await page.locator("header h1").innerText(), "BI&GO Workbench");
      await page.locator('button[data-tab="finance"]').click();

      const initial = await page.locator("#finance-results").innerText();
      assert.match(initial, /недостаточно данных/i);

      await page.locator("#f-leads").fill("0");
      await page.locator("#f-conv").fill("0");
      await page.locator("#f-aov").fill("0");

      const revenueRow = page.locator("#finance-results .metric").filter({ hasText: "Расчётная выручка" });
      const revenue = await revenueRow.locator("strong").innerText();
      assert.match(revenue, /0/, "Явно введённые нули должны дать нулевую выручку, а не сообщение о нехватке данных.");

      const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("bigo_workbench_alpha_v4")));
      assert.equal(saved.financeProvided.leads, true);
      assert.equal(saved.financeProvided.conversionPct, true);
      assert.equal(saved.financeProvided.averageOrderValue, true);
      assert.equal(saved.finance.leads, 0);
    });
  });

  test("JSON-экспорт сохраняет схему v4 и признаки явно введённых нулей", async () => {
    await withPage(async page => {
      await page.locator('button[data-tab="finance"]').click();
      await page.locator("#f-leads").fill("0");
      await page.locator("#f-conv").fill("0");
      await page.locator("#f-aov").fill("0");

      const downloadPromise = page.waitForEvent("download");
      await page.locator("#export-json").click();
      const download = await downloadPromise;
      assert.equal(download.suggestedFilename(), "bigo-backup-v4.json");

      const stream = await download.createReadStream();
      assert.ok(stream, "Поток скачивания резервной копии должен быть доступен.");
      const chunks = [];
      for await (const chunk of stream) chunks.push(chunk);
      const backup = JSON.parse(Buffer.concat(chunks).toString("utf8"));

      assert.equal(backup.schemaVersion, 4);
      assert.equal(backup.data.schemaVersion, 4);
      assert.equal(backup.data.finance.leads, 0);
      assert.equal(backup.data.financeProvided.leads, true);
      assert.equal(backup.data.financeProvided.conversionPct, true);
      assert.equal(backup.data.financeProvided.averageOrderValue, true);
    });
  });

  test("Финансовые данные переживают перезагрузку страницы", async () => {
    await withPage(async page => {
      await page.locator('button[data-tab="finance"]').click();
      await page.locator("#f-leads").fill("12");
      await page.locator("#f-conv").fill("50");
      await page.locator("#f-aov").fill("25");

      await page.reload({ waitUntil: "load" });
      await page.locator('button[data-tab="finance"]').click();

      assert.equal(await page.locator("#f-leads").inputValue(), "12");
      assert.equal(await page.locator("#f-conv").inputValue(), "50");
      assert.equal(await page.locator("#f-aov").inputValue(), "25");
      const revenueRow = page.locator("#finance-results .metric").filter({ hasText: "Расчётная выручка" });
      assert.match(await revenueRow.locator("strong").innerText(), /150/);
    });
  });

  test("Импорт схемы v3 мигрирует старые нули как неопределённые", async () => {
    const legacy = {
      schemaVersion: 3,
      exportedAt: "2026-01-01T00:00:00.000Z",
      data: {
        schemaVersion: 3,
        diagnostic: Array.from({ length: 9 }, () => ({
          score: "",
          applicability: "Применима",
          evidence: "D — неизвестно",
          note: "",
          source: ""
        })),
        finance: {
          ...core.DEFAULT_FINANCE,
          leads: 0,
          conversionPct: 0,
          averageOrderValue: 0,
          periodMonths: 1
        },
        priorities: [],
        initiatives: [],
        decisions: []
      }
    };
    assert.equal(core.validateImportPayload(legacy).valid, true, "Тестовый legacy-файл должен соответствовать контракту v3.");

    await withPage(async page => {
      const dialogs = [];
      page.on("dialog", async dialog => {
        dialogs.push({ type: dialog.type(), message: dialog.message() });
        await dialog.accept();
      });

      await page.locator("#import-file").setInputFiles({
        name: "legacy-v3.json",
        mimeType: "application/json",
        buffer: Buffer.from(JSON.stringify(legacy))
      });

      await page.waitForFunction(() => {
        const raw = localStorage.getItem("bigo_workbench_alpha_v4");
        if (!raw) return false;
        const saved = JSON.parse(raw);
        return saved.schemaVersion === 4 && saved.financeProvided.leads === false;
      });

      assert.ok(dialogs.some(item => item.message.includes("Проверка структуры пройдена")));
      assert.ok(dialogs.some(item => item.message.includes("Импорт завершён")));
      await page.locator('button[data-tab="finance"]').click();
      assert.equal(await page.locator("#f-leads").inputValue(), "");
      assert.match(await page.locator("#finance-results").innerText(), /недостаточно данных/i);
    });
  });

  test("Некорректный JSON не заменяет текущее локальное состояние", async () => {
    await withPage(async page => {
      await page.locator('button[data-tab="finance"]').click();
      await page.locator("#f-leads").fill("100");
      const before = await page.evaluate(() => localStorage.getItem("bigo_workbench_alpha_v4"));

      const dialogPromise = page.waitForEvent("dialog");
      await page.locator("#import-file").setInputFiles({
        name: "invalid.json",
        mimeType: "application/json",
        buffer: Buffer.from(JSON.stringify({ schemaVersion: 4, data: null }))
      });
      const dialog = await dialogPromise;
      assert.equal(dialog.type(), "alert");
      assert.match(dialog.message(), /Не удалось импортировать JSON/);
      await dialog.accept();

      const after = await page.evaluate(() => localStorage.getItem("bigo_workbench_alpha_v4"));
      assert.equal(after, before, "При отклонённом импорте существующая запись должна остаться неизменной.");
      assert.equal(await page.locator("#f-leads").inputValue(), "100");
    });
  });

  test("Повреждённое локальное хранилище сохраняется в recovery backup и показывает предупреждение", async () => {
    await withPage(async page => {
      const warning = await page.locator('main [role="alert"]').innerText();
      assert.match(warning, /Не удалось прочитать локальную запись/);
      const backup = await page.evaluate(() => localStorage.getItem("bigo_workbench_recovery_backup_bigo_workbench_alpha_v4"));
      assert.equal(backup, "{broken-json");
    }, async context => {
      await context.addInitScript(() => {
        localStorage.setItem("bigo_workbench_alpha_v4", "{broken-json");
      });
    });
  });
}
