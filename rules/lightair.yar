// Known-bad patterns the Linux job looks for in a package's files (plugins.md §4.3). A match fails
// the check with the rule's name. Kept narrow: each rule names something no streaming plugin needs.

rule crypto_miner
{
    meta:
        description = "Mining pool protocols or well-known miners"
    strings:
        $a = "stratum+tcp://" ascii wide nocase
        $b = "stratum+ssl://" ascii wide nocase
        $c = "xmrig" ascii wide nocase
        $d = "cryptonight" ascii wide nocase
        $e = "coinhive" ascii wide nocase
        $f = "minexmr" ascii wide nocase
    condition:
        any of them
}

rule browser_credential_theft
{
    meta:
        description = "Reads browsers' saved passwords or cookies together with their keys"
    strings:
        $login = "Login Data" ascii wide
        $state = "Local State" ascii wide
        $key = "encrypted_key" ascii wide
        $ff1 = "logins.json" ascii wide
        $ff2 = "key4.db" ascii wide
        $cookies = "Network/Cookies" ascii wide
    condition:
        ($login and $state and $key) or ($ff1 and $ff2) or ($cookies and $key)
}

rule chat_token_theft
{
    meta:
        description = "Reads a chat app's stored session tokens"
    strings:
        $a = "discord" ascii wide nocase
        $b = "Local Storage/leveldb" ascii wide
        $c = "Local Storage\\leveldb" ascii wide
    condition:
        $a and ($b or $c)
}

rule keychain_dump
{
    meta:
        description = "Dumps the macOS keychain"
    strings:
        $a = "dump-keychain" ascii wide
        $b = "find-generic-password" ascii wide
        $c = "find-internet-password" ascii wide
    condition:
        any of them
}

rule ssh_key_read
{
    meta:
        description = "Reads private SSH keys"
    strings:
        $a = ".ssh/id_rsa" ascii wide
        $b = ".ssh/id_ed25519" ascii wide
        $c = ".ssh/id_ecdsa" ascii wide
    condition:
        any of them
}

rule reverse_shell
{
    meta:
        description = "A shell connected to a remote host"
    strings:
        $a = "/dev/tcp/" ascii
        $b = "bash -i" ascii
        $c = "nc -e /bin/" ascii
        $d = "socat exec:" ascii nocase
    condition:
        ($a and $b) or $c or $d
}

rule powershell_download_and_run
{
    meta:
        description = "PowerShell that downloads and runs code, or hides its command"
    strings:
        $a = "-EncodedCommand" ascii wide nocase
        $b = "IEX(New-Object Net.WebClient)" ascii wide nocase
        $c = "Invoke-Expression (New-Object" ascii wide nocase
        $d = "DownloadString(" ascii wide nocase
    condition:
        $a or $b or $c or ($d and (any of ($b, $c)))
}

rule packed_upx
{
    meta:
        description = "An executable packed with UPX (hides what it does from review)"
    strings:
        $upx0 = "UPX0" ascii
        $upx1 = "UPX1" ascii
        $upx = "UPX!" ascii
    condition:
        ($upx0 and $upx1) or $upx
}

rule persistence_launch
{
    meta:
        description = "Installs itself to start with the computer"
    strings:
        $a = "Library/LaunchAgents" ascii wide
        $b = "Library/LaunchDaemons" ascii wide
        $c = "CurrentVersion\\Run" ascii wide nocase
        $d = "schtasks /create" ascii wide nocase
    condition:
        any of them
}
