using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Threading;
using System.Windows.Automation;

namespace MusicFocus
{
    internal sealed class TabInfo
    {
        public IntPtr Hwnd;
        public string Name = "";
        public bool? Selected;
        public List<string> Extra = new List<string>();   // child names, help text, item status
        public System.Windows.Rect Bounds = System.Windows.Rect.Empty;
        public bool Offscreen;
        public AutomationElement Element;
        public int Score;

        public override string ToString() =>
            $"\"{Name}\"{(Selected == true ? " [selected]" : "")}{(Offscreen ? " offscreen" : "")} score={Score}" +
            (Extra.Count > 0 ? " extra=[" + string.Join(" | ", Extra.Select(e => "\"" + e + "\"")) + "]" : "");
    }

    /// <summary>Reads a browser's tab strip through UI Automation (the accessibility API), without touching page content.</summary>
    internal static class TabFinder
    {
        /// <param name="uiIsDocument">
        /// Firefox exposes its own browser UI (toolbars, tab strip) as a top-level document, so for
        /// Firefox windows documents near the root are entered; web pages sit much deeper and are skipped.
        /// </param>
        public static List<TabInfo> GetTabs(IntPtr hwnd, List<string> errors = null, bool uiIsDocument = false,
            int maxNodes = 3000, int maxMillis = 3000)
        {
            var tabs = new List<TabInfo>();
            AutomationElement root;
            try { root = AutomationElement.FromHandle(hwnd); }
            catch (Exception ex) { errors?.Add($"tabs 0x{hwnd.ToInt64():X}: {ex.Message}"); return tabs; }

            var walker = TreeWalker.ControlViewWalker;
            var queue = new Queue<KeyValuePair<AutomationElement, int>>();
            queue.Enqueue(new KeyValuePair<AutomationElement, int>(root, 0));
            var sw = Stopwatch.StartNew();
            int nodes = 0;

            while (queue.Count > 0 && nodes < maxNodes && sw.ElapsedMilliseconds < maxMillis)
            {
                var item = queue.Dequeue();
                AutomationElement child;
                try { child = walker.GetFirstChild(item.Key); } catch { continue; }
                while (child != null && nodes < maxNodes)
                {
                    nodes++;
                    try
                    {
                        var ct = child.Current.ControlType;
                        if (ct == ControlType.TabItem)
                        {
                            tabs.Add(Describe(child, hwnd, walker));
                        }
                        else if (item.Value < 30 && !IsDeadEnd(ct) && (ct != ControlType.Document || (uiIsDocument && item.Value < 2)))
                        {
                            // Never descend into web pages: they're huge and may contain their own "tabs".
                            queue.Enqueue(new KeyValuePair<AutomationElement, int>(child, item.Value + 1));
                        }
                    }
                    catch { }
                    try { child = walker.GetNextSibling(child); } catch { child = null; }
                }
            }
            if (sw.ElapsedMilliseconds >= maxMillis) errors?.Add($"tabs 0x{hwnd.ToInt64():X}: time limit hit after {nodes} nodes");
            return tabs;
        }

        // Subtrees that never contain a tab strip (Firefox alone has dozens of hidden popup menus).
        static bool IsDeadEnd(ControlType ct) =>
            ct == ControlType.Menu || ct == ControlType.MenuBar || ct == ControlType.TitleBar
            || ct == ControlType.ToolTip || ct == ControlType.ScrollBar;

        /// <summary>Indented outline of the top of a window's accessibility tree (diagnostics only).</summary>
        public static List<string> Outline(IntPtr hwnd, int maxDepth = 9, int maxNodes = 400)
        {
            var lines = new List<string>();
            try
            {
                var walker = TreeWalker.ControlViewWalker;
                int count = 0;
                void Visit(AutomationElement el, int depth)
                {
                    if (count >= maxNodes) return;
                    count++;
                    string type = "?", name = "", cls = "";
                    try { type = el.Current.ControlType.ProgrammaticName.Replace("ControlType.", ""); } catch { }
                    try { name = el.Current.Name ?? ""; } catch { }
                    try { cls = el.Current.ClassName ?? ""; } catch { }
                    if (name.Length > 60) name = name.Substring(0, 57) + "...";
                    lines.Add(new string(' ', depth * 2) + $"{type} \"{name}\"" + (cls.Length > 0 ? $" ({cls})" : ""));
                    if (depth >= maxDepth) return;
                    try { if (IsDeadEnd(el.Current.ControlType)) return; } catch { }
                    AutomationElement c = null;
                    try { c = walker.GetFirstChild(el); } catch { }
                    while (c != null && count < maxNodes)
                    {
                        Visit(c, depth + 1);
                        try { c = walker.GetNextSibling(c); } catch { c = null; }
                    }
                }
                Visit(AutomationElement.FromHandle(hwnd), 0);
                if (count >= maxNodes) lines.Add("…(truncated)");
            }
            catch (Exception ex) { lines.Add("outline failed: " + ex.Message); }
            return lines;
        }

        static TabInfo Describe(AutomationElement el, IntPtr hwnd, TreeWalker walker)
        {
            var t = new TabInfo { Element = el, Hwnd = hwnd };
            try { t.Name = el.Current.Name ?? ""; } catch { }
            try { t.Offscreen = el.Current.IsOffscreen; } catch { }
            try { t.Bounds = el.Current.BoundingRectangle; } catch { }
            t.Selected = IsSelected(el);
            AddExtra(t.Extra, () => el.Current.HelpText);
            AddExtra(t.Extra, () => el.Current.ItemStatus);

            // Audio indicators (e.g. Firefox's "Mute tab" button) live in the tab's children.
            try
            {
                int seen = 0;
                var stack = new Stack<KeyValuePair<AutomationElement, int>>();
                stack.Push(new KeyValuePair<AutomationElement, int>(el, 0));
                while (stack.Count > 0 && seen < 25)
                {
                    var cur = stack.Pop();
                    if (cur.Value >= 3) continue;
                    var c = walker.GetFirstChild(cur.Key);
                    while (c != null && seen < 25)
                    {
                        seen++;
                        var captured = c;
                        AddExtra(t.Extra, () => captured.Current.Name);
                        AddExtra(t.Extra, () => captured.Current.HelpText);
                        stack.Push(new KeyValuePair<AutomationElement, int>(c, cur.Value + 1));
                        c = walker.GetNextSibling(c);
                    }
                }
            }
            catch { }
            t.Extra = t.Extra.Where(x => !string.Equals(x, t.Name, StringComparison.Ordinal)).Distinct().ToList();
            return t;
        }

        static void AddExtra(List<string> list, Func<string> get)
        {
            try
            {
                var s = get();
                if (!string.IsNullOrWhiteSpace(s)) list.Add(s.Trim());
            }
            catch { }
        }

        static bool? IsSelected(AutomationElement el)
        {
            try
            {
                if (el.TryGetCurrentPattern(SelectionItemPattern.Pattern, out object p))
                    return ((SelectionItemPattern)p).Current.IsSelected;
            }
            catch { }
            return null;
        }

        static bool WaitSelected(AutomationElement el, int ms = 400)
        {
            var sw = Stopwatch.StartNew();
            do
            {
                if (IsSelected(el) == true) return true;
                Thread.Sleep(25);
            } while (sw.ElapsedMilliseconds < ms);
            return IsSelected(el) == true;
        }

        /// <summary>Switches the browser to this tab using accessibility actions (no mouse).</summary>
        public static bool Select(TabInfo t, Action<string> log = null)
        {
            if (t?.Element == null) return false;
            if (IsSelected(t.Element) == true) { log?.Invoke("tab: already selected"); return true; }
            try
            {
                if (t.Element.TryGetCurrentPattern(SelectionItemPattern.Pattern, out object p))
                {
                    ((SelectionItemPattern)p).Select();
                    if (WaitSelected(t.Element)) { log?.Invoke("tab: selected via SelectionItem"); return true; }
                }
            }
            catch (Exception ex) { log?.Invoke("tab: SelectionItem failed: " + ex.Message); }
            try
            {
                if (t.Element.TryGetCurrentPattern(InvokePattern.Pattern, out object p))
                {
                    ((InvokePattern)p).Invoke();
                    if (WaitSelected(t.Element)) { log?.Invoke("tab: selected via Invoke"); return true; }
                }
            }
            catch (Exception ex) { log?.Invoke("tab: Invoke failed: " + ex.Message); }
            return false;
        }

        /// <summary>Fallback: click the tab (window must already be in front).</summary>
        public static bool Click(TabInfo t, Action<string> log = null)
        {
            if (t?.Element == null) return false;
            try
            {
                if (t.Element.TryGetCurrentPattern(ScrollItemPattern.Pattern, out object sp))
                    ((ScrollItemPattern)sp).ScrollIntoView();
            }
            catch { }
            System.Windows.Rect r;
            try { r = t.Element.Current.BoundingRectangle; } catch { return false; }
            if (r.IsEmpty || r.Width < 4 || r.Height < 4) return false;
            int x = (int)(r.Left + r.Width / 2), y = (int)(r.Top + r.Height / 2);
            bool clicked = WindowTools.ClickInside(t.Hwnd, x, y);
            bool ok = clicked && (IsSelected(t.Element) == null || WaitSelected(t.Element));
            log?.Invoke($"tab: click at {x},{y} {(clicked ? (ok ? "ok" : "did not select") : "blocked (not visible)")}");
            return ok;
        }
    }
}
