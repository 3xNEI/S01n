using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

namespace MusicFocus
{
    internal sealed class WinInfo
    {
        public IntPtr Hwnd;
        public int Pid;
        public string Exe = "";
        public string Title = "";
        public string ClassName = "";
        public bool Visible;
        public bool Minimized;
        public bool AppCloaked;      // hidden by the app itself (e.g. suspended UWP frame) – not a real window
        public bool HasCaption;
        public int Width, Height;
        public string WindowAumid;   // per-window taskbar app id, if the app set one
        public string ProcessAumid;  // packaged-app id of the owning process
        public int ZOrder;           // 0 = top-most

        public bool IsUsable => Visible && !AppCloaked;
        public bool IsHiddenCandidate => !Visible && !AppCloaked && HasCaption && Width >= 200 && Height >= 150;

        public override string ToString() =>
            $"0x{Hwnd.ToInt64():X} pid={Pid} {Exe} \"{Title}\" class={ClassName}" +
            $"{(Visible ? "" : " hidden")}{(Minimized ? " minimized" : "")}{(AppCloaked ? " cloaked" : "")}" +
            $"{(WindowAumid != null ? " winAumid=" + WindowAumid : "")}{(ProcessAumid != null ? " procAumid=" + ProcessAumid : "")}";
    }

    internal static class WindowTools
    {
        /// <summary>All top-level, un-owned, titled windows (visible or not), in z-order.</summary>
        public static List<WinInfo> Enumerate(Dictionary<int, ProcInfo> procs)
        {
            var handles = new List<IntPtr>();
            Native.EnumWindowsProc cb = (h, l) => { handles.Add(h); return true; };
            Native.EnumWindows(cb, IntPtr.Zero);
            GC.KeepAlive(cb);

            int me = Process.GetCurrentProcess().Id;
            var list = new List<WinInfo>();
            int z = 0;
            foreach (var h in handles)
            {
                z++;
                try
                {
                    if (Native.GetWindow(h, Native.GW_OWNER) != IntPtr.Zero) continue;
                    long ex = Native.GetWindowLong(h, Native.GWL_EXSTYLE);
                    if ((ex & Native.WS_EX_TOOLWINDOW) != 0 && (ex & Native.WS_EX_APPWINDOW) == 0) continue;
                    int len = Native.GetWindowTextLength(h);
                    if (len <= 0) continue;
                    var sb = new StringBuilder(len + 1);
                    Native.GetWindowText(h, sb, sb.Capacity);
                    Native.GetWindowThreadProcessId(h, out uint pid);
                    if ((int)pid == me) continue;

                    var cls = new StringBuilder(256);
                    Native.GetClassName(h, cls, cls.Capacity);
                    long style = Native.GetWindowLong(h, Native.GWL_STYLE);
                    Native.GetWindowRect(h, out var r);
                    int cloak = 0;
                    try { Native.DwmGetWindowAttribute(h, Native.DWMWA_CLOAKED, out cloak, sizeof(int)); } catch { }

                    var w = new WinInfo
                    {
                        Hwnd = h,
                        Pid = (int)pid,
                        Exe = procs != null && procs.TryGetValue((int)pid, out var p) ? p.Exe : "",
                        Title = sb.ToString(),
                        ClassName = cls.ToString(),
                        Visible = Native.IsWindowVisible(h),
                        Minimized = Native.IsIconic(h),
                        // Cloaked only because it lives on another virtual desktop is fine; app-cloaked is not.
                        AppCloaked = cloak != 0 && (cloak & Native.DWM_CLOAKED_SHELL) == 0,
                        HasCaption = (style & Native.WS_CAPTION) == Native.WS_CAPTION,
                        Width = r.Right - r.Left,
                        Height = r.Bottom - r.Top,
                        ZOrder = z,
                    };
                    w.WindowAumid = WindowAumid(h);
                    w.ProcessAumid = Processes.PackagedAumid(w.Pid);
                    list.Add(w);
                }
                catch
                {
                    // window vanished mid-way; ignore
                }
            }
            return list;
        }

        public static string WindowAumid(IntPtr hwnd)
        {
            IPropertyStore store = null;
            try
            {
                var iid = Native.IID_IPropertyStore;
                if (Native.SHGetPropertyStoreForWindow(hwnd, ref iid, out store) != 0 || store == null) return null;
                var key = Native.PKEY_AppUserModel_ID;
                if (store.GetValue(ref key, out var pv) != 0) return null;
                try
                {
                    if (pv.vt == Native.VT_LPWSTR && pv.p1 != IntPtr.Zero)
                    {
                        var s = Marshal.PtrToStringUni(pv.p1);
                        return string.IsNullOrWhiteSpace(s) ? null : s;
                    }
                    return null;
                }
                finally { Native.PropVariantClear(ref pv); }
            }
            catch { return null; }
            finally { if (store != null) Marshal.ReleaseComObject(store); }
        }

        public static WinInfo Foreground(Dictionary<int, ProcInfo> procs)
        {
            var h = Native.GetForegroundWindow();
            if (h == IntPtr.Zero) return null;
            var sb = new StringBuilder(512);
            Native.GetWindowText(h, sb, sb.Capacity);
            Native.GetWindowThreadProcessId(h, out uint pid);
            return new WinInfo
            {
                Hwnd = h,
                Pid = (int)pid,
                Exe = procs != null && procs.TryGetValue((int)pid, out var p) ? p.Exe : "",
                Title = sb.ToString(),
                Visible = true,
            };
        }

        static bool IsForeground(IntPtr h)
        {
            var fg = Native.GetForegroundWindow();
            return fg == h || (fg != IntPtr.Zero && Native.GetAncestor(fg, Native.GA_ROOTOWNER) == h);
        }

        static bool TrySetForeground(IntPtr h, int waitMs = 250)
        {
            Native.SetForegroundWindow(h);
            var sw = Stopwatch.StartNew();
            while (sw.ElapsedMilliseconds < waitMs)
            {
                if (IsForeground(h)) return true;
                Thread.Sleep(15);
            }
            return IsForeground(h);
        }

        /// <summary>Restores (if minimized/hidden) and activates a window, working around Windows' focus-stealing lock.</summary>
        public static bool BringToFront(IntPtr h, Action<string> log = null)
        {
            if (!Native.IsWindow(h)) return false;
            if (!Native.IsWindowVisible(h)) Native.ShowWindow(h, Native.SW_SHOW);
            if (Native.IsIconic(h)) Native.ShowWindow(h, Native.SW_RESTORE);

            if (TrySetForeground(h)) { log?.Invoke("foreground: direct"); return true; }

            // Windows lifts its foreground lock when the Alt key is used.
            Native.keybd_event(Native.VK_MENU, 0, 0, UIntPtr.Zero);
            Native.keybd_event(Native.VK_MENU, 0, Native.KEYEVENTF_KEYUP, UIntPtr.Zero);
            if (TrySetForeground(h)) { log?.Invoke("foreground: after alt"); return true; }

            // Last resort: share input state with the current foreground thread.
            var fg = Native.GetForegroundWindow();
            uint fgThread = fg == IntPtr.Zero ? 0 : Native.GetWindowThreadProcessId(fg, out _);
            uint me = Native.GetCurrentThreadId();
            bool attached = fgThread != 0 && fgThread != me && Native.AttachThreadInput(me, fgThread, true);
            try
            {
                Native.BringWindowToTop(h);
                Native.ShowWindow(h, Native.SW_SHOW);
                Native.SetForegroundWindow(h);
            }
            finally
            {
                if (attached) Native.AttachThreadInput(me, fgThread, false);
            }
            bool ok = TrySetForeground(h, 400);
            log?.Invoke("foreground: attach-thread-input " + (ok ? "ok" : "failed"));
            return ok;
        }

        /// <summary>Left-clicks a screen point if it lands inside the given top-level window, then puts the cursor back.</summary>
        public static bool ClickInside(IntPtr hwnd, int x, int y)
        {
            var pt = new Native.POINT { X = x, Y = y };
            var hit = Native.WindowFromPoint(pt);
            if (hit == IntPtr.Zero || Native.GetAncestor(hit, Native.GA_ROOT) != hwnd) return false;
            Native.GetCursorPos(out var old);
            Native.SetCursorPos(x, y);
            Native.mouse_event(Native.MOUSEEVENTF_LEFTDOWN, 0, 0, 0, UIntPtr.Zero);
            Native.mouse_event(Native.MOUSEEVENTF_LEFTUP, 0, 0, 0, UIntPtr.Zero);
            Thread.Sleep(30);
            Native.SetCursorPos(old.X, old.Y);
            return true;
        }
    }
}
