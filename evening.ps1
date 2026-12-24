# Sets up (or removes) the job that reads waiting items while the PC is on.
#   powershell -ExecutionPolicy Bypass -File evening.ps1            set up
#   powershell -ExecutionPolicy Bypass -File evening.ps1 -Remove    remove
# With -Server it is the job that runs the server on this PC, for people without one elsewhere.
param([switch]$Remove, [switch]$Server)
$ErrorActionPreference = "Stop" # so that whoever started this hears of a refusal
$name = if ($Server) { "Second brain server" } else { "Second brain" }
if ($Remove) {
    Unregister-ScheduledTask -TaskName $name -Confirm:$false
    return "Removed."
}
$python = (Get-Command pythonw.exe -All -ErrorAction Stop | Where-Object { $_.Source -notlike "*WindowsApps*" } | Select-Object -First 1).Source
$user = "$env:USERDOMAIN\$env:USERNAME"
if ($Server) {
    $action = New-ScheduledTaskAction -Execute $python -Argument "-m brain serve --log" -WorkingDirectory $PSScriptRoot
    # Every 5 minutes it is started again if it is not running any more. It never ends by itself.
    $again = New-ScheduledTaskTrigger -Once -At (Get-Date).Date -RepetitionInterval (New-TimeSpan -Minutes 5)
    $settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -StartWhenAvailable -AllowStartIfOnBatteries `
        -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero)
    $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
    Register-ScheduledTask -TaskName $name -Action $action -Trigger (New-ScheduledTaskTrigger -AtLogOn -User $user), $again `
        -Settings $settings -Principal $principal -Force | Out-Null
    Start-ScheduledTask -TaskName $name
    return "Set up. The server runs while you are signed in to this PC. Its log is data\server.log."
}
$action = New-ScheduledTaskAction -Execute $python -Argument "-m brain analyze --log" -WorkingDirectory $PSScriptRoot
$atLogon = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
$atLogon.Delay = "PT3M"
# A run that finds nothing waiting ends within seconds and does not start Claude.
$often = New-ScheduledTaskTrigger -Once -At (Get-Date).Date.AddMinutes(5) -RepetitionInterval (New-TimeSpan -Minutes 10)
# Only one at a time, only with a network, and it catches up if the PC was asleep.
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -StartWhenAvailable `
    -RunOnlyIfNetworkAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
    -ExecutionTimeLimit (New-TimeSpan -Hours 3)
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited
Register-ScheduledTask -TaskName $name -Action $action -Trigger $atLogon, $often -Settings $settings -Principal $principal -Force | Out-Null
"Set up. It runs 3 minutes after you sign in and every 10 minutes. Its log is .brain\analyze.log in your vault."
