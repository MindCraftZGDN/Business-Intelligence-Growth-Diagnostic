const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return walk(full);
    return [full];
  });
}

test("README internal relative links resolve to repository paths", () => {
  const readme = fs.readFileSync(path.join(root, "README.md"), "utf8");
  const links = [...readme.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)].map(x => x[1]);
  const missing = links.filter(link => {
    if (!link || /^(https?:|mailto:)/i.test(link)) return false;
    const filePart = link.split("#")[0];
    if (!filePart) return false;
    return !fs.existsSync(path.resolve(root, filePart));
  });
  assert.deepEqual(missing, []);
});

test("Public repository does not include common credentials or private pilot identifiers", () => {
  const roots = ["README.md", "CHANGELOG.md", "CONTRIBUTING.md", "docs", "references", "templates", "tools", "tests", ".github"];
  const files = roots.flatMap(p => {
    const full = path.join(root, p);
    return fs.existsSync(full) ? (fs.statSync(full).isDirectory() ? walk(full) : [full]) : [];
  });
  const secretPattern = /github_pat_[A-Za-z0-9_]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/i;
  const privatePatterns = [
    new RegExp(["Дверная", "Марка"].join("\\s+"), "i"),
    new RegExp(["PRO", "ТЕБЯ"].join(""), "i"),
    new RegExp(["Артемий", "Данилов"].join("\\s+"), "i")
  ];
  const violations = [];
  for (const file of files) {
    const content = fs.readFileSync(file, "utf8");
    if (secretPattern.test(content)) violations.push(path.relative(root, file) + ": credential-like string");
    if (privatePatterns.some(pattern => pattern.test(content))) violations.push(path.relative(root, file) + ": private pilot / person identifier");
  }
  assert.deepEqual(violations, []);
});
