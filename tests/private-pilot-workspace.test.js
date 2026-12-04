const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const {
  TEMPLATE_FILES,
  DIRECTORY_PATHS,
  resolveNewWorkspace,
  createWorkspace
} = require("../tools/init-private-pilot-workspace.js");
const { parseCsv, AREA_LABELS } = require("../tools/compare-pilot-assessments.js");

const ROOT = path.join(__dirname, "..");

function makeParent() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "bigo-private-parent-"));
}

test("creates a private workspace outside the public repository from blank templates", () => {
  const parent = makeParent();
  const destination = path.join(parent, "pilot-workspace");
  try {
    const result = createWorkspace(destination, { repoRoot: ROOT });
    assert.equal(result.workspacePath, destination);
    assert.equal(result.directories.length, DIRECTORY_PATHS.length);
    assert.equal(result.files.length, TEMPLATE_FILES.length + 6);
    assert.ok(fs.existsSync(path.join(destination, "README.md")));
    assert.ok(fs.existsSync(path.join(destination, ".gitignore")));
    assert.equal(
      fs.readFileSync(path.join(destination, ".gitignore"), "utf8"),
      [
        "# Private pilot material is ignored by default.",
        "/*",
        "!/README.md",
        "!/.gitignore",
        ""
      ].join("\n")
    );
    const workspaceReadme = fs.readFileSync(path.join(destination, "README.md"), "utf8");
    assert.match(workspaceReadme, /не полноценная система разграничения доступа|не является.*контроль доступа/i);
    assert.match(workspaceReadme, /```bash/);
    assert.match(workspaceReadme, /```powershell/);
    assert.match(workspaceReadme, /TRUSTED_MANIFEST_SHA256/);
    assert.match(workspaceReadme, /TRUSTED_CUSTODY_SHA256/);
    assert.match(workspaceReadme, /BIGO_REPO/);
    assert.match(workspaceReadme, /diagnostic/);
    assert.match(workspaceReadme, /prioritization/);
    assert.match(workspaceReadme, /harden-private-pilot-workspace\\.ps1/);
    assert.match(workspaceReadme, /NTFS DACL/i);
    assert.ok(fs.existsSync(path.join(ROOT, "tools/harden-private-pilot-workspace.ps1")));
    const markdownFenceLines = workspaceReadme.split(/\r?\n/)
      .filter(line => line.startsWith("```"));
    assert.equal(markdownFenceLines.length, 14);
    assert.equal(markdownFenceLines.length % 2, 0);

    const evidenceRegister = fs.readFileSync(
      path.join(destination, "pack/evidence-register.csv"), "utf8"
    );
    assert.equal(
      evidenceRegister.trim(),
      "source_id,title,period,source_type,observed_facts,coverage,limitations,access_level"
    );

    const diagnostic = parseCsv(fs.readFileSync(
      path.join(destination, "submissions/assessor-a/diagnostic-assessment.csv"), "utf8"
    ));
    assert.equal(diagnostic.length, 9);
    assert.equal(diagnostic[0].area_id, "D01");
    assert.equal(diagnostic[8].area_id, "D09");
    assert.deepEqual(diagnostic.map(row => row.area), Object.values(AREA_LABELS));
    assert.ok(diagnostic.every(row => row.maturity_score === "" && row.source_ids === ""));
    assert.ok(diagnostic.every(row => Object.entries(row).every(([key, value]) =>
      key === "area_id" || key === "area" || value === ""
    )));

    const ownerLog = fs.readFileSync(path.join(destination, "admin/owner-decision-log.csv"), "utf8");
    assert.equal(ownerLog.trim(), "opportunity_id,owner_priority,decision,scenario_owner,decision_date,decision_reason,conditions,next_review");

    const assessorA = fs.readFileSync(
      path.join(destination, "submissions/assessor-a/opportunity-prioritization.csv"), "utf8"
    );
    const assessorB = fs.readFileSync(
      path.join(destination, "submissions/assessor-b/opportunity-prioritization.csv"), "utf8"
    );
    assert.equal(assessorA, assessorB);
    assert.equal(assessorA.trim().split("\n").length, 1);

    if (process.platform !== "win32") {
      assert.equal(fs.statSync(destination).mode & 0o777, 0o700);
      for (const relative of DIRECTORY_PATHS) {
        assert.equal(fs.statSync(path.join(destination, relative)).mode & 0o777, 0o700);
      }
      for (const relative of result.files) {
        assert.equal(fs.statSync(path.join(destination, relative)).mode & 0o777, 0o600);
      }
    }
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("the generated gitignore ignores private files and leaves only the root README plus .gitignore visible", t => {
  const parent = makeParent();
  const destination = path.join(parent, "gitignore-check");
  try {
    createWorkspace(destination, { repoRoot: ROOT });
    const init = spawnSync("git", ["init", "--quiet"], { cwd: destination, encoding: "utf8" });
    if (init.error) {
      t.skip("Git CLI is unavailable in this environment.");
      return;
    }
    assert.equal(init.status, 0, init.stderr);
    const privateFile = spawnSync(
      "git", ["check-ignore", "--quiet", "admin/assessment-custody.csv"],
      { cwd: destination, encoding: "utf8" }
    );
    assert.equal(privateFile.status, 0, privateFile.stderr);
    const privatePack = spawnSync(
      "git", ["check-ignore", "--quiet", "pack/evidence-register.csv"],
      { cwd: destination, encoding: "utf8" }
    );
    assert.equal(privatePack.status, 0, privatePack.stderr);
    const privateReport = spawnSync(
      "git", ["check-ignore", "--quiet", "reports/diagnostic-comparison.md"],
      { cwd: destination, encoding: "utf8" }
    );
    assert.equal(privateReport.status, 0, privateReport.stderr);
    const readme = spawnSync(
      "git", ["check-ignore", "--quiet", "README.md"],
      { cwd: destination, encoding: "utf8" }
    );
    assert.equal(readme.status, 1);
    const ignoreFile = spawnSync(
      "git", ["check-ignore", "--quiet", ".gitignore"],
      { cwd: destination, encoding: "utf8" }
    );
    assert.equal(ignoreFile.status, 1);
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("CLI exposes a complete usage example and returns code 2 without arguments", () => {
  const script = path.join(ROOT, "tools", "init-private-pilot-workspace.js");
  const result = spawnSync(process.execPath, [script], {
    cwd: ROOT,
    encoding: "utf8"
  });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /<absolute-new-directory-with-existing-parent-outside-repository>/);
});

test("rejects a relative destination", () => {
  assert.throws(
    () => resolveNewWorkspace("relative/pilot-workspace", ROOT),
    /абсолютный путь/i
  );
});

test("rejects a destination whose parent does not exist", () => {
  const parent = makeParent();
  const destination = path.join(parent, "missing-parent", "pilot-workspace");
  try {
    assert.throws(
      () => resolveNewWorkspace(destination, ROOT),
      /родительский каталог workspace должен существовать/i
    );
    assert.equal(fs.existsSync(path.dirname(destination)), false);
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("rejects a destination inside the public repository without creating it", () => {
  const destination = path.join(ROOT, ".private-pilot-workspace-test");
  assert.throws(
    () => createWorkspace(destination, { repoRoot: ROOT }),
    /внутри клона публичного/i
  );
  assert.equal(fs.existsSync(destination), false);
});

test("rejects an existing workspace without changing its contents", () => {
  const parent = makeParent();
  const destination = path.join(parent, "existing");
  fs.mkdirSync(destination);
  fs.writeFileSync(path.join(destination, "sentinel.txt"), "keep this data");
  try {
    assert.throws(
      () => createWorkspace(destination, { repoRoot: ROOT }),
      /уже существует/i
    );
    assert.equal(
      fs.readFileSync(path.join(destination, "sentinel.txt"), "utf8"),
      "keep this data"
    );
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("rejects a destination whose parent is a symlink into the repository", t => {
  const parent = makeParent();
  const link = path.join(parent, "repo-link");
  try {
    try {
      fs.symlinkSync(ROOT, link, "dir");
    } catch (error) {
      if (["EPERM", "EACCES", "ENOTSUP", "ENOSYS"].includes(error.code)) {
        t.skip("Symlink creation is unavailable in this environment.");
        return;
      }
      throw error;
    }
    const destination = path.join(link, "private-pilot");
    assert.throws(
      () => createWorkspace(destination, { repoRoot: ROOT }),
      /внутри клона публичного/i
    );
    assert.equal(fs.existsSync(path.join(ROOT, "private-pilot")), false);
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("does not delete a directory created by another process after preflight", () => {
  const parent = makeParent();
  const destination = path.join(parent, "raced-workspace");
  const originalMkdirSync = fs.mkdirSync;
  let injected = false;
  try {
    fs.mkdirSync = function patchedMkdirSync(target, options) {
      if (!injected && path.resolve(target) === destination) {
        injected = true;
        originalMkdirSync.call(fs, target, options);
        fs.writeFileSync(path.join(destination, "external-sentinel.txt"), "owned by another process");
        return originalMkdirSync.call(fs, target, options);
      }
      return originalMkdirSync.call(fs, target, options);
    };

    assert.throws(
      () => createWorkspace(destination, { repoRoot: ROOT }),
      error => error && (error.code === "EEXIST" || /already exists/i.test(error.message))
    );
    assert.equal(injected, true);
    assert.equal(
      fs.readFileSync(path.join(destination, "external-sentinel.txt"), "utf8"),
      "owned by another process"
    );
  } finally {
    fs.mkdirSync = originalMkdirSync;
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("cleans up its own partially created workspace after a file write failure", () => {
  const parent = makeParent();
  const destination = path.join(parent, "partial-workspace");
  const originalOpenSync = fs.openSync;
  let openCalls = 0;
  try {
    fs.openSync = function patchedOpenSync(...args) {
      openCalls += 1;
      if (openCalls === 3) {
        const error = new Error("simulated disk write failure");
        error.code = "EIO";
        throw error;
      }
      return originalOpenSync.apply(this, args);
    };
    assert.throws(
      () => createWorkspace(destination, { repoRoot: ROOT }),
      error => error && error.code === "EIO"
    );
    assert.equal(fs.existsSync(destination), false);
    assert.equal(openCalls, 3);
  } finally {
    fs.openSync = originalOpenSync;
    fs.rmSync(parent, { recursive: true, force: true });
  }
});
