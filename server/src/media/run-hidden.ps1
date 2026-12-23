# Runs a program on a Windows desktop of its own, which nobody sees, and ends it together with
# everything it started as soon as JavVault is gone.
#
# powershell -File run-hidden.ps1 <program>      (its folder becomes the working folder)
#
# - The separate desktop does what a virtual screen does on Linux: the program can open windows,
#   but they never show up on the user's screen.
# - All processes are in one job that Windows closes when this script ends, however it ends.
# - This script ends when its input closes, which is what happens when JavVault stops or is killed.
#
# With -Piped it is for a program that does one thing and ends (WhisperJAV): no desktop of its own,
# the folder, output and errors of this script, and its exit code. The command line is in
# JAVVAULT_LINE, because PowerShell doesn't pass on quotes as they are.
param([Parameter(Mandatory = $true)][string]$Program, [switch]$Piped)
$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Threading;

public static class Hidden {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct StartupInfo {
    public int cb; public string reserved; public string desktop; public string title;
    public int x, y, xSize, ySize, xChars, yChars, fill, flags;
    public short showWindow, reserved2; public IntPtr reserved3, stdIn, stdOut, stdErr;
  }
  [StructLayout(LayoutKind.Sequential)]
  struct ProcessInfo { public IntPtr process, thread; public int pid, tid; }
  [StructLayout(LayoutKind.Sequential)]
  struct BasicLimits {
    public long processTime, jobTime; public uint flags; public UIntPtr minSet, maxSet;
    public uint processes; public UIntPtr affinity; public uint priority, scheduling;
  }
  [StructLayout(LayoutKind.Sequential)]
  struct Limits {
    public BasicLimits basic;
    public ulong readOps, writeOps, otherOps, readBytes, writeBytes, otherBytes;
    public UIntPtr processMemory, jobMemory, peakProcess, peakJob;
  }

  [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern IntPtr CreateDesktop(string name, IntPtr device, IntPtr mode, int flags, uint access, IntPtr security);
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern IntPtr CreateJobObject(IntPtr security, string name);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool SetInformationJobObject(IntPtr job, int kind, ref Limits info, int size);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern bool CreateProcess(string app, string args, IntPtr a, IntPtr b, bool inherit, uint flags,
    IntPtr env, string dir, ref StartupInfo startup, out ProcessInfo info);
  [StructLayout(LayoutKind.Sequential)]
  struct Security { public int length; public IntPtr descriptor; public int inherit; }
  [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int which);
  [DllImport("kernel32.dll")] static extern bool SetHandleInformation(IntPtr handle, uint mask, uint flags);
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern IntPtr CreateFile(string name, uint access, uint share, ref Security security, uint how, uint flags, IntPtr template);
  [DllImport("kernel32.dll")] static extern bool GetExitCodeProcess(IntPtr process, out uint code);
  [DllImport("kernel32.dll")] static extern uint ResumeThread(IntPtr thread);
  [DllImport("kernel32.dll")] static extern bool TerminateProcess(IntPtr process, uint code);
  [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr handle, uint ms);

  static void Check(bool ok) { if (!ok) throw new Win32Exception(Marshal.GetLastWin32Error()); }

  static IntPtr Passed(int which) {
    IntPtr handle = GetStdHandle(which);
    SetHandleInformation(handle, 1, 1); // HANDLE_FLAG_INHERIT
    return handle;
  }

  public static void Run(string program, string line) {
    bool piped = line != null;
    string name = "JavVault-" + Guid.NewGuid().ToString("N");
    if (!piped)
      Check(CreateDesktop(name, IntPtr.Zero, IntPtr.Zero, 0, 0x10000000, IntPtr.Zero) != IntPtr.Zero);

    IntPtr job = CreateJobObject(IntPtr.Zero, null);
    Check(job != IntPtr.Zero);
    var limits = new Limits();
    limits.basic.flags = 0x2000; // KILL_ON_JOB_CLOSE
    Check(SetInformationJobObject(job, 9, ref limits, Marshal.SizeOf(typeof(Limits))));

    var startup = new StartupInfo();
    startup.cb = Marshal.SizeOf(typeof(StartupInfo));
    if (piped) {
      var security = new Security();
      security.length = Marshal.SizeOf(typeof(Security));
      security.inherit = 1;
      startup.flags = 0x100; // STARTF_USESTDHANDLES
      startup.stdIn = CreateFile("NUL", 0x80000000, 3, ref security, 3, 0, IntPtr.Zero);
      startup.stdOut = Passed(-11);
      startup.stdErr = Passed(-12);
    } else startup.desktop = name;
    ProcessInfo info;
    // CREATE_NO_WINDOW | CREATE_SUSPENDED: it does nothing before it is in the job.
    Check(CreateProcess(program, piped ? line : "\"" + program + "\"", IntPtr.Zero, IntPtr.Zero, piped,
      0x08000004, IntPtr.Zero, piped ? null : System.IO.Path.GetDirectoryName(program), ref startup, out info));
    if (!AssignProcessToJobObject(job, info.process)) {
      int why = Marshal.GetLastWin32Error();
      TerminateProcess(info.process, 1);
      throw new Win32Exception(why);
    }
    ResumeThread(info.thread);

    var input = new Thread(() => {
      try { while (Console.OpenStandardInput().ReadByte() >= 0) { } } catch { }
      Environment.Exit(0);
    });
    input.IsBackground = true;
    input.Start();
    WaitForSingleObject(info.process, 0xFFFFFFFF);
    uint code = 1;
    if (piped) GetExitCodeProcess(info.process, out code);
    Environment.Exit(unchecked((int)code));
  }
}
'@
# ([NullString], because PowerShell makes an empty text of $null.)
if ($Piped) { [Hidden]::Run($Program, $env:JAVVAULT_LINE) }
else { [Hidden]::Run($Program, [NullString]::Value) }
