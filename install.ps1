# Sets up a second brain on this Windows PC. In PowerShell:
#   irm https://raw.githubusercontent.com/ratsam93/second-brain/main/install.ps1 | iex
# It asks before it installs anything, gets the program and starts the guided setup. Running it again is safe.
# From a copy of the program that is on this PC already: powershell -ExecutionPolicy Bypass -File install.ps1
& {
    $source = if ($env:SECOND_BRAIN_SOURCE) { $env:SECOND_BRAIN_SOURCE } else { "https://github.com/ratsam93/second-brain.git" }
    $folder = if ($env:SECOND_BRAIN_FOLDER) { $env:SECOND_BRAIN_FOLDER } else { Join-Path $HOME "second-brain" }

    # Whether a program is there and new enough. If an older one stands before it, the newer one goes first from now on in
    # this window. The "python" that only opens the Store does not count.
    function Test-Program($command, $least) {
        $option = if ($command -eq "ffmpeg") { "-version" } else { "--version" }
        $all = @(Get-Command $command -All -CommandType Application -ErrorAction SilentlyContinue |
            Where-Object { $_.Source -notlike "*\WindowsApps\python*" })
        for ($i = 0; $i -lt $all.Count; $i++) {
            $said = try { & $all[$i].Source $option 2>$null | Out-String } catch { "" }
            if ($said -match "(\d+)\.(\d+)" -and [version]"$($Matches[1]).$($Matches[2])" -ge [version]$least) {
                if ($i) {
                    Write-Host "An older $command stands before the new one on this PC: $($all[0].Source). Remove it, or new windows go on using it." -ForegroundColor Yellow
                    $env:Path = "$(Split-Path $all[$i].Source);$env:Path"
                }
                return $true
            }
        }
        return $false
    }
    # Programs that were installed a moment ago are not yet known to this window.
    function Update-Path {
        $env:Path = (([Environment]::GetEnvironmentVariable("Path", "Machine"), [Environment]::GetEnvironmentVariable("Path", "User"), $env:Path) -join ";")
    }

    $needed = @(
        @{ Command = "git";    Name = "Git, gets the program";                  Id = "Git.Git";             Least = "2.30" }
        @{ Command = "python"; Name = "Python, runs the part on this PC";       Id = "Python.Python.3.13";  Least = "3.12" }
        @{ Command = "node";   Name = "Node.js, runs or sets up the server";    Id = "OpenJS.NodeJS.LTS";   Least = "24.0" }
        @{ Command = "ffmpeg"; Name = "ffmpeg, for videos";                     Id = "Gyan.FFmpeg";         Least = "0.0" }
        @{ Command = "claude"; Name = "Claude Code, reads what you save";       Id = "Anthropic.ClaudeCode"; Least = "0.0" }
    )
    function Get-Missing {
        $needed | Where-Object { -not (Test-Program $_.Command $_.Least) }
    }

    Write-Host "Second brain`n"
    Update-Path
    $missing = @(Get-Missing)
    if ($missing) {
        Write-Host "These programs are missing or too old:"
        $missing | ForEach-Object { Write-Host "  - $($_.Name)" }
        if (-not (Get-Command winget -ErrorAction SilentlyContinue)) {
            return Write-Host "`nWindows' installer (winget) is missing. Get 'App Installer' in the Microsoft Store, then run this again." -ForegroundColor Yellow
        }
        if ((Read-Host "`nInstall them now with winget? You accept their licences with that. [Y/n]") -match "^\s*n") { return Write-Host "Nothing was changed." }
        foreach ($one in $missing) {
            Write-Host "`n$($one.Name) ..."
            winget install --id $one.Id -e --accept-source-agreements --accept-package-agreements
        }
        Update-Path
        $missing = @(Get-Missing)
        if ($missing) {
            return Write-Host "`nStill missing: $(($missing | ForEach-Object { $_.Command }) -join ', '). Close this window, open a new one and run this again." -ForegroundColor Yellow
        }
    }

    # Started from a copy of the program: use that one. $PSCommandPath is empty when this came from the internet.
    if ($PSCommandPath -and (Test-Path (Join-Path (Split-Path $PSCommandPath) "server\setup.mjs"))) {
        $folder = Split-Path $PSCommandPath
    } elseif (-not (Test-Path (Join-Path $folder "server\setup.mjs"))) {
        Write-Host "`nGetting the program into $folder ..."
        git clone --quiet $source $folder
        if ($LASTEXITCODE) { return Write-Host "The program could not be copied from $source" -ForegroundColor Yellow }
    }
    Push-Location $folder
    try { node --disable-warning=ExperimentalWarning server/setup.mjs } finally { Pop-Location }
}
