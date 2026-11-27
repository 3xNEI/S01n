using System;
using System.Collections.Generic;
using MusicFocus;

static class Program
{
    static int failures, passes;

    static void Check(bool ok, string what)
    {
        if (ok) { passes++; return; }
        failures++;
        Console.WriteLine("FAIL: " + what);
    }

    static int Main()
    {
        // --- media-session app ids → executables ---
        Check(Matching.AumidMatchesExe("Spotify.exe", "spotify"), "Spotify.exe → spotify");
        Check(Matching.AumidMatchesExe("Chrome", "chrome"), "Chrome → chrome");
        Check(Matching.AumidMatchesExe("Chrome.UGGHYCTGL3RQUW2RNY2XSJUC7I", "chrome"), "Chrome.<hash> → chrome");
        Check(Matching.AumidMatchesExe("MSEdge", "msedge"), "MSEdge → msedge");
        Check(Matching.AumidMatchesExe("Brave", "brave"), "Brave → brave");
        Check(Matching.AumidMatchesExe("308046B0AF4A39CB", "firefox"), "Firefox install hash → firefox");
        Check(Matching.AumidMatchesExe(@"{6D809377-6AF0-444B-8957-A3773F02200E}\VideoLAN\VLC\vlc.exe", "vlc"), "known-folder path → vlc");
        Check(!Matching.AumidMatchesExe("308046B0AF4A39CB", "chrome"), "Firefox hash is not chrome");
        Check(!Matching.AumidMatchesExe("Chrome", "chromium_helper"), "no prefix false positive");
        Check(!Matching.AumidMatchesExe("SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify", "spotify"), "packaged ids use process match");
        Check(!Matching.AumidMatchesExe("Explorer", "explorer"), "generic host never matches by name");
        Check(!Matching.AumidMatchesExe("", "chrome") && !Matching.AumidMatchesExe("Chrome", ""), "empty inputs");
        Check(Matching.NormalizeExe(@"C:\Program Files\Spotify\Spotify.EXE") == "spotify", "normalize path");

        // --- browser tab scoring ---
        var none = new string[0];
        var titles = new[] { "Never Gonna Give You Up" };
        int chromeAudible = Matching.ScoreTab("Never Gonna Give You Up - YouTube - Audio playing", none, titles);
        int chromeMarkerOnly = Matching.ScoreTab("Beeper - Audio playing", none, titles);
        int titleOnly = Matching.ScoreTab("Never Gonna Give You Up - YouTube", none, titles);
        int quiet = Matching.ScoreTab("Inbox (3) - Gmail", none, titles);
        int muted = Matching.ScoreTab("Never Gonna Give You Up - YouTube - Audio muted", none, titles);
        int firefoxButton = Matching.ScoreTab("Beeper", new[] { "Mute tab" }, none);
        int firefoxLabel = Matching.ScoreTab("Beeper", new[] { "PLAYING" }, none);
        int firefoxMuted = Matching.ScoreTab("Beeper", new[] { "Unmute tab" }, none);
        Check(chromeAudible > chromeMarkerOnly && chromeMarkerOnly > titleOnly && titleOnly > 0, "score ordering");
        Check(quiet == 0, "quiet tab scores 0");
        Check(muted == 0, "muted tab scores 0");
        Check(firefoxButton > 0, "Firefox 'Mute tab' button marks audio");
        Check(firefoxLabel > 0, "Firefox PLAYING label marks audio");
        Check(firefoxMuted == 0, "Firefox 'Unmute tab' means muted");
        Check(Matching.ScoreTab("Playing with fire - Wikipedia", none, none) == 0, "word 'playing' in a title is not a marker");
        Check(Matching.ScoreTab("x", null, null) == 0, "null-safe");
        Check(!Matching.TitleMatches("anything", "a"), "1-char titles never match");
        Check(Matching.TitleMatches("Song  Name\t- Site", "song name"), "whitespace/case-insensitive title match");
        Check(Matching.StripMarkers("Beeper - Audio playing") == "Beeper", "strip marker");
        Check(Matching.StripMarkers("Beeper") == "Beeper", "strip no-op");

        // --- which windows get their tab strip read ---
        Check(Matching.MayHaveTabs("Chrome_WidgetWin_1") && Matching.MayHaveTabs("MozillaWindowClass"), "browser classes scanned");
        Check(!Matching.MayHaveTabs("OpusApp") && !Matching.MayHaveTabs("Notepad") && !Matching.MayHaveTabs(null), "other apps not scanned");

        // --- priority tiers ---
        Check(Matching.Tier(true, true) == 0 && Matching.Tier(false, true) == 1
              && Matching.Tier(true, false) == 2 && Matching.Tier(false, false) == 3, "tiers");

        // --- cycling between presses ---
        var keys = new List<string> { "a", "b", "c" };
        Check(Matching.PickNext(keys, new HashSet<string>()) == 0, "first press → first");
        Check(Matching.PickNext(keys, new HashSet<string> { "a" }) == 1, "second press → second");
        Check(Matching.PickNext(keys, new HashSet<string> { "a", "b" }) == 2, "third press → third");
        Check(Matching.PickNext(keys, new HashSet<string> { "a", "b", "c" }) == -1, "all visited → restart");
        Check(Matching.PickNext(new List<string> { "c", "a", "b" }, new HashSet<string> { "a" }) == 0, "reordering-safe");
        Check(Matching.PickNext(new List<string>(), new HashSet<string>()) == -1, "empty");

        Console.WriteLine($"{passes} passed, {failures} failed");
        return failures == 0 ? 0 : 1;
    }
}
