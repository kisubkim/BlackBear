// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

/**
 * AppContainer launcher (ADR 0006, Windows). Compiled at run time by Windows
 * PowerShell's Add-Type (the .NET Framework compiler that ships with Windows),
 * so no native binary is distributed.
 *
 * The launcher creates (or reuses) an AppContainer profile and starts
 * `cmd.exe /d /s /c "<command>"` inside it with **no capabilities**: no
 * network (internetClient, privateNetwork...), no access to the user's files
 * except what was granted to the container's SID. The child inherits the
 * launcher's stdout/stderr and is placed in a job object that kills it when
 * the launcher ends.
 *
 * Usage (PowerShell): [BlackbearAc]::Run(name, workDir, commandFile) → exit code
 *                     [BlackbearAc]::Sid(name) → "S-1-15-2-..."
 */
/**
 * PowerShell driver: compiles the launcher once (cached by content hash),
 * grants the container what the policy allows and runs the command file.
 * Grants stay on the folders (the container is per workspace), so later runs
 * only check them; `.git` and sensitive files get deny entries.
 */
export const APPCONTAINER_PS1 = String.raw`
param([string]$Cs, [string]$Dll, [string]$Name, [string]$Work, [string]$CmdFile, [string]$ConfigFile)
$ErrorActionPreference = 'Stop'
if (-not (Test-Path -LiteralPath $Dll)) {
  Add-Type -TypeDefinition ([IO.File]::ReadAllText($Cs)) -Language CSharp -OutputAssembly $Dll -OutputType Library
}
Add-Type -LiteralPath $Dll
$cfg = [IO.File]::ReadAllText($ConfigFile) | ConvertFrom-Json
$sid = [BlackbearAc]::Sid($Name)
$ace = "*$($sid)"
function Grant($path, $rights) { icacls $path /grant "$($ace):$rights" /Q 2>$null | Out-Null }
$current = (icacls $Work 2>$null) -join ' '
if ($current -notmatch [regex]::Escape($sid)) {
  if ($cfg.writable -contains '') { Grant $Work '(OI)(CI)M' } else { Grant $Work '(OI)(CI)RX' }
}
foreach ($w in $cfg.writable) { if ($w -ne '') { $p = Join-Path $Work $w; if (Test-Path -LiteralPath $p) { Grant $p '(OI)(CI)M' } } }
foreach ($r in $cfg.readable) { if (Test-Path -LiteralPath $r) { Grant $r '(OI)(CI)RX' } }
# Windows does not apply deny entries to the container's SID, so access is
# withheld instead: the item stops inheriting (the other entries are copied,
# so the user's own access is unchanged) and the container's grants are removed.
function Withhold($path, $rights) {
  icacls $path /inheritance:d /Q 2>$null | Out-Null
  icacls $path /remove:g $ace /Q 2>$null | Out-Null
  if ($rights) { Grant $path $rights }
}
$git = Join-Path $Work '.git'
if (Test-Path -LiteralPath $git) {
  if ($cfg.gitWritable) {
    icacls $git /remove:g $ace /Q 2>$null | Out-Null
    icacls $git /inheritance:e /Q 2>$null | Out-Null
  } else { Withhold $git '(OI)(CI)RX' }
}
foreach ($h in $cfg.hidden) { Withhold (Join-Path $Work $h.path) $null }
exit [BlackbearAc]::Run($Name, $Work, $CmdFile)
`;

export const APPCONTAINER_CS = String.raw`
using System;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

public static class BlackbearAc
{
    [StructLayout(LayoutKind.Sequential)]
    struct SECURITY_CAPABILITIES { public IntPtr AppContainerSid; public IntPtr Capabilities; public uint CapabilityCount; public uint Reserved; }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct STARTUPINFO
    {
        public int cb; public string lpReserved; public string lpDesktop; public string lpTitle;
        public int dwX; public int dwY; public int dwXSize; public int dwYSize; public int dwXCountChars;
        public int dwYCountChars; public int dwFillAttribute; public int dwFlags; public short wShowWindow;
        public short cbReserved2; public IntPtr lpReserved2; public IntPtr hStdInput; public IntPtr hStdOutput; public IntPtr hStdError;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct STARTUPINFOEX { public STARTUPINFO StartupInfo; public IntPtr lpAttributeList; }

    [StructLayout(LayoutKind.Sequential)]
    struct PROCESS_INFORMATION { public IntPtr hProcess; public IntPtr hThread; public int dwProcessId; public int dwThreadId; }

    [StructLayout(LayoutKind.Sequential)]
    struct JOBOBJECT_BASIC_LIMIT_INFORMATION
    {
        public long PerProcessUserTimeLimit; public long PerJobUserTimeLimit; public uint LimitFlags; public UIntPtr MinimumWorkingSetSize;
        public UIntPtr MaximumWorkingSetSize; public uint ActiveProcessLimit; public UIntPtr Affinity; public uint PriorityClass; public uint SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct IO_COUNTERS { public ulong a, b, c, d, e, f; }

    [StructLayout(LayoutKind.Sequential)]
    struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION
    {
        public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation; public IO_COUNTERS IoInfo; public UIntPtr ProcessMemoryLimit;
        public UIntPtr JobMemoryLimit; public UIntPtr PeakProcessMemoryUsed; public UIntPtr PeakJobMemoryUsed;
    }

    [DllImport("userenv.dll", CharSet = CharSet.Unicode)]
    static extern int CreateAppContainerProfile(string name, string display, string description, IntPtr caps, uint count, out IntPtr sid);
    [DllImport("userenv.dll", CharSet = CharSet.Unicode)]
    static extern int DeriveAppContainerSidFromAppContainerName(string name, out IntPtr sid);
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool ConvertSidToStringSid(IntPtr sid, out string text);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, int flags, ref IntPtr size);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool UpdateProcThreadAttribute(IntPtr list, uint flags, IntPtr attribute, IntPtr value, IntPtr size, IntPtr prev, IntPtr ret);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool CreateProcess(string app, StringBuilder cmd, IntPtr pa, IntPtr ta, bool inherit, uint flags, IntPtr env, string dir, ref STARTUPINFOEX si, out PROCESS_INFORMATION pi);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr GetStdHandle(int which);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern uint WaitForSingleObject(IntPtr handle, uint ms);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool GetExitCodeProcess(IntPtr process, out uint code);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr CreateJobObject(IntPtr attributes, string name);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool SetInformationJobObject(IntPtr job, int infoClass, ref JOBOBJECT_EXTENDED_LIMIT_INFORMATION info, uint size);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern uint ResumeThread(IntPtr thread);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool SetHandleInformation(IntPtr handle, uint mask, uint flags);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool DefineDosDevice(uint flags, string device, string target);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern uint QueryDosDevice(string device, StringBuilder target, uint max);

    const uint EXTENDED_STARTUPINFO_PRESENT = 0x00080000;
    const uint CREATE_SUSPENDED = 0x00000004;
    const uint CREATE_NO_WINDOW = 0x08000000;
    const int STARTF_USESTDHANDLES = 0x00000100;
    const int PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES = 0x00020009;
    const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x2000;
    const uint HANDLE_FLAG_INHERIT = 1;
    const uint DDD_RAW_TARGET_PATH = 0x1;
    const uint DDD_REMOVE_DEFINITION = 0x2;
    const uint DDD_EXACT_MATCH_ON_REMOVE = 0x4;

    static string DosTarget(string letter)
    {
        StringBuilder target = new StringBuilder(1024);
        return QueryDosDevice(letter, target, (uint)target.Capacity) == 0 ? null : target.ToString();
    }

    // The workspace is given its own drive letter for the run. Windows
    // PowerShell resolves its location by listing every folder above it,
    // which the container may not do, and falls back to C:\; at the root of
    // a drive there is nothing above. The letter points at the same folder,
    // so the container gains no access. Letters left by a killed run for the
    // same folder are removed first.
    static string MapDrive(string workDir)
    {
        string target = @"\??\" + Path.GetFullPath(workDir).TrimEnd('\\');
        for (char c = 'Z'; c >= 'D'; c--)
        {
            string letter = c + ":";
            if (DosTarget(letter) == target)
                DefineDosDevice(DDD_RAW_TARGET_PATH | DDD_REMOVE_DEFINITION | DDD_EXACT_MATCH_ON_REMOVE, letter, target);
        }
        for (char c = 'Z'; c >= 'D'; c--)
        {
            string letter = c + ":";
            if (DosTarget(letter) != null) continue;
            if (DefineDosDevice(DDD_RAW_TARGET_PATH, letter, target)) return letter;
        }
        return null;
    }

    static void UnmapDrive(string letter, string workDir)
    {
        string target = @"\??\" + Path.GetFullPath(workDir).TrimEnd('\\');
        DefineDosDevice(DDD_RAW_TARGET_PATH | DDD_REMOVE_DEFINITION | DDD_EXACT_MATCH_ON_REMOVE, letter, target);
    }

    static IntPtr SidOf(string name)
    {
        IntPtr sid;
        int hr = CreateAppContainerProfile(name, name, "Blackbear command isolation", IntPtr.Zero, 0, out sid);
        if (hr != 0 && DeriveAppContainerSidFromAppContainerName(name, out sid) != 0)
            throw new Win32Exception(hr, "AppContainer profile");
        return sid;
    }

    public static string Sid(string name)
    {
        string text;
        if (!ConvertSidToStringSid(SidOf(name), out text)) throw new Win32Exception(Marshal.GetLastWin32Error());
        return text;
    }

    public static int Run(string name, string workDir, string commandFile)
    {
        string command = File.ReadAllText(commandFile, Encoding.UTF8);
        SECURITY_CAPABILITIES caps = new SECURITY_CAPABILITIES();
        caps.AppContainerSid = SidOf(name);

        IntPtr size = IntPtr.Zero;
        InitializeProcThreadAttributeList(IntPtr.Zero, 1, 0, ref size);
        IntPtr list = Marshal.AllocHGlobal(size);
        if (!InitializeProcThreadAttributeList(list, 1, 0, ref size)) throw new Win32Exception(Marshal.GetLastWin32Error());
        IntPtr capsPtr = Marshal.AllocHGlobal(Marshal.SizeOf(caps));
        Marshal.StructureToPtr(caps, capsPtr, false);
        if (!UpdateProcThreadAttribute(list, 0, (IntPtr)PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES, capsPtr, (IntPtr)Marshal.SizeOf(caps), IntPtr.Zero, IntPtr.Zero))
            throw new Win32Exception(Marshal.GetLastWin32Error());

        STARTUPINFOEX si = new STARTUPINFOEX();
        si.StartupInfo.cb = Marshal.SizeOf(si);
        si.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
        IntPtr output = GetStdHandle(-11), error = GetStdHandle(-12);
        SetHandleInformation(output, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT);
        SetHandleInformation(error, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT);
        si.StartupInfo.hStdOutput = output;
        si.StartupInfo.hStdError = error;
        si.lpAttributeList = list;

        // The container cannot use the user's temp folder; it gets its own.
        string temp = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Packages", name.ToLowerInvariant(), "AC", "Temp");
        if (Directory.Exists(temp)) { Environment.SetEnvironmentVariable("TEMP", temp); Environment.SetEnvironmentVariable("TMP", temp); }
        string system = Environment.GetFolderPath(Environment.SpecialFolder.System);
        StringBuilder line = new StringBuilder("cmd.exe /d /s /c \"" + command + "\"");
        string drive = MapDrive(workDir);
        try
        {
            PROCESS_INFORMATION pi;
            if (!CreateProcess(Path.Combine(system, "cmd.exe"), line, IntPtr.Zero, IntPtr.Zero, true,
                    EXTENDED_STARTUPINFO_PRESENT | CREATE_SUSPENDED | CREATE_NO_WINDOW, IntPtr.Zero,
                    drive != null ? drive + "\\" : workDir, ref si, out pi))
                throw new Win32Exception(Marshal.GetLastWin32Error(), "CreateProcess");

            IntPtr job = CreateJobObject(IntPtr.Zero, null);
            JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            SetInformationJobObject(job, 9, ref limits, (uint)Marshal.SizeOf(limits));
            AssignProcessToJobObject(job, pi.hProcess);
            ResumeThread(pi.hThread);
            WaitForSingleObject(pi.hProcess, 0xFFFFFFFF);
            uint code;
            GetExitCodeProcess(pi.hProcess, out code);
            return (int)code;
        }
        finally
        {
            if (drive != null) UnmapDrive(drive, workDir);
        }
    }
}
`;
