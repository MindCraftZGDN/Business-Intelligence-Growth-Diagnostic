$ErrorActionPreference = "Stop"

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$tempRoot = if ($env:RUNNER_TEMP) { $env:RUNNER_TEMP } else { [System.IO.Path]::GetTempPath() }
$parent = Join-Path $tempRoot ("bigo-private-workspace-windows-" + [guid]::NewGuid().ToString("N"))
$workspace = Join-Path $parent "pilot"
New-Item -ItemType Directory -Path $parent -Force | Out-Null

try {
    & node (Join-Path $repoRoot "tools/init-private-pilot-workspace.js") $workspace
    if ($LASTEXITCODE -ne 0) {
        throw "Генератор приватного workspace завершился с кодом $LASTEXITCODE."
    }

    $readmePath = Join-Path $workspace "README.md"
    $readme = [System.IO.File]::ReadAllText($readmePath)
    $fence = [string]([char]96) * 3
    $fenceLines = @(
        $readme -split "\r?\n" |
            Where-Object { $_.StartsWith($fence, [System.StringComparison]::Ordinal) }
    )
    if ($fenceLines.Count -ne 12) {
        throw "Ожидалось 12 строк Markdown fences, получено $($fenceLines.Count)."
    }

    $powershellPattern = "(?ms)^" + [regex]::Escape($fence) + "powershell\r?\n(.*?)^" +
        [regex]::Escape($fence) + "\s*$"
    $powershellBlocks = [regex]::Matches($readme, $powershellPattern)
    if ($powershellBlocks.Count -ne 3) {
        throw "Ожидалось три PowerShell-блока, получено $($powershellBlocks.Count)."
    }

    foreach ($block in $powershellBlocks) {
        $tokens = $null
        $parseErrors = $null
        [void][System.Management.Automation.Language.Parser]::ParseInput(
            $block.Groups[1].Value,
            [ref]$tokens,
            [ref]$parseErrors
        )
        if (@($parseErrors).Count -gt 0) {
            $messages = ($parseErrors | ForEach-Object { $_.Message }) -join "; "
            throw "Ошибка синтаксиса в сгенерированной PowerShell-инструкции: $messages"
        }
    }

    foreach ($required in @(
        "TRUSTED_MANIFEST_SHA256",
        "TRUSTED_CUSTODY_SHA256",
        "diagnostic",
        "prioritization",
        "pilot-evidence-manifest.js",
        "run-frozen-assessment-comparison.js"
    )) {
        if (-not $readme.Contains($required)) {
            throw "В README отсутствует обязательный элемент: $required"
        }
    }

    foreach ($relative in @(
        "admin",
        "pack",
        "submissions/assessor-a",
        "submissions/assessor-b",
        "reports",
        ".gitignore"
    )) {
        if (-not (Test-Path -LiteralPath (Join-Path $workspace $relative))) {
            throw "Генератор не создал ожидаемый путь: $relative"
        }
    }

    $evidencePath = Join-Path $workspace "pack/E01.csv"
    $utf8NoBom = [System.Text.UTF8Encoding]::new($false)
    $fixture = "metric,value" + [Environment]::NewLine + "response_time,42" + [Environment]::NewLine
    [System.IO.File]::WriteAllText($evidencePath, $fixture, $utf8NoBom)

    $originalBigoRepo = $env:BIGO_REPO
    try {
        $env:BIGO_REPO = $repoRoot
        Push-Location $workspace
        try {
            & node "$env:BIGO_REPO\tools\pilot-evidence-manifest.js" create pack\evidence-manifest.json pack\evidence-register.csv pack\E01.csv
            if ($LASTEXITCODE -ne 0) {
                throw "PowerShell-команда создания evidence manifest завершилась с кодом $LASTEXITCODE."
            }

            $trustedHash = (Get-FileHash -LiteralPath "pack\evidence-manifest.json" -Algorithm SHA256).Hash.ToLowerInvariant()
            & node "$env:BIGO_REPO\tools\pilot-evidence-manifest.js" verify pack\evidence-manifest.json $trustedHash
            if ($LASTEXITCODE -ne 0) {
                throw "PowerShell-команда проверки evidence manifest завершилась с кодом $LASTEXITCODE."
            }
        }
        finally {
            Pop-Location
        }
    }
    finally {
        if ($null -eq $originalBigoRepo) {
            Remove-Item Env:BIGO_REPO -ErrorAction SilentlyContinue
        }
        else {
            $env:BIGO_REPO = $originalBigoRepo
        }
    }

    Write-Host "Windows private workspace checks passed."
}
finally {
    if (Test-Path -LiteralPath $parent) {
        Remove-Item -LiteralPath $parent -Recurse -Force
    }
}
