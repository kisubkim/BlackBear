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
param([string]$Cs, [string]$Dll, [string]$Name, [string]$Work, [string]$CmdFile, [string]$ConfigFile,
      [string]$NetFile = '', [string]$FwdCs = '', [string]$FwdExe = '')
$ErrorActionPreference = 'Stop'
if (-not (Test-Path -LiteralPath $Dll)) {
  Add-Type -TypeDefinition ([IO.File]::ReadAllText($Cs)) -Language CSharp -OutputAssembly $Dll -OutputType Library -ReferencedAssemblies System.Core
}
if ($NetFile -and -not (Test-Path -LiteralPath $FwdExe)) {
  Add-Type -TypeDefinition ([IO.File]::ReadAllText($FwdCs)) -Language CSharp -OutputAssembly $FwdExe -OutputType ConsoleApplication -ReferencedAssemblies System.Core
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
exit [BlackbearAc]::Run($Name, $Work, $CmdFile, $NetFile, $FwdExe)
`;

/**
 * Network for AppContainer commands with an allowlist (ADR 0021 §4.3). The
 * container has no network and cannot reach this PC's loopback, but it may
 * open a named pipe whose DACL names its SID. So:
 *
 * - inside the container this forwarder listens on 127.0.0.1 (a free port,
 *   reported as "ready <port>" on standard output) and passes every
 *   connection unchanged to the pipe; it decides nothing;
 * - outside, the launcher's BlackbearProxy (in APPCONTAINER_CS) serves the
 *   pipe, reads the HTTP proxy request and connects only allowed host:port
 *   pairs (or asks, see bridge.ts for the question files).
 *
 * The command gets HTTP(S)_PROXY pointing at the forwarder. Programs that
 * ignore the proxy have no network, as before.
 */
export const APPCONTAINER_FORWARDER_CS = String.raw`
using System;
using System.IO;
using System.IO.Pipes;
using System.Net;
using System.Net.Sockets;
using System.Threading;

public static class BlackbearForwarder
{
    public static int Main(string[] args)
    {
        if (args.Length < 1) return 2;
        string pipe = args[0];
        TcpListener listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        Console.Out.WriteLine("ready " + ((IPEndPoint)listener.LocalEndpoint).Port);
        Console.Out.Flush();
        while (true)
        {
            TcpClient client = listener.AcceptTcpClient();
            Thread thread = new Thread(() => Forward(client, pipe));
            thread.IsBackground = true;
            thread.Start();
        }
    }

    static void Forward(TcpClient client, string pipe)
    {
        NamedPipeClientStream upstream = null;
        try
        {
            // Overlapped I/O: a synchronous handle would serialize the two directions.
            upstream = new NamedPipeClientStream(".", pipe, PipeDirection.InOut, PipeOptions.Asynchronous);
            upstream.Connect(10000);
            Splice(client.GetStream(), upstream);
        }
        catch { }
        finally
        {
            client.Close();
            if (upstream != null) upstream.Dispose();
        }
    }

    static void Splice(Stream a, Stream b)
    {
        Thread back = new Thread(() => Pump(b, a));
        back.IsBackground = true;
        back.Start();
        Pump(a, b);
        back.Join();
    }

    static void Pump(Stream from, Stream to)
    {
        byte[] buffer = new byte[65536];
        try
        {
            int n;
            while ((n = from.Read(buffer, 0, buffer.Length)) > 0) { to.Write(buffer, 0, n); to.Flush(); }
        }
        catch { }
        try { to.Close(); } catch { }
        try { from.Close(); } catch { }
    }
}
`;

export const APPCONTAINER_CS = String.raw`
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.IO;
using System.IO.Pipes;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

// Network settings of one run, written by Blackbear: "pipe <name>",
// "allow <host> <port,port>", "ask <folder>", "nonce <hex>".
public sealed class BlackbearNetConfig
{
    public string Pipe;
    public string AskDir;
    public string Nonce;
    public List<KeyValuePair<string, int[]>> Allow = new List<KeyValuePair<string, int[]>>();

    public static BlackbearNetConfig Load(string path)
    {
        BlackbearNetConfig c = new BlackbearNetConfig();
        foreach (string raw in File.ReadAllLines(path, Encoding.UTF8))
        {
            string line = raw.Trim();
            int space = line.IndexOf(' ');
            if (space <= 0) continue;
            string key = line.Substring(0, space);
            string value = line.Substring(space + 1).Trim();
            if (key == "pipe") c.Pipe = value;
            else if (key == "ask") c.AskDir = value;
            else if (key == "nonce") c.Nonce = value;
            else if (key == "allow")
            {
                string[] parts = value.Split(' ');
                if (parts.Length != 2) continue;
                List<int> ports = new List<int>();
                foreach (string p in parts[1].Split(','))
                {
                    int n;
                    if (int.TryParse(p, out n)) ports.Add(n);
                }
                c.Allow.Add(new KeyValuePair<string, int[]>(parts[0].ToLowerInvariant(), ports.ToArray()));
            }
        }
        return c;
    }
}

// The proxy outside the container (ADR 0021 §4.3): serves a named pipe that
// only the user and the container's SID may open, reads one HTTP proxy
// request per connection (CONNECT host:port or an absolute http:// URL) and
// connects only allowed host:port pairs. Unlisted hosts are refused, or asked
// through question files when the run has an ask folder (see bridge.ts).
public sealed class BlackbearProxy
{
    static readonly Regex HostName = new Regex("^[a-z0-9.:-]{1,253}$");
    const string Forbidden = "HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n";
    const string BadRequest = "HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\n\r\n";
    const string BadGateway = "HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n";

    readonly BlackbearNetConfig config;
    readonly PipeSecurity security;
    readonly object askLock = new object();
    readonly Dictionary<string, bool> answered = new Dictionary<string, bool>();
    int questions;

    public BlackbearProxy(BlackbearNetConfig config, PipeSecurity security)
    {
        this.config = config;
        this.security = security;
    }

    public void Start()
    {
        Thread thread = new Thread(Serve);
        thread.IsBackground = true;
        thread.Start();
    }

    void Serve()
    {
        while (true)
        {
            NamedPipeServerStream pipe;
            try
            {
                pipe = new NamedPipeServerStream(config.Pipe, PipeDirection.InOut,
                    NamedPipeServerStream.MaxAllowedServerInstances, PipeTransmissionMode.Byte,
                    // Overlapped I/O: a synchronous handle would serialize the two directions.
                    PipeOptions.Asynchronous, 65536, 65536, security);
                pipe.WaitForConnection();
            }
            catch { Thread.Sleep(100); continue; }
            Thread handler = new Thread(() => Handle(pipe));
            handler.IsBackground = true;
            handler.Start();
        }
    }

    static string ReadHead(Stream s)
    {
        List<byte> head = new List<byte>();
        byte[] one = new byte[1];
        while (head.Count < 8192 && s.Read(one, 0, 1) == 1)
        {
            head.Add(one[0]);
            int n = head.Count;
            if (n >= 4 && head[n - 4] == 13 && head[n - 3] == 10 && head[n - 2] == 13 && head[n - 1] == 10) break;
        }
        return Encoding.ASCII.GetString(head.ToArray());
    }

    static void Send(Stream s, string text)
    {
        byte[] bytes = Encoding.ASCII.GetBytes(text);
        s.Write(bytes, 0, bytes.Length);
        s.Flush();
    }

    void Handle(Stream pipe)
    {
        TcpClient upstream = null;
        try
        {
            string head = ReadHead(pipe);
            int end = head.IndexOf("\r\n", StringComparison.Ordinal);
            string first = end < 0 ? head : head.Substring(0, end);
            string[] parts = first.Split(' ');
            if (parts.Length < 3) { Send(pipe, BadRequest); return; }
            string host;
            int port;
            byte[] forward = null;
            if (parts[0].ToUpperInvariant() == "CONNECT")
            {
                int colon = parts[1].LastIndexOf(':');
                if (colon <= 0 || !int.TryParse(parts[1].Substring(colon + 1), out port)) { Send(pipe, BadRequest); return; }
                host = parts[1].Substring(0, colon).Trim('[', ']');
            }
            else if (parts[1].StartsWith("http://", StringComparison.OrdinalIgnoreCase))
            {
                string rest = parts[1].Substring(7);
                int slash = rest.IndexOf('/');
                string authority = slash < 0 ? rest : rest.Substring(0, slash);
                string path = slash < 0 ? "/" : rest.Substring(slash);
                int colon = authority.LastIndexOf(':');
                port = 80;
                if (colon > 0 && !int.TryParse(authority.Substring(colon + 1), out port)) { Send(pipe, BadRequest); return; }
                host = colon > 0 ? authority.Substring(0, colon) : authority;
                forward = Encoding.ASCII.GetBytes(parts[0] + " " + path + " " + parts[2] + head.Substring(first.Length));
            }
            else { Send(pipe, BadRequest); return; }
            host = host.ToLowerInvariant().TrimEnd('.');
            if (!Permitted(host, port)) { Send(pipe, Forbidden); return; }
            try { upstream = new TcpClient(host, port); }
            catch { Send(pipe, BadGateway); return; }
            NetworkStream net = upstream.GetStream();
            if (forward == null) Send(pipe, "HTTP/1.1 200 Connection Established\r\n\r\n");
            else net.Write(forward, 0, forward.Length);
            Splice(pipe, net);
        }
        catch { }
        finally
        {
            try { pipe.Dispose(); } catch { }
            if (upstream != null) upstream.Close();
        }
    }

    bool Permitted(string host, int port)
    {
        foreach (KeyValuePair<string, int[]> rule in config.Allow)
        {
            if ((host == rule.Key || host.EndsWith("." + rule.Key, StringComparison.Ordinal)) && Array.IndexOf(rule.Value, port) >= 0) return true;
        }
        return Ask(host, port);
    }

    // One question per host:port and run; the answer must carry the run's nonce.
    bool Ask(string host, int port)
    {
        if (string.IsNullOrEmpty(config.AskDir) || string.IsNullOrEmpty(config.Nonce)) return false;
        if (!HostName.IsMatch(host) || port < 1 || port > 65535) return false;
        string key = host + ":" + port;
        lock (askLock)
        {
            bool known;
            if (answered.TryGetValue(key, out known)) return known;
            questions++;
            string question = Path.Combine(config.AskDir, "q-" + questions + ".json");
            string answer = Path.Combine(config.AskDir, "a-" + questions);
            bool ok = false;
            try
            {
                File.WriteAllText(question + ".tmp", "{\"host\":\"" + host + "\",\"port\":" + port + ",\"nonce\":\"" + config.Nonce + "\"}");
                File.Move(question + ".tmp", question);
                DateTime until = DateTime.UtcNow.AddSeconds(900);
                while (DateTime.UtcNow < until)
                {
                    if (File.Exists(answer)) { ok = File.ReadAllText(answer).Trim() == config.Nonce + " allow"; break; }
                    Thread.Sleep(100);
                }
            }
            catch { ok = false; }
            answered[key] = ok;
            return ok;
        }
    }

    static void Splice(Stream a, Stream b)
    {
        Thread back = new Thread(() => Pump(b, a));
        back.IsBackground = true;
        back.Start();
        Pump(a, b);
        back.Join();
    }

    static void Pump(Stream from, Stream to)
    {
        byte[] buffer = new byte[65536];
        try
        {
            int n;
            while ((n = from.Read(buffer, 0, buffer.Length)) > 0) { to.Write(buffer, 0, n); to.Flush(); }
        }
        catch { }
        try { to.Close(); } catch { }
        try { from.Close(); } catch { }
    }
}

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
    [DllImport("mpr.dll", CharSet = CharSet.Unicode)]
    static extern int WNetGetConnection(string local, StringBuilder remote, ref int length);
    const int ERROR_NOT_CONNECTED = 2250;

    // A letter something else may claim: a drive now, or a network drive the
    // user keeps (also while disconnected, when it has no device yet).
    static bool Claimed(char c)
    {
        string letter = c + ":";
        if (DosTarget(letter) != null) return true;
        using (var key = Microsoft.Win32.Registry.CurrentUser.OpenSubKey(@"Network\" + c))
        {
            if (key != null) return true;
        }
        var remote = new StringBuilder(512);
        int length = remote.Capacity;
        return WNetGetConnection(letter, remote, ref length) != ERROR_NOT_CONNECTED;
    }

    // Letters to try: BLACKBEAR_APPCONTAINER_DRIVES (e.g. "PQR") when the
    // admin names them, otherwise R down to D, then S up to Z: in-house apps
    // and network drives mostly take the letters from Z down.
    static string Candidates()
    {
        string named = Environment.GetEnvironmentVariable("BLACKBEAR_APPCONTAINER_DRIVES");
        var list = new StringBuilder();
        if (!string.IsNullOrEmpty(named))
        {
            foreach (char ch in named.ToUpperInvariant())
                if (ch >= 'D' && ch <= 'Z' && list.ToString().IndexOf(ch) < 0) list.Append(ch);
            return list.ToString();
        }
        for (char c = 'R'; c >= 'D'; c--) list.Append(c);
        for (char c = 'S'; c <= 'Z'; c++) list.Append(c);
        return list.ToString();
    }

    static string MapDrive(string workDir)
    {
        string target = @"\??\" + Path.GetFullPath(workDir).TrimEnd('\\');
        for (char c = 'Z'; c >= 'D'; c--)
        {
            string letter = c + ":";
            if (DosTarget(letter) == target)
                DefineDosDevice(DDD_RAW_TARGET_PATH | DDD_REMOVE_DEFINITION | DDD_EXACT_MATCH_ON_REMOVE, letter, target);
        }
        foreach (char c in Candidates())
        {
            if (Claimed(c)) continue;
            string letter = c + ":";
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

    // Starts the proxy outside and the forwarder inside the container, and
    // points the command's HTTP(S)_PROXY at the forwarder. Null when ready,
    // otherwise the reason (the command is then not run).
    static string StartNetwork(string name, string netFile, string forwarderExe, IntPtr list, IntPtr job)
    {
        BlackbearNetConfig config = BlackbearNetConfig.Load(netFile);
        if (string.IsNullOrEmpty(config.Pipe)) return "네트워크 설정에 파이프 이름이 없습니다";
        PipeSecurity security = new PipeSecurity();
        security.AddAccessRule(new PipeAccessRule(WindowsIdentity.GetCurrent().User, PipeAccessRights.FullControl, AccessControlType.Allow));
        security.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(Sid(name)), PipeAccessRights.ReadWrite, AccessControlType.Allow));
        new BlackbearProxy(config, security).Start();

        // The forwarder runs from the container's own folder, which the container may read.
        string ac = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Packages", name.ToLowerInvariant(), "AC");
        if (!Directory.Exists(ac)) return "AppContainer 폴더가 없습니다: " + ac;
        string exe = Path.Combine(ac, "blackbear-forwarder.exe");
        File.Copy(forwarderExe, exe, true);

        AnonymousPipeServerStream ready = new AnonymousPipeServerStream(PipeDirection.In, HandleInheritability.Inheritable);
        STARTUPINFOEX si = new STARTUPINFOEX();
        si.StartupInfo.cb = Marshal.SizeOf(si);
        si.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
        si.StartupInfo.hStdOutput = ready.ClientSafePipeHandle.DangerousGetHandle();
        si.StartupInfo.hStdError = GetStdHandle(-12);
        si.lpAttributeList = list;
        StringBuilder line = new StringBuilder("\"" + exe + "\" " + config.Pipe);
        PROCESS_INFORMATION pi;
        if (!CreateProcess(exe, line, IntPtr.Zero, IntPtr.Zero, true,
                EXTENDED_STARTUPINFO_PRESENT | CREATE_SUSPENDED | CREATE_NO_WINDOW, IntPtr.Zero, ac, ref si, out pi))
            return "격리 안 프록시 전달기를 시작하지 못했습니다(" + Marshal.GetLastWin32Error() + ")";
        AssignProcessToJobObject(job, pi.hProcess);
        ResumeThread(pi.hThread);
        // The command must not inherit the forwarder's output pipe.
        ready.DisposeLocalCopyOfClientHandle();
        StreamReader reader = new StreamReader(ready);
        string first = null;
        Thread wait = new Thread(() => { try { first = reader.ReadLine(); } catch { } });
        wait.IsBackground = true;
        wait.Start();
        if (!wait.Join(15000) || first == null || !first.StartsWith("ready ", StringComparison.Ordinal))
            return "격리 안 프록시 전달기가 응답하지 않습니다";
        string proxy = "http://127.0.0.1:" + first.Substring(6).Trim();
        foreach (string v in new string[] { "HTTP_PROXY", "HTTPS_PROXY" }) Environment.SetEnvironmentVariable(v, proxy);
        // Servers the command starts inside the container itself are reached directly.
        Environment.SetEnvironmentVariable("NO_PROXY", "localhost,127.0.0.1");
        return null;
    }

    public static int Run(string name, string workDir, string commandFile)
    {
        return Run(name, workDir, commandFile, null, null);
    }

    public static int Run(string name, string workDir, string commandFile, string netFile, string forwarderExe)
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
        // Every process started for the run ends with the launcher.
        IntPtr job = CreateJobObject(IntPtr.Zero, null);
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        SetInformationJobObject(job, 9, ref limits, (uint)Marshal.SizeOf(limits));
        if (!string.IsNullOrEmpty(netFile))
        {
            string problem = StartNetwork(name, netFile, forwarderExe, list, job);
            if (problem != null) { Console.Error.WriteLine(problem); return 125; }
        }
        string drive = MapDrive(workDir);
        try
        {
            PROCESS_INFORMATION pi;
            if (!CreateProcess(Path.Combine(system, "cmd.exe"), line, IntPtr.Zero, IntPtr.Zero, true,
                    EXTENDED_STARTUPINFO_PRESENT | CREATE_SUSPENDED | CREATE_NO_WINDOW, IntPtr.Zero,
                    drive != null ? drive + "\\" : workDir, ref si, out pi))
                throw new Win32Exception(Marshal.GetLastWin32Error(), "CreateProcess");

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
