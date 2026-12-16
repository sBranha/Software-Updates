// Camera helper for Photo Import (Windows).
// Talks to cameras plugged in by USB (MTP / PTP) through Windows Portable Devices,
// and prints one JSON object per line so the app can read it as it goes.
//
//   CameraHelper watch                 -> {"type":"devices","devices":[...]} every 2 seconds
//   CameraHelper info  <deviceId>      -> {"type":"info", model, serial, battery, storages}
//   CameraHelper files <deviceId>      -> {"type":"file", ...} per photo, then {"type":"done"}
//   CameraHelper copy  <deviceId> <plan.json>
//        plan.json = [{"src":"\\Card 1\\DCIM\\...","dest":"C:\\...\\DSC_0001.NEF"}, ...]
//        -> {"type":"copied","index":n,"bytes":b} or {"type":"failed","index":n,"message":"..."}, then {"type":"done"}
//   CameraHelper thumbs <deviceId> <plan.json>
//        same plan shape; saves the camera's small preview of each photo
//        -> {"type":"thumb","index":n} or {"type":"nothumb","index":n}, then {"type":"done"}

using System.Reflection;
using System.Text;
using System.Text.Json;
using MediaDevices;

namespace CameraHelper;

public static class Program
{
    static readonly JsonSerializerOptions Json = new() { PropertyNamingPolicy = JsonNamingPolicy.CamelCase };

    static void Out(object value)
    {
        Console.Out.WriteLine(JsonSerializer.Serialize(value, Json));
        Console.Out.Flush();
    }

    public static int Main(string[] args)
    {
        Console.OutputEncoding = new UTF8Encoding(false);
        Console.InputEncoding = new UTF8Encoding(false);
        var command = args.Length > 0 ? args[0] : "";
        try
        {
            switch (command)
            {
                case "watch":
                    while (true)
                    {
                        Out(new { type = "devices", devices = ListDevices() });
                        Thread.Sleep(2000);
                    }
                case "list":
                    Out(new { type = "devices", devices = ListDevices() });
                    return 0;
                case "info":
                    Out(Info(Arg(args, 1)));
                    return 0;
                case "files":
                    ListFiles(Arg(args, 1));
                    return 0;
                case "copy":
                    return Copy(Arg(args, 1), Arg(args, 2));
                case "thumbs":
                    return Thumbs(Arg(args, 1), Arg(args, 2));
                default:
                    Console.Error.WriteLine("usage: CameraHelper watch | list | info <id> | files <id> | copy <id> <plan.json>");
                    return 2;
            }
        }
        catch (Exception e)
        {
            Out(new { type = "error", message = e.Message });
            return 1;
        }
    }

    static string Arg(string[] args, int i) =>
        args.Length > i ? args[i] : throw new ArgumentException("Missing argument " + i);

    // Reads a property by name without failing if this version of the library or device lacks it.
    static object? Prop(object target, string name)
    {
        try
        {
            var p = target.GetType().GetProperty(name, BindingFlags.Public | BindingFlags.Instance);
            return p?.GetValue(target);
        }
        catch
        {
            return null;
        }
    }

    static string? Str(object target, string name) => Prop(target, name)?.ToString();

    static List<object> ListDevices()
    {
        var list = new List<object>();
        foreach (var d in MediaDevice.GetDevices())
        {
            try
            {
                list.Add(new
                {
                    id = d.DeviceId,
                    name = Str(d, "FriendlyName") ?? Str(d, "Description") ?? "Camera",
                    description = Str(d, "Description") ?? "",
                    manufacturer = Str(d, "Manufacturer") ?? ""
                });
            }
            catch
            {
                // Skip a device Windows can't describe.
            }
        }
        return list;
    }

    static MediaDevice Find(string id) =>
        MediaDevice.GetDevices().FirstOrDefault(d => d.DeviceId == id)
        ?? throw new InvalidOperationException("The camera is no longer connected.");

    static string[] Dirs(MediaDevice d, string path)
    {
        try { return d.GetDirectories(path) ?? Array.Empty<string>(); }
        catch { return Array.Empty<string>(); }
    }

    static string LastPart(string path) => path.TrimEnd('\\').Split('\\').Last();

    // Finds DCIM folders: at the top, inside each storage (card slot), or one level deeper.
    // Names are compared without regard to upper/lower case.
    static List<(string name, string dcim)> Storages(MediaDevice d)
    {
        var result = new List<(string, string)>();
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        void Add(string label, string dcim)
        {
            if (seen.Add(dcim)) result.Add((label, dcim));
        }
        foreach (var top in Dirs(d, @"\"))
        {
            if (LastPart(top).Equals("DCIM", StringComparison.OrdinalIgnoreCase)) { Add("Card", top); continue; }
            foreach (var child in Dirs(d, top))
            {
                if (LastPart(child).Equals("DCIM", StringComparison.OrdinalIgnoreCase)) { Add(LastPart(top), child); continue; }
                foreach (var grand in Dirs(d, child))
                    if (LastPart(grand).Equals("DCIM", StringComparison.OrdinalIgnoreCase)) Add(LastPart(top), grand);
            }
        }
        return result;
    }

    static List<string> TopFolders(MediaDevice d)
    {
        var list = new List<string>();
        foreach (var top in Dirs(d, @"\"))
        {
            var kids = Dirs(d, top).Select(LastPart).Take(6);
            list.Add(LastPart(top) + (kids.Any() ? " (" + string.Join(", ", kids) + ")" : ""));
        }
        return list;
    }

    static object Info(string id)
    {
        var d = Find(id);
        d.Connect();
        try
        {
            int? battery = null;
            var level = Prop(d, "PowerLevel");
            if (level != null && int.TryParse(level.ToString(), out var b) && b >= 0 && b <= 100) battery = b;
            return new
            {
                type = "info",
                id,
                name = Str(d, "FriendlyName") ?? "Camera",
                manufacturer = Str(d, "Manufacturer") ?? "",
                model = Str(d, "Model") ?? Str(d, "FriendlyName") ?? "Camera",
                serial = Str(d, "SerialNumber") ?? "",
                battery,
                storages = Storages(d).Select(s => s.name).ToList(),
                folders = TopFolders(d)
            };
        }
        finally
        {
            d.Disconnect();
        }
    }

    static DateTime? FileDate(object info)
    {
        foreach (var name in new[] { "DateAuthored", "CreationTime", "LastWriteTime" })
        {
            if (Prop(info, name) is DateTime dt && dt.Year > 1990) return dt;
        }
        return null;
    }

    // Photos protected in the camera show up as read-only / not deletable over USB.
    // Returns null when the camera doesn't say.
    static bool? Protected(object info)
    {
        var attrs = Prop(info, "Attributes")?.ToString();
        if (!string.IsNullOrEmpty(attrs)) return attrs.IndexOf("ReadOnly", StringComparison.OrdinalIgnoreCase) >= 0;
        var canDelete = Prop(info, "CanDelete");
        if (canDelete is bool b) return !b;
        return null;
    }

    static void ListFiles(string id)
    {
        var d = Find(id);
        d.Connect();
        try
        {
            var count = 0;
            foreach (var (storage, dcim) in Storages(d))
            {
                foreach (var path in d.EnumerateFiles(dcim, "*.*", SearchOption.AllDirectories))
                {
                    long size = 0;
                    DateTime? date = null;
                    bool? rated = null;
                    try
                    {
                        var info = d.GetFileInfo(path);
                        size = Convert.ToInt64(Prop(info, "Length") ?? 0L);
                        date = FileDate(info);
                        rated = Protected(info);
                    }
                    catch
                    {
                        // Keep the file with what we know.
                    }
                    Out(new
                    {
                        type = "file",
                        path,
                        name = Path.GetFileName(path.Replace('\\', '/')),
                        size,
                        date = date?.ToString("yyyy-MM-ddTHH:mm:ss"),
                        storage,
                        rated
                    });
                    count++;
                }
            }
            Out(new { type = "done", count });
        }
        finally
        {
            d.Disconnect();
        }
    }

    sealed class PlanItem
    {
        public string Src { get; set; } = "";
        public string Dest { get; set; } = "";
    }

    static int Thumbs(string id, string planPath)
    {
        var plan = JsonSerializer.Deserialize<List<PlanItem>>(File.ReadAllText(planPath, Encoding.UTF8), Json)
                   ?? new List<PlanItem>();
        var d = Find(id);
        var method = d.GetType().GetMethod("DownloadThumbnail", new[] { typeof(string), typeof(Stream) });
        d.Connect();
        try
        {
            for (var i = 0; i < plan.Count; i++)
            {
                var item = plan[i];
                var temp = item.Dest + ".part";
                try
                {
                    if (method == null) throw new NotSupportedException("No thumbnail support");
                    Directory.CreateDirectory(Path.GetDirectoryName(item.Dest)!);
                    using (var fs = new FileStream(temp, FileMode.Create, FileAccess.Write))
                    {
                        method.Invoke(d, new object[] { item.Src, fs });
                    }
                    if (new FileInfo(temp).Length < 200) throw new InvalidDataException("Empty thumbnail");
                    File.Move(temp, item.Dest, true);
                    Out(new { type = "thumb", index = i });
                }
                catch
                {
                    try { if (File.Exists(temp)) File.Delete(temp); } catch { }
                    Out(new { type = "nothumb", index = i });
                }
            }
            Out(new { type = "done" });
            return 0;
        }
        finally
        {
            d.Disconnect();
        }
    }

    static int Copy(string id, string planPath)
    {
        var plan = JsonSerializer.Deserialize<List<PlanItem>>(File.ReadAllText(planPath, Encoding.UTF8), Json)
                   ?? new List<PlanItem>();
        var d = Find(id);
        d.Connect();
        try
        {
            for (var i = 0; i < plan.Count; i++)
            {
                var item = plan[i];
                var temp = item.Dest + ".part";
                try
                {
                    Directory.CreateDirectory(Path.GetDirectoryName(item.Dest)!);
                    using (var fs = new FileStream(temp, FileMode.Create, FileAccess.Write, FileShare.None, 1 << 20))
                    {
                        d.DownloadFile(item.Src, fs);
                    }
                    var bytes = new FileInfo(temp).Length;
                    File.Move(temp, item.Dest, false);
                    Out(new { type = "copied", index = i, bytes });
                }
                catch (Exception e)
                {
                    try { if (File.Exists(temp)) File.Delete(temp); } catch { }
                    Out(new { type = "failed", index = i, message = e.Message });
                }
            }
            Out(new { type = "done" });
            return 0;
        }
        finally
        {
            d.Disconnect();
        }
    }
}
