# Keep the complete command line as a CIM string. Windows PowerShell 5.1 strips
# embedded quotes when forwarding this value through sc.exe's native argv.
function Set-WdbInstallationFirewall {
    param([string]$DataDirectory,[string]$ListenAddress,[int]$Port,[string]$NodePath)
    $networkFile=Join-Path $DataDirectory 'network.json'
    Get-NetFirewallRule -Name 'WdbService-LAN' -ErrorAction SilentlyContinue | Remove-NetFirewallRule
    if ([Net.IPAddress]::IsLoopback([Net.IPAddress]::Parse($ListenAddress))) { return }
    # Corporate LANs commonly route between private subnets. Keep access scoped
    # to the WDB runtime/port and private IPv4 ranges; retain LocalSubnet for
    # directly connected networks that use other address ranges.
    $rule=@{Name='WdbService-LAN';DisplayName='WDB HTTPS from private networks';Direction='Inbound';Action='Allow';Enabled='True';Profile='Any';Protocol='TCP';LocalPort=$Port;LocalAddress='Any';RemoteAddress=@('LocalSubnet','10.0.0.0/8','172.16.0.0/12','192.168.0.0/16');Program=$NodePath;EdgeTraversalPolicy='Block'}
    if (Test-Path -LiteralPath $networkFile) {
        $network=Get-Content -LiteralPath $networkFile -Raw | ConvertFrom-Json
        if ($network.mode -ne 'Lan') { return }
        $rule.LocalAddress=$network.localAddress
        $rule.RemoteAddress=$network.remoteAddress
        $rule.InterfaceAlias=$network.interfaceAlias
    }
    New-NetFirewallRule @rule | Out-Null
}

function Set-WdbServiceConfiguration {
    [CmdletBinding()]
    param(
        [ValidatePattern('^[A-Za-z0-9_.-]+$')][string]$Name = 'WdbService',
        [Parameter(Mandatory=$true)][string]$BinaryPath
    )
    $service = Get-CimInstance -ClassName Win32_Service -Filter "Name='$Name'" -ErrorAction Stop
    if (!$service) { throw "Service $Name does not exist." }
    $result = Invoke-CimMethod -InputObject $service -MethodName Change -Arguments @{ PathName = $BinaryPath; StartMode = 'Automatic' } -ErrorAction Stop
    if ($result.ReturnValue -ne 0) { throw "Could not update ${Name}: Win32_Service.Change returned $($result.ReturnValue)." }
    $updated = Get-CimInstance -ClassName Win32_Service -Filter "Name='$Name'" -ErrorAction Stop
    if ($updated.PathName -cne $BinaryPath) { throw "Service $Name command line verification failed after update." }
}
