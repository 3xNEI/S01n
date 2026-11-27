using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.RegularExpressions;

namespace MusicFocus
{
    /// <summary>
    /// Pure decision logic (no Windows APIs), so it can be unit-tested anywhere.
    /// </summary>
    internal static class Matching
    {
        /// <summary>Peak level (0..1) above which an audio session counts as "making sound".</summary>
        public const float AudibleThreshold = 0.001f;

        /// <summary>How long after a jump a new press continues the cycle instead of starting over.</summary>
        public static readonly TimeSpan CycleWindow = TimeSpan.FromSeconds(12);

        // Processes that host other apps' windows; matching them by exe name would be wrong.
        static readonly HashSet<string> GenericHosts = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            "applicationframehost", "explorer", "svchost", "dllhost", "runtimebroker", "audiodg",
            "sihost", "shellexperiencehost", "startmenuexperiencehost", "searchhost", "textinputhost",
        };

        // Parents we never walk up to when looking for a window that owns a windowless sound.
        static readonly HashSet<string> StopParents = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            "explorer", "svchost", "services", "wininit", "winlogon", "csrss", "smss", "system",
            "userinit", "cmd", "powershell", "pwsh", "conhost", "windowsterminal", "openconsole",
        };

        // Firefox-family browsers register with Windows media controls under a 16-hex-digit install hash.
        static readonly HashSet<string> MozillaFamily = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            "firefox", "librewolf", "waterfox", "floorp", "zen", "mullvadbrowser", "palemoon", "basilisk",
        };

        static readonly Regex HexHash = new Regex("^[0-9a-f]{16}$", RegexOptions.IgnoreCase);

        // Chromium tab names end in " - Audio playing"; Firefox exposes a "Mute tab" button / "Playing" label.
        static readonly Regex PlayingMarker = new Regex(
            @"\b(audio playing|playing audio|media playing|playing media|mute tab)\b|^\s*playing\s*$",
            RegexOptions.IgnoreCase);

        static readonly Regex MutedMarker = new Regex(
            @"\b(audio muted|tab muted|unmute tab|muted tab)\b|^\s*muted\s*$",
            RegexOptions.IgnoreCase);

        static readonly Regex MarkerSuffix = new Regex(
            @"\s*[-–—]\s*(audio playing|audio muted|playing audio|media playing)\s*$",
            RegexOptions.IgnoreCase);

        static readonly Regex Spaces = new Regex(@"\s+");

        public static string NormalizeExe(string exeOrPath)
        {
            if (string.IsNullOrWhiteSpace(exeOrPath)) return "";
            var s = exeOrPath.Trim().Trim('"');
            int slash = Math.Max(s.LastIndexOf('\\'), s.LastIndexOf('/'));
            if (slash >= 0) s = s.Substring(slash + 1);
            if (s.EndsWith(".exe", StringComparison.OrdinalIgnoreCase)) s = s.Substring(0, s.Length - 4);
            return s.ToLowerInvariant();
        }

        public static bool IsGenericHost(string exe) => GenericHosts.Contains(NormalizeExe(exe));

        /// <summary>
        /// Window classes whose tab strips are worth reading: Chromium/Electron ("Chrome_WidgetWin_*")
        /// and Gecko ("MozillaWindowClass"). Other apps are focused without scanning their UI.
        /// </summary>
        public static bool MayHaveTabs(string windowClass) =>
            !string.IsNullOrEmpty(windowClass)
            && (windowClass.StartsWith("Chrome_WidgetWin", StringComparison.Ordinal)
                || windowClass.Equals("MozillaWindowClass", StringComparison.Ordinal));

        public static bool IsStopParent(string exe) => StopParents.Contains(NormalizeExe(exe));

        /// <summary>
        /// Does a Windows media-session app id (AUMID) belong to this executable?
        /// Examples: "Spotify.exe" → spotify, "Chrome" → chrome, "Chrome.ABC123" → chrome,
        /// "MSEdge" → msedge, "{6D809377-…}\VideoLAN\VLC\vlc.exe" → vlc, "308046B0AF4A39CB" → firefox.
        /// Packaged-app ids ("Publisher.App_hash!App") are matched by process id instead.
        /// </summary>
        public static bool AumidMatchesExe(string aumid, string exe)
        {
            if (string.IsNullOrWhiteSpace(aumid) || string.IsNullOrWhiteSpace(exe)) return false;
            if (aumid.IndexOf('!') >= 0) return false;
            exe = NormalizeExe(exe);
            if (exe.Length == 0 || IsGenericHost(exe)) return false;
            var a = NormalizeExe(aumid);
            if (a == exe) return true;
            if (a.StartsWith(exe + ".", StringComparison.Ordinal)) return true;
            if (HexHash.IsMatch(a) && MozillaFamily.Contains(exe)) return true;
            return false;
        }

        public static string NormalizeText(string s)
        {
            if (string.IsNullOrEmpty(s)) return "";
            return Spaces.Replace(s, " ").Trim().ToLowerInvariant();
        }

        /// <summary>Tab name without Chromium's " - Audio playing" style suffix (stable across presses).</summary>
        public static string StripMarkers(string tabName)
        {
            if (string.IsNullOrEmpty(tabName)) return "";
            return MarkerSuffix.Replace(tabName, "").Trim();
        }

        public static bool HasPlayingMarker(string name, IEnumerable<string> extra)
        {
            if (IsPlaying(name)) return true;
            return extra != null && extra.Any(IsPlaying);
        }

        public static bool HasMutedMarker(string name, IEnumerable<string> extra)
        {
            if (IsMuted(name)) return true;
            return extra != null && extra.Any(IsMuted);
        }

        static bool IsPlaying(string s) => !string.IsNullOrEmpty(s) && PlayingMarker.IsMatch(s);
        static bool IsMuted(string s) => !string.IsNullOrEmpty(s) && MutedMarker.IsMatch(s);

        public static bool TitleMatches(string text, string mediaTitle)
        {
            var t = NormalizeText(mediaTitle);
            if (t.Length < 2) return false;
            return NormalizeText(text).Contains(t);
        }

        /// <summary>
        /// How likely a browser tab is the one making the sound. 0 means "not this tab".
        /// The tab-strip audio indicator is the strongest signal; a match with the
        /// now-playing title from Windows media controls adds to it.
        /// </summary>
        public static int ScoreTab(string name, IEnumerable<string> extra, IEnumerable<string> mediaTitles)
        {
            var extraList = extra?.Where(e => !string.IsNullOrEmpty(e)).ToList() ?? new List<string>();
            if (HasMutedMarker(name, extraList)) return 0;
            int score = 0;
            if (HasPlayingMarker(name, extraList)) score += 100;
            if (mediaTitles != null && mediaTitles.Any(t => TitleMatches(name, t))) score += 60;
            return score;
        }

        /// <summary>
        /// Priority bucket for a sound source (lower is better):
        /// 0 = audible and reported as playing media, 1 = audible, 2 = reported playing but silent,
        /// 3 = merely the most recent (paused) media app.
        /// </summary>
        public static int Tier(bool mediaPlaying, bool audible)
        {
            if (mediaPlaying && audible) return 0;
            if (audible) return 1;
            if (mediaPlaying) return 2;
            return 3;
        }

        /// <summary>
        /// Picks which target a press should jump to: the first one not visited during the
        /// current burst of presses. Returns -1 when every target was already visited
        /// (caller starts a new cycle at index 0).
        /// </summary>
        public static int PickNext(IList<string> keys, ICollection<string> visited)
        {
            if (keys == null || keys.Count == 0) return -1;
            for (int i = 0; i < keys.Count; i++)
            {
                if (visited == null || !visited.Contains(keys[i])) return i;
            }
            return -1;
        }
    }
}
