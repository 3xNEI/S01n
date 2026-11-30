using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;

namespace MusicFocus
{
    /// <summary>One program that is (or recently was) making sound, merged from both detection methods.</summary>
    internal sealed class SoundSource
    {
        public string Key;
        public string Name;
        public HashSet<string> Exes = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        public HashSet<int> Pids = new HashSet<int>();
        public string Aumid;
        public List<string> MediaTitles = new List<string>();
        public string Artist;
        public bool MediaPlaying;
        public bool MediaCurrent;
        public bool IsSystemSounds;
        public float Peak;
        public int Tier;

        public bool Audible => Peak >= Matching.AudibleThreshold;

        public override string ToString() =>
            $"[{Key}] \"{Name}\" tier={Tier} peak={Peak:0.0000}{(MediaPlaying ? " media-playing" : "")}{(MediaCurrent ? " media-current" : "")}" +
            $" exes={string.Join(",", Exes)} pids={string.Join(",", Pids)}" +
            (MediaTitles.Count > 0 ? " titles=" + string.Join(" / ", MediaTitles.Select(t => "\"" + t + "\"")) : "");
    }

    /// <summary>A concrete place to jump to: a window, optionally a specific browser tab in it.</summary>
    internal sealed class Target
    {
        public SoundSource Source;
        public WinInfo Window;   // null: the sound has no window to show
        public TabInfo Tab;
        public string Key;

        public override string ToString() =>
            $"{Source.Name}: " + (Window == null ? "(no window)" : $"window \"{Window.Title}\"") +
            (Tab != null ? $" tab \"{Tab.Name}\" score={Tab.Score}" : "");
    }

    internal sealed class Snapshot
    {
        public Dictionary<int, ProcInfo> Procs;
        public List<WinInfo> Windows = new List<WinInfo>();
        public List<AudioEntry> Audio = new List<AudioEntry>();
        public List<MediaEntry> Media = new List<MediaEntry>();
        public List<SoundSource> Sources = new List<SoundSource>();
        public List<Target> Targets = new List<Target>();
        public Dictionary<IntPtr, List<TabInfo>> Tabs = new Dictionary<IntPtr, List<TabInfo>>();
        public List<string> Errors = new List<string>();
        public long ElapsedMs;

        public List<TabInfo> TabsOf(WinInfo w)
        {
            if (!Tabs.TryGetValue(w.Hwnd, out var list))
            {
                if (!Matching.MayHaveTabs(w.ClassName))
                {
                    list = new List<TabInfo>();
                }
                else
                {
                    bool gecko = w.ClassName == "MozillaWindowClass";
                    list = TabFinder.GetTabs(w.Hwnd, Errors, gecko);
                    if (list.Count == 0)
                    {
                        // Browsers build their accessibility tree on first request; give it a moment.
                        System.Threading.Thread.Sleep(400);
                        list = TabFinder.GetTabs(w.Hwnd, Errors, gecko);
                    }
                }
                Tabs[w.Hwnd] = list;
            }
            return list;
        }
    }

    internal static class SoundFinder
    {
        public static Snapshot Take()
        {
            var sw = Stopwatch.StartNew();
            var snap = new Snapshot();
            var mediaErrors = new List<string>();
            var mediaTask = MediaSessions.GetAsync(mediaErrors);

            snap.Procs = Processes.Snapshot();
            snap.Audio = AudioSessions.Sample(errors: snap.Errors);
            foreach (var a in snap.Audio)
                if (snap.Procs.TryGetValue(a.Pid, out var p)) a.Exe = p.Exe;
            snap.Windows = WindowTools.Enumerate(snap.Procs);

            try { snap.Media = mediaTask.Result; } catch (Exception ex) { snap.Errors.Add("media: " + ex.Message); }
            snap.Errors.AddRange(mediaErrors);

            BuildSources(snap);
            BuildTargets(snap);
            snap.ElapsedMs = sw.ElapsedMilliseconds;
            return snap;
        }

        static void BuildSources(Snapshot snap)
        {
            int me = Process.GetCurrentProcess().Id;
            var byKey = new Dictionary<string, SoundSource>();

            // 1) Everything that is actually producing sound right now.
            foreach (var a in snap.Audio.Where(a => a.Audible && a.Pid != me))
            {
                string aumid = a.IsSystemSounds ? null : Processes.PackagedAumid(a.Pid);
                string key = a.IsSystemSounds ? "system" : aumid != null ? "aumid:" + aumid : "exe:" + a.Exe;
                if (!byKey.TryGetValue(key, out var s))
                {
                    s = new SoundSource
                    {
                        Key = key,
                        Aumid = aumid,
                        IsSystemSounds = a.IsSystemSounds,
                        Name = a.IsSystemSounds ? "Windows system sounds" : Processes.FriendlyName(a.Pid, a.Exe),
                    };
                    byKey[key] = s;
                }
                if (!a.IsSystemSounds)
                {
                    s.Pids.Add(a.Pid);
                    if (a.Exe.Length > 0) s.Exes.Add(a.Exe);
                }
                s.Peak = Math.Max(s.Peak, a.Peak);
            }

            // 2) Windows media controls: adds song titles, and finds players that are playing but silent/paused.
            foreach (var m in snap.Media.Where(m => !string.IsNullOrEmpty(m.Aumid)))
            {
                var windowExes = snap.Windows
                    .Where(w => string.Equals(w.WindowAumid, m.Aumid, StringComparison.OrdinalIgnoreCase)
                             || string.Equals(w.ProcessAumid, m.Aumid, StringComparison.OrdinalIgnoreCase))
                    .Select(w => w.Exe)
                    .Where(e => e.Length > 0 && !Matching.IsGenericHost(e))
                    .ToList();

                var s = byKey.Values.FirstOrDefault(x =>
                    !x.IsSystemSounds &&
                    (string.Equals(x.Aumid, m.Aumid, StringComparison.OrdinalIgnoreCase)
                     || x.Exes.Any(e => Matching.AumidMatchesExe(m.Aumid, e) || windowExes.Contains(e, StringComparer.OrdinalIgnoreCase))));

                if (s == null)
                {
                    string key = "aumid:" + m.Aumid;
                    if (!byKey.TryGetValue(key, out s))
                    {
                        s = new SoundSource { Key = key, Name = FriendlyMediaName(snap, m.Aumid, windowExes) };
                        byKey[key] = s;
                    }
                    foreach (var e in windowExes) s.Exes.Add(e);
                    foreach (var w in snap.Windows.Where(w => Matching.AumidMatchesExe(m.Aumid, w.Exe))) s.Exes.Add(w.Exe);
                }
                if (s.Aumid == null) s.Aumid = m.Aumid;
                if (!string.IsNullOrWhiteSpace(m.Title) && !s.MediaTitles.Contains(m.Title)) s.MediaTitles.Add(m.Title);
                if (s.Artist == null && !string.IsNullOrWhiteSpace(m.Artist)) s.Artist = m.Artist;
                s.MediaPlaying |= m.Playing;
                s.MediaCurrent |= m.IsCurrent;
            }

            foreach (var s in byKey.Values) s.Tier = Matching.Tier(s.MediaPlaying, s.Audible);

            // A paused media app is only worth jumping to when nothing else is going on.
            bool anythingLive = byKey.Values.Any(s => s.Tier < 3);
            snap.Sources = byKey.Values
                .Where(s => s.Tier < 3 || (!anythingLive && s.MediaCurrent))
                .OrderBy(s => s.Tier)
                .ThenByDescending(s => s.Peak)
                .ThenByDescending(s => s.MediaCurrent)
                .ThenBy(s => s.Key, StringComparer.Ordinal)
                .ToList();
        }

        static string FriendlyMediaName(Snapshot snap, string aumid, List<string> windowExes)
        {
            var w = snap.Windows.FirstOrDefault(x =>
                windowExes.Contains(x.Exe, StringComparer.OrdinalIgnoreCase) || Matching.AumidMatchesExe(aumid, x.Exe));
            if (w != null) return Processes.FriendlyName(w.Pid, w.Exe);
            var bang = aumid.IndexOf('!');
            return bang > 0 ? aumid.Substring(bang + 1) : Matching.NormalizeExe(aumid);
        }

        static List<WinInfo> WindowsFor(Snapshot snap, SoundSource s)
        {
            bool Owns(WinInfo w) =>
                s.Pids.Contains(w.Pid)
                || (s.Aumid != null && (string.Equals(w.WindowAumid, s.Aumid, StringComparison.OrdinalIgnoreCase)
                                     || string.Equals(w.ProcessAumid, s.Aumid, StringComparison.OrdinalIgnoreCase)))
                || (w.Exe.Length > 0 && !Matching.IsGenericHost(w.Exe) && s.Exes.Contains(w.Exe));

            var found = snap.Windows.Where(Owns).ToList();
            if (found.Count == 0 && s.Pids.Count > 0)
            {
                // Sound from a helper process: look at the windows of the programs that started it.
                var parents = new HashSet<int>();
                foreach (var pid in s.Pids)
                {
                    int cur = pid;
                    for (int depth = 0; depth < 4; depth++)
                    {
                        if (!snap.Procs.TryGetValue(cur, out var p) || p.ParentPid == 0 || p.ParentPid == cur) break;
                        if (!snap.Procs.TryGetValue(p.ParentPid, out var parent) || Matching.IsStopParent(parent.Exe)) break;
                        parents.Add(parent.Pid);
                        cur = parent.Pid;
                    }
                }
                found = snap.Windows.Where(w => parents.Contains(w.Pid)).ToList();
            }

            var usable = found.Where(w => w.IsUsable).OrderBy(w => w.ZOrder).ToList();
            if (usable.Count > 0) return usable;
            // e.g. closed-to-tray players: their main window still exists, just hidden.
            return found.Where(w => w.IsHiddenCandidate).OrderBy(w => w.ZOrder).ToList();
        }

        static void BuildTargets(Snapshot snap)
        {
            var seen = new HashSet<string>();
            foreach (var s in snap.Sources)
            {
                var windows = WindowsFor(snap, s);
                if (windows.Count == 0)
                {
                    Add(snap, seen, new Target { Source = s, Key = s.Key });
                    continue;
                }

                var tabs = new List<TabInfo>();
                foreach (var w in windows.Where(w => w.IsUsable))
                {
                    foreach (var t in snap.TabsOf(w))
                    {
                        t.Score = Matching.ScoreTab(t.Name, t.Extra, s.MediaTitles);
                        if (t.Score > 0) tabs.Add(t);
                    }
                }

                if (tabs.Count > 0)
                {
                    var ordered = tabs.OrderByDescending(t => t.Score).ToList();
                    if (s.Tier == 3) ordered = ordered.Take(1).ToList();
                    foreach (var t in ordered)
                    {
                        var w = windows.First(x => x.Hwnd == t.Hwnd);
                        Add(snap, seen, new Target
                        {
                            Source = s,
                            Window = w,
                            Tab = t,
                            Key = s.Key + "|tab|" + Matching.StripMarkers(t.Name),
                        });
                    }
                    continue;
                }

                // No identifiable tab: pick the window whose title mentions the song, else the top-most one.
                var best = windows
                    .OrderByDescending(w => s.MediaTitles.Any(t => Matching.TitleMatches(w.Title, t)))
                    .ThenBy(w => w.Minimized)
                    .ThenBy(w => w.ZOrder)
                    .First();
                Add(snap, seen, new Target { Source = s, Window = best, Key = s.Key + "|win" });
            }
        }

        static void Add(Snapshot snap, HashSet<string> seen, Target t)
        {
            if (seen.Add(t.Key)) snap.Targets.Add(t);
        }
    }
}
