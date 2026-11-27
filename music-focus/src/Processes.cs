using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;

namespace MusicFocus
{
    internal sealed class ProcInfo
    {
        public int Pid;
        public int ParentPid;
        public string Exe = "";   // normalized: lower case, no ".exe"
    }

    internal static class Processes
    {
        static readonly ConcurrentDictionary<int, string> AumidCache = new ConcurrentDictionary<int, string>();
        static readonly ConcurrentDictionary<int, string> NameCache = new ConcurrentDictionary<int, string>();

        public static Dictionary<int, ProcInfo> Snapshot()
        {
            var map = new Dictionary<int, ProcInfo>();
            IntPtr snap = Native.CreateToolhelp32Snapshot(Native.TH32CS_SNAPPROCESS, 0);
            if (snap == IntPtr.Zero || snap == new IntPtr(-1)) return map;
            try
            {
                var e = new Native.PROCESSENTRY32 { dwSize = (uint)Marshal.SizeOf(typeof(Native.PROCESSENTRY32)) };
                if (!Native.Process32First(snap, ref e)) return map;
                do
                {
                    map[(int)e.th32ProcessID] = new ProcInfo
                    {
                        Pid = (int)e.th32ProcessID,
                        ParentPid = (int)e.th32ParentProcessID,
                        Exe = Matching.NormalizeExe(e.szExeFile),
                    };
                } while (Native.Process32Next(snap, ref e));
            }
            finally
            {
                Native.CloseHandle(snap);
            }
            return map;
        }

        /// <summary>App id of a packaged (Store/MSIX) process, or null for classic apps.</summary>
        public static string PackagedAumid(int pid)
        {
            if (pid <= 4) return null;
            return AumidCache.GetOrAdd(pid, p =>
            {
                IntPtr h = Native.OpenProcess(Native.PROCESS_QUERY_LIMITED_INFORMATION, false, (uint)p);
                if (h == IntPtr.Zero) return null;
                try
                {
                    uint len = 512;
                    var sb = new StringBuilder((int)len);
                    int rc = Native.GetApplicationUserModelId(h, ref len, sb);
                    return rc == 0 && sb.Length > 0 ? sb.ToString() : null;
                }
                catch (EntryPointNotFoundException) { return null; }
                finally { Native.CloseHandle(h); }
            });
        }

        public static string ImagePath(int pid)
        {
            IntPtr h = Native.OpenProcess(Native.PROCESS_QUERY_LIMITED_INFORMATION, false, (uint)pid);
            if (h == IntPtr.Zero) return null;
            try
            {
                uint size = 1024;
                var sb = new StringBuilder((int)size);
                return Native.QueryFullProcessImageName(h, 0, sb, ref size) ? sb.ToString() : null;
            }
            finally { Native.CloseHandle(h); }
        }

        /// <summary>Human-friendly program name, e.g. "Google Chrome" instead of "chrome".</summary>
        public static string FriendlyName(int pid, string fallbackExe)
        {
            return NameCache.GetOrAdd(pid, p =>
            {
                try
                {
                    var path = ImagePath(p);
                    if (!string.IsNullOrEmpty(path))
                    {
                        var desc = FileVersionInfo.GetVersionInfo(path).FileDescription;
                        if (!string.IsNullOrWhiteSpace(desc)) return desc.Trim();
                    }
                }
                catch { }
                return string.IsNullOrEmpty(fallbackExe) ? "pid " + p : fallbackExe + ".exe";
            });
        }
    }
}
