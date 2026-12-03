const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

test("Workbench HTML contains and parses its inline JavaScript", () => {
  const htmlPath = path.join(__dirname, "..", "tools", "bi-go-workbench.html");
  const html = fs.readFileSync(htmlPath, "utf8");
  assert.match(html, /<html lang="ru">/);
  assert.match(html, /<script src="\.\/bigo-core\.js"><\/script>/);

  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.equal(scripts.length, 1, "Expected exactly one inline application script");
  assert.doesNotThrow(() => new Function(scripts[0][1]));
});

test("Workbench includes all core section containers and the expected schema version", () => {
  const htmlPath = path.join(__dirname, "..", "tools", "bi-go-workbench.html");
  const html = fs.readFileSync(htmlPath, "utf8");
  for (const id of ["overview", "diagnostic", "finance", "opportunities", "initiatives", "decisions"]) {
    assert.match(html, new RegExp('id="' + id + '"'));
  }
  assert.match(html, /bigo_workbench_alpha_v4/);
  assert.match(html, /schemaVersion:4/);
  assert.match(html, /Core\.validateImportPayload\(obj\)/);
  assert.match(html, /file\.size>BACKUP_MAX_ENVELOPE_BYTES/);
  assert.match(html, /financeProvided/);
  assert.match(html, /недостаточно данных/);
});

test("Workbench element references resolve to existing HTML ids", () => {
  const htmlPath = path.join(__dirname, "..", "tools", "bi-go-workbench.html");
  const html = fs.readFileSync(htmlPath, "utf8");
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map(x => x[1]));
  const refs = [...scripts[0][1].matchAll(/\bel\("([^"]+)"\)/g)].map(x => x[1]);
  const missing = [...new Set(refs.filter(id => !ids.has(id)))];
  assert.deepEqual(missing, []);
  const idList = [...html.matchAll(/\bid="([^"]+)"/g)].map(x => x[1]);
  const duplicates = idList.filter((id, index) => idList.indexOf(id) !== index);
  assert.deepEqual([...new Set(duplicates)], []);
});


test("Workbench tabs expose an accessible ARIA tablist and panel relationship", () => {
  const htmlPath = path.join(__dirname, "..", "tools", "bi-go-workbench.html");
  const html = fs.readFileSync(htmlPath, "utf8");

  assert.match(html, /class="tabs" role="tablist"[^>]*aria-label="Разделы Workbench"/);
  const tabs = [...html.matchAll(/<button class="tab[^"]*" id="tab-([^"]+)"[^>]*role="tab"[^>]*aria-controls="([^"]+)"[^>]*aria-selected="(true|false)"[^>]*tabindex="(-?1|0)" data-tab="([^"]+)"/g)];
  assert.equal(tabs.length, 6, "Все шесть разделов должны быть доступны как вкладки.");

  for (const [, tabId, panelId, , , dataTab] of tabs) {
    assert.equal(tabId, dataTab);
    const panel = new RegExp('<section class="panel(?: active)?" id="' + panelId + '" role="tabpanel" aria-labelledby="tab-' + tabId + '" tabindex="0">');
    assert.match(html, panel);
  }

  assert.match(html, /event\.key==="ArrowRight"/);
  assert.match(html, /event\.key==="ArrowLeft"/);
  assert.match(html, /event\.key==="Home"/);
  assert.match(html, /event\.key==="End"/);
});


test("Workbench exposes encrypted backup controls and bounded Web Crypto settings", () => {
  const htmlPath = path.join(__dirname, "..", "tools", "bi-go-workbench.html");
  const html = fs.readFileSync(htmlPath, "utf8");
  assert.match(html, /id="export-encrypted-json"/);
  assert.match(html, /id="backup-passphrase-dialog"/);
  assert.match(html, /BACKUP_PBKDF2_ITERATIONS=600000/);
  assert.match(html, /name:"AES-GCM",length:256/);
  assert.match(html, /name:"PBKDF2",salt,iterations:BACKUP_PBKDF2_ITERATIONS,hash:"SHA-256"/);
  assert.ok(html.includes("BACKUP_MAX_PLAINTEXT_BYTES=5*1024*1024"));
  assert.ok(html.includes("BACKUP_MAX_ENVELOPE_BYTES=7*1024*1024"));
});
