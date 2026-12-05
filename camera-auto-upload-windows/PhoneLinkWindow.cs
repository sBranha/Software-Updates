using System.Text.Json.Nodes;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Threading;

namespace CameraAutoUpload.Windows;

/// <summary>
/// Phone Link (1.0.9): fill in everything the phone app needs with a keyboard. Changes sync to the
/// phone (and phone changes come back) every 30 seconds while the phone is on the same Wi-Fi.
/// Built in code so it shares nothing fragile with the main window's XAML.
/// </summary>
public sealed class PhoneLinkWindow : Window
{
    static readonly Brush Bg = Hex("#0B1117"), Panel = Hex("#0E151D"), Field = Hex("#121C26"), Line = Hex("#26323D"),
        Text = Hex("#E8EEF3"), Muted = Hex("#9AA7B2"), Blue = Hex("#1A73E8"), Green = Hex("#37CE6C"), Amber = Hex("#FFD340");

    readonly PhoneLinkService link;
    readonly Action onSaved;
    readonly DispatcherTimer timer = new() { Interval = TimeSpan.FromSeconds(3) };
    /// <summary>What each field showed when loaded: only fields the user changed are saved, so an
    /// untouched empty box can never overwrite a value the phone has.</summary>
    readonly Dictionary<string, string> shown = new();

    readonly TextBlock phoneTitle = new(), phoneDetail = new(), statsText = new(), pairText = new(), savedText = new();
    readonly TextBox nextGame = Box(), albumSuffix = Box(), tags = Box(), maxPerAlbum = Box(), team = Box(), gameEvent = Box(),
        photographer = Box(), roster = Box(multi: true), apiKey = Box(), apiSecret = Box(), keepDays = Box(), phoneLog = Box(multi: true);
    readonly CheckBox flickrOn = Check("Upload new photos to Flickr"), onlyMe = Check("Only me — keep new photos private"),
        dailyAlbums = Check("Make numbered albums by date (12-4-26 Name 1, 2, 3…)"), exactOrder = Check("Upload in exact shot order (one at a time)"),
        autoDelete = Check("Delete each phone copy right after it's on Flickr");
    readonly ComboBox uploadSize = new() { Margin = new Thickness(0, 4, 0, 8), Height = 30 };
    readonly TextBlock flickrAccount = Small(""), templatesText = Small("");

    public PhoneLinkWindow(PhoneLinkService link, Action onSaved)
    {
        this.link = link; this.onSaved = onSaved;
        Title = "Phone Link — Camera Auto Upload"; Width = 1080; Height = 900; MinWidth = 640; MinHeight = 600;
        Background = Bg; Foreground = Text; FontFamily = new FontFamily("Segoe UI"); FontSize = 14;
        WindowStartupLocation = WindowStartupLocation.CenterOwner;

        uploadSize.Items.Add(new ComboBoxItem { Content = "Original — full size (recommended)", Tag = 0 });
        uploadSize.Items.Add(new ComboBoxItem { Content = "4096 px long side (~4 MB)", Tag = 4096 });
        uploadSize.Items.Add(new ComboBoxItem { Content = "2048 px long side (~1 MB, fastest)", Tag = 2048 });
        roster.Height = 170; roster.AcceptsReturn = true; phoneLog.Height = 160; phoneLog.IsReadOnly = true; phoneLog.FontSize = 12;

        var page = new StackPanel { Margin = new Thickness(24) };

        // Header
        var head = new DockPanel { Margin = new Thickness(0, 0, 0, 16) };
        var save = Btn("Save — send to phone", Blue); save.Click += (_, _) => SaveAll();
        DockPanel.SetDock(save, Dock.Right); head.Children.Add(save);
        var titles = new StackPanel();
        titles.Children.Add(new TextBlock { Text = "Phone Link", FontSize = 26, FontWeight = FontWeights.Bold, Foreground = Text });
        titles.Children.Add(Small("Fill everything in here instead of typing on the phone. It syncs both ways every 30 seconds while the phone is on this Wi-Fi."));
        head.Children.Add(titles);
        page.Children.Add(head);
        savedText.Foreground = Green; savedText.Margin = new Thickness(0, 0, 0, 10); page.Children.Add(savedText);

        // Phone status + pairing
        var statusCard = Card();
        phoneTitle.FontSize = 16; phoneTitle.FontWeight = FontWeights.SemiBold; phoneDetail.Foreground = Muted; statsText.Margin = new Thickness(0, 8, 0, 0);
        statusCard.Children.Add(phoneTitle); statusCard.Children.Add(phoneDetail); statusCard.Children.Add(statsText);
        var pairRow = new WrapPanel { Margin = new Thickness(0, 12, 0, 0) };
        var pair = Btn("Pair a phone", Hex("#1A2530")); pair.Click += (_, _) => { link.BeginPairing(); Refresh(); };
        var remove = Btn("Remove linked phone", Hex("#1A2530")); remove.Click += (_, _) => RemovePhone();
        pairRow.Children.Add(pair); pairRow.Children.Add(remove);
        statusCard.Children.Add(pairRow);
        pairText.FontSize = 15; pairText.Margin = new Thickness(0, 10, 0, 0); pairText.TextWrapping = TextWrapping.Wrap; statusCard.Children.Add(pairText);
        page.Children.Add(Section("Phone", statusCard));

        // Two columns
        var cols = new Grid();
        cols.ColumnDefinitions.Add(new ColumnDefinition()); cols.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(20) }); cols.ColumnDefinitions.Add(new ColumnDefinition());
        var left = new StackPanel(); var right = new StackPanel();
        Grid.SetColumn(left, 0); Grid.SetColumn(right, 2); cols.Children.Add(left); cols.Children.Add(right);

        var game = Card();
        game.Children.Add(Label("Next game / session name (fills in when you tap Start on the phone)")); game.Children.Add(nextGame);
        game.Children.Add(Label("Album name when no game is running (optional)")); game.Children.Add(albumSuffix);
        game.Children.Add(Label("Flickr tags")); game.Children.Add(tags);
        game.Children.Add(Label("Upload size")); game.Children.Add(uploadSize);
        game.Children.Add(Label("Photos per album (Flickr max 999)")); game.Children.Add(maxPerAlbum);
        game.Children.Add(flickrOn); game.Children.Add(onlyMe); game.Children.Add(dailyAlbums); game.Children.Add(exactOrder);
        left.Children.Add(Section("Game setup", game));

        var flickr = Card();
        flickr.Children.Add(flickrAccount);
        flickr.Children.Add(Label("Flickr API key")); flickr.Children.Add(apiKey);
        flickr.Children.Add(Label("Flickr API secret")); flickr.Children.Add(apiSecret);
        flickr.Children.Add(Small("Sign in to Flickr on the phone once (Settings ▸ Flickr Account). The sign-in is shared with this PC automatically."));
        left.Children.Add(Section("Flickr account", flickr));

        var teamCard = Card();
        teamCard.Children.Add(Label("Team")); teamCard.Children.Add(team);
        teamCard.Children.Add(Label("Event / game (for cards)")); teamCard.Children.Add(gameEvent);
        teamCard.Children.Add(Label("Photographer / logo text")); teamCard.Children.Add(photographer);
        teamCard.Children.Add(Label("Roster: one player per line —  number | name | position   (e.g.  2 | Jordan Smith | QB)")); teamCard.Children.Add(roster);
        teamCard.Children.Add(Small("On the phone, tap a number on the Home screen to put that player on the next cards."));
        teamCard.Children.Add(templatesText);
        right.Children.Add(Section("Team roster & cards", teamCard));

        var cleanup = Card();
        cleanup.Children.Add(autoDelete);
        cleanup.Children.Add(Label("Keep uploaded phone copies for days (0 = keep until you delete them)")); cleanup.Children.Add(keepDays);
        cleanup.Children.Add(Small("Photos on the camera card are never deleted."));
        right.Children.Add(Section("Phone cleanup", cleanup));

        var log = Card(); log.Children.Add(phoneLog);
        right.Children.Add(Section("Phone activity", log));

        page.Children.Add(cols);
        Content = new ScrollViewer { Content = page, VerticalScrollBarVisibility = ScrollBarVisibility.Auto };

        LoadValues();
        Refresh();
        link.StatusChanged += OnStatusChanged;
        link.RemoteChanged += OnRemoteChanged;
        timer.Tick += (_, _) => Refresh();
        timer.Start();
        Closed += (_, _) => { timer.Stop(); link.StatusChanged -= OnStatusChanged; link.RemoteChanged -= OnRemoteChanged; };
    }

    void OnStatusChanged() => Dispatcher.InvokeAsync(Refresh);
    void OnRemoteChanged(IReadOnlyCollection<string> keys) => Dispatcher.InvokeAsync(() =>
    {
        // Don't throw away typing in progress: reload only when nothing here is unsaved.
        bool editing = Current().Any(c => !shown.TryGetValue(c.Key, out var old) || old != c.Value);
        if (editing) { savedText.Text = "The phone changed some settings. Save your edits, then reopen this window to see them."; return; }
        LoadValues(); savedText.Text = $"Updated from the phone at {DateTime.Now:h:mm tt}";
    });

    void LoadValues()
    {
        nextGame.Text = link.GetString("next_session_name");
        albumSuffix.Text = link.GetString("album_suffix");
        tags.Text = link.GetString("tags", "camera photography");
        maxPerAlbum.Text = link.GetInt("album_max_photos", 999).ToString();
        flickrOn.IsChecked = link.GetBool("flickr_upload_enabled", true);
        onlyMe.IsChecked = !link.GetBool("public", true);
        dailyAlbums.IsChecked = link.GetBool("daily_albums_enabled", true);
        exactOrder.IsChecked = link.GetBool("upload_exact_order", true);
        int size = link.GetInt("flickr_upload_long_side", 0);
        uploadSize.SelectedIndex = size == 4096 ? 1 : size == 2048 ? 2 : 0;
        apiKey.Text = link.GetString("flickr_key");
        apiSecret.Text = link.GetString("flickr_secret");
        team.Text = link.GetString("overlay_team");
        gameEvent.Text = link.GetString("overlay_event");
        photographer.Text = link.GetString("overlay_photographer");
        roster.Text = link.GetString("roster_text").Replace("\r\n", "\n").Replace("\n", "\r\n");
        autoDelete.IsChecked = link.GetBool("auto_delete_after_upload", false);
        keepDays.Text = link.GetInt("cleanup_keep_days", 0).ToString();
        var who = link.GetString("flickr_name");
        flickrAccount.Text = string.IsNullOrEmpty(link.GetString("access_token")) ? "Not signed in to Flickr yet" : "Signed in to Flickr" + (who.Length > 0 ? " as " + who : "");
        flickrAccount.Foreground = string.IsNullOrEmpty(link.GetString("access_token")) ? Amber : Green;
        templatesText.Text = link.GetString("overlay_templates_json").Length > 2 ? "Card templates from the phone are backed up on this PC and restored if the phone app is reinstalled." : "";
        shown.Clear();
        foreach (var (k, v) in Current()) shown[k] = v;
    }

    /// <summary>Every editable field as (key, value-as-text).</summary>
    IEnumerable<(string Key, string Value)> Current()
    {
        yield return ("next_session_name", nextGame.Text.Trim());
        yield return ("album_suffix", albumSuffix.Text.Trim());
        yield return ("tags", tags.Text.Trim());
        yield return ("album_max_photos", maxPerAlbum.Text.Trim());
        yield return ("flickr_upload_enabled", (flickrOn.IsChecked == true).ToString());
        yield return ("public", (onlyMe.IsChecked != true).ToString());
        yield return ("daily_albums_enabled", (dailyAlbums.IsChecked == true).ToString());
        yield return ("upload_exact_order", (exactOrder.IsChecked == true).ToString());
        yield return ("flickr_upload_long_side", (uploadSize.SelectedItem is ComboBoxItem ci && ci.Tag is int t ? t : 0).ToString());
        yield return ("flickr_key", apiKey.Text.Trim());
        yield return ("flickr_secret", apiSecret.Text.Trim());
        yield return ("overlay_team", team.Text.Trim());
        yield return ("overlay_event", gameEvent.Text.Trim());
        yield return ("overlay_photographer", photographer.Text.Trim());
        yield return ("roster_text", string.Join("\n", roster.Text.Replace("\r", "").Split('\n').Select(l => l.Trim()).Where(l => l.Length > 0)));
        yield return ("auto_delete_after_upload", (autoDelete.IsChecked == true).ToString());
        yield return ("cleanup_keep_days", keepDays.Text.Trim());
    }

    static readonly HashSet<string> BoolKeys = new() { "flickr_upload_enabled", "public", "daily_albums_enabled", "upload_exact_order", "auto_delete_after_upload" };
    static readonly Dictionary<string, (int Min, int Max)> IntKeys = new() { ["album_max_photos"] = (1, 999), ["flickr_upload_long_side"] = (0, 8192), ["cleanup_keep_days"] = (0, 365) };

    void SaveAll()
    {
        int n = 0;
        foreach (var (k, v) in Current())
        {
            if (shown.TryGetValue(k, out var old) && old == v) continue;
            if (BoolKeys.Contains(k)) link.SetBool(k, v == bool.TrueString);
            else if (IntKeys.TryGetValue(k, out var range)) { if (!int.TryParse(v, out var i)) continue; link.SetInt(k, Math.Clamp(i, range.Min, range.Max)); }
            else link.SetString(k, v);
            shown[k] = v; n++;
        }
        savedText.Text = n == 0 ? "Nothing changed." : $"Saved {n} change{(n == 1 ? "" : "s")} at {DateTime.Now:h:mm tt}. The phone picks it up within 30 seconds on this Wi-Fi.";
        onSaved();
    }

    void RemovePhone()
    {
        var phones = link.Phones;
        if (phones.Count == 0) return;
        var p = phones[^1];
        if (MessageBox.Show(this, $"Remove {p.Name}? It will stop syncing until you pair it again.", "Phone Link", MessageBoxButton.YesNo) == MessageBoxResult.Yes)
        { link.RemovePhone(p.PhoneId); Refresh(); }
    }

    void Refresh()
    {
        var phones = link.Phones;
        var st = link.StatusSnapshot;
        if (phones.Count == 0)
        {
            phoneTitle.Text = "No phone linked yet"; phoneTitle.Foreground = Amber;
            phoneDetail.Text = "Click Pair a phone, then on the phone: Settings ▸ PC Link ▸ Link to PC, and type the code. Both must be on the same Wi-Fi.";
            statsText.Text = "";
        }
        else
        {
            var p = phones[^1];
            bool recent = p.LastSyncUtc > DateTime.UtcNow.AddMinutes(-2);
            phoneTitle.Text = $"{p.Name} · {(recent ? "online on this Wi-Fi" : "not on this Wi-Fi right now")}";
            phoneTitle.Foreground = recent ? Green : Muted;
            phoneDetail.Text = (p.LastSyncUtc == default ? "Not synced yet" : $"Last sync {p.LastSyncUtc.ToLocalTime():MMM d, h:mm:ss tt}") + (Str(st, "app").Length > 0 ? $" · phone app {Str(st, "app")}" : "");
            if (st.Count > 0)
            {
                var album = Str(st, "album");
                statsText.Text =
                    $"Camera: {Fallback(Str(st, "camera"), "not connected")}\n" +
                    (st["sessionActive"]?.GetValue<bool>() == true ? $"Game: {Fallback(Str(st, "sessionName"), "session running")}\n" : "") +
                    $"Received {Num(st, "received")}   ·   Uploaded {Num(st, "uploaded")}   ·   Waiting {Num(st, "pending")}   ·   Failed {Num(st, "failed")}" +
                    (album.Length > 0 ? $"\nAlbum: {album}  {Num(st, "albumCount")}/{link.GetInt("album_max_photos", 999)}" : "") +
                    (Str(st, "uploadSpeed").Length > 0 ? $"\nLast photo upload: {Str(st, "uploadSpeed")}" : "") +
                    (Str(st, "speedTest").Length > 0 ? $"\nSpeed test: {Str(st, "speedTest")}" : "");
                var events = Str(st, "events");
                if (phoneLog.Text != events) phoneLog.Text = events;
            }
        }
        var code = link.CurrentPairCode;
        pairText.Text = code == null ? "" : $"Pairing code:  {code[..3]} {code[3..]}   — on the phone: Settings ▸ PC Link ▸ Link to PC. Good for 10 minutes.";
        pairText.Foreground = Blue;
    }

    static string Str(JsonObject o, string k) { try { return o[k]?.GetValue<string>() ?? ""; } catch { return o[k]?.ToString() ?? ""; } }
    static string Num(JsonObject o, string k) => o[k]?.ToString() ?? "0";
    static string Fallback(string s, string f) => string.IsNullOrWhiteSpace(s) ? f : s;

    // ------------------------------------------------------------------ small UI helpers

    static SolidColorBrush Hex(string hex) { var b = (SolidColorBrush)new BrushConverter().ConvertFrom(hex)!; b.Freeze(); return b; }

    static TextBox Box(bool multi = false) => new()
    {
        Background = Field, Foreground = Text, BorderBrush = Hex("#34424F"), CaretBrush = Text, Padding = new Thickness(8, 6, 8, 6),
        Margin = new Thickness(0, 4, 0, 8), TextWrapping = multi ? TextWrapping.NoWrap : TextWrapping.NoWrap,
        AcceptsReturn = multi, VerticalScrollBarVisibility = multi ? ScrollBarVisibility.Auto : ScrollBarVisibility.Disabled
    };

    static CheckBox Check(string text) => new() { Content = new TextBlock { Text = text, Foreground = Text, TextWrapping = TextWrapping.Wrap }, Margin = new Thickness(0, 4, 0, 4) };
    static TextBlock Label(string text) => new() { Text = text, Foreground = Muted, FontSize = 12, Margin = new Thickness(0, 4, 0, 0), TextWrapping = TextWrapping.Wrap };
    static TextBlock Small(string text) => new() { Text = text, Foreground = Muted, FontSize = 12, Margin = new Thickness(0, 4, 0, 4), TextWrapping = TextWrapping.Wrap };

    static Button Btn(string text, Brush bg) => new()
    {
        Content = text, Background = bg, Foreground = Brushes.White, BorderBrush = Line, Padding = new Thickness(16, 8, 16, 8),
        Margin = new Thickness(0, 0, 10, 0), FontWeight = FontWeights.SemiBold, Cursor = System.Windows.Input.Cursors.Hand
    };

    static StackPanel Card() => new();

    static Border Section(string title, StackPanel content)
    {
        var inner = new StackPanel();
        inner.Children.Add(new TextBlock { Text = title, FontSize = 16, FontWeight = FontWeights.SemiBold, Foreground = Text, Margin = new Thickness(0, 0, 0, 8) });
        inner.Children.Add(content);
        return new Border { Background = Panel, BorderBrush = Line, BorderThickness = new Thickness(1), CornerRadius = new CornerRadius(12), Padding = new Thickness(18), Margin = new Thickness(0, 0, 0, 16), Child = inner };
    }
}
