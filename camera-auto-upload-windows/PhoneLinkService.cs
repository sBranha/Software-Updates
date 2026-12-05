using System.Buffers.Binary;
using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace CameraAutoUpload.Windows;

/// <summary>
/// Phone Link (1.0.9): two-way settings sync with the Camera Auto Upload phone app on home Wi-Fi.
/// The phone finds the PC with a UDP broadcast (port 2123), pairs once with a 6-digit code, then
/// syncs over TCP 2122. Every frame after the first is AES-256-GCM with the pairing key; each
/// setting carries the time it last changed and the newer side wins, key by key.
/// </summary>
public sealed class PhoneLinkService : IDisposable
{
    public const int TcpPort = 2122, UdpPort = 2123;
    static readonly string StateFile = Path.Combine(AppPaths.Root, "phone-link.json");

    public sealed class PairedPhone
    {
        public string PhoneId { get; set; } = "";
        public string Name { get; set; } = "";
        public string Token { get; set; } = "";
        public DateTime PairedUtc { get; set; } = DateTime.UtcNow;
        public DateTime LastSyncUtc { get; set; }
    }

    public sealed class State
    {
        public string PcId { get; set; } = Convert.ToHexString(RandomNumberGenerator.GetBytes(8));
        public List<PairedPhone> Phones { get; set; } = new();
        public JsonObject Values { get; set; } = new();
        public JsonObject Status { get; set; } = new();
    }

    readonly object gate = new();
    State state = new();
    TcpListener? tcp;
    UdpClient? udp;
    CancellationTokenSource? cts;
    string? pairCode;
    DateTime pairCodeExpiresUtc;

    public event Action<string>? Log;
    /// <summary>Raised (on a background thread) after a sync, with the keys the phone changed.</summary>
    public event Action<IReadOnlyCollection<string>>? RemoteChanged;
    public event Action? StatusChanged;

    public static string PcName => Environment.MachineName;

    public void Start()
    {
        Load();
        cts = new CancellationTokenSource();
        try
        {
            tcp = new TcpListener(IPAddress.Any, TcpPort);
            tcp.Start();
            _ = Task.Run(() => AcceptLoop(cts.Token));
        }
        catch (Exception ex) { Log?.Invoke($"Phone Link could not listen on port {TcpPort}: {ex.Message}"); }
        try
        {
            udp = new UdpClient(new IPEndPoint(IPAddress.Any, UdpPort)) { EnableBroadcast = true };
            _ = Task.Run(() => DiscoveryLoop(cts.Token));
        }
        catch (Exception ex) { Log?.Invoke($"Phone Link discovery unavailable (UDP {UdpPort}): {ex.Message}"); }
    }

    public void Dispose()
    {
        try { cts?.Cancel(); } catch { }
        try { tcp?.Stop(); } catch { }
        try { udp?.Dispose(); } catch { }
    }

    // ------------------------------------------------------------------ public state for the window

    public IReadOnlyList<PairedPhone> Phones { get { lock (gate) return state.Phones.ToList(); } }
    public JsonObject StatusSnapshot { get { lock (gate) return (JsonObject)state.Status.DeepClone(); } }

    public string? CurrentPairCode
    {
        get { lock (gate) return pairCode != null && DateTime.UtcNow < pairCodeExpiresUtc ? pairCode : null; }
    }

    public string BeginPairing()
    {
        lock (gate)
        {
            pairCode = RandomNumberGenerator.GetInt32(0, 1_000_000).ToString("D6");
            pairCodeExpiresUtc = DateTime.UtcNow.AddMinutes(10);
            return pairCode;
        }
    }

    public void RemovePhone(string phoneId)
    {
        lock (gate) { state.Phones.RemoveAll(p => p.PhoneId == phoneId); Save(); }
        StatusChanged?.Invoke();
    }

    public string GetString(string key, string fallback = "")
    {
        lock (gate) return state.Values[key] is JsonObject o && o["v"] is JsonValue v ? (v.TryGetValue<string>(out var s) ? s : v.ToString()) : fallback;
    }
    public bool GetBool(string key, bool fallback)
    {
        lock (gate) return state.Values[key] is JsonObject o && o["v"] is JsonValue v && v.TryGetValue<bool>(out var b) ? b : fallback;
    }
    public int GetInt(string key, int fallback)
    {
        lock (gate) return state.Values[key] is JsonObject o && o["v"] is JsonValue v && v.TryGetValue<int>(out var i) ? i : fallback;
    }

    public bool Has(string key) { lock (gate) return state.Values[key] is JsonObject; }

    /// <summary>Edit on the PC. Stamped with "now" only when the value really changes.</summary>
    public void SetString(string key, string value) => Set(key, "s", JsonValue.Create(value ?? ""));
    public void SetBool(string key, bool value) => Set(key, "b", JsonValue.Create(value));
    public void SetInt(string key, int value) => Set(key, "i", JsonValue.Create(value));

    void Set(string key, string type, JsonNode? value)
    {
        lock (gate)
        {
            var existing = state.Values[key] as JsonObject;
            if (existing != null && JsonNode.DeepEquals(existing["v"], value)) return;
            state.Values[key] = new JsonObject { ["t"] = type, ["v"] = value?.DeepClone(), ["ts"] = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() };
            Save();
        }
    }

    // ------------------------------------------------------------------ network

    async Task DiscoveryLoop(CancellationToken ct)
    {
        while (!ct.IsCancellationRequested && udp != null)
        {
            try
            {
                var r = await udp.ReceiveAsync(ct);
                if (Encoding.UTF8.GetString(r.Buffer) != "NAU-DISCOVER") continue;
                string pcId; lock (gate) pcId = state.PcId;
                var reply = Encoding.UTF8.GetBytes($"NAU-HERE|{PcName.Replace("|", " ")}|{TcpPort}|{pcId}");
                await udp.SendAsync(reply, reply.Length, r.RemoteEndPoint);
            }
            catch (OperationCanceledException) { break; }
            catch (ObjectDisposedException) { break; }
            catch { await Task.Delay(200, CancellationToken.None); }
        }
    }

    async Task AcceptLoop(CancellationToken ct)
    {
        while (!ct.IsCancellationRequested && tcp != null)
        {
            try
            {
                var client = await tcp.AcceptTcpClientAsync(ct);
                _ = Task.Run(() => Handle(client));
            }
            catch (OperationCanceledException) { break; }
            catch (ObjectDisposedException) { break; }
            catch (Exception ex) { Log?.Invoke("Phone Link: " + ex.Message); await Task.Delay(500, CancellationToken.None); }
        }
    }

    void Handle(TcpClient client)
    {
        using var _ = client;
        try
        {
            client.ReceiveTimeout = 15000; client.SendTimeout = 15000;
            var stream = client.GetStream();
            var hello = JsonNode.Parse(Encoding.UTF8.GetString(ReadFrame(stream))) as JsonObject;
            var op = hello?["op"]?.GetValue<string>() ?? "";
            var phoneId = hello?["phoneId"]?.GetValue<string>() ?? "";
            if (op == "pair") HandlePair(stream, hello!, phoneId);
            else if (op == "sync") HandleSync(stream, phoneId);
        }
        catch (Exception ex) { Log?.Invoke("Phone Link connection: " + ex.Message); }
    }

    void HandlePair(NetworkStream stream, JsonObject hello, string phoneId)
    {
        string? code;
        lock (gate) code = pairCode != null && DateTime.UtcNow < pairCodeExpiresUtc ? pairCode : null;
        if (code == null || string.IsNullOrWhiteSpace(phoneId)) { Log?.Invoke("A phone tried to link, but no pairing code is showing. Click Pair a phone first."); return; }
        var token = Convert.ToBase64String(RandomNumberGenerator.GetBytes(32));
        var name = hello["name"]?.GetValue<string>() ?? "Phone";
        string pcId;
        lock (gate)
        {
            state.Phones.RemoveAll(p => p.PhoneId == phoneId);
            state.Phones.Add(new PairedPhone { PhoneId = phoneId, Name = name, Token = token });
            pairCode = null;
            pcId = state.PcId;
            Save();
        }
        var reply = new JsonObject { ["token"] = token, ["pcName"] = PcName, ["pcId"] = pcId };
        WriteFrame(stream, Encrypt(PairKey(code), Encoding.UTF8.GetBytes(reply.ToJsonString())));
        Log?.Invoke($"Phone linked: {name}");
        StatusChanged?.Invoke();
    }

    void HandleSync(NetworkStream stream, string phoneId)
    {
        PairedPhone? phone;
        lock (gate) phone = state.Phones.FirstOrDefault(p => p.PhoneId == phoneId);
        if (phone == null) { WriteFrame(stream, Array.Empty<byte>()); return; } // empty frame = "not linked any more"
        var key = Convert.FromBase64String(phone.Token);
        var req = JsonNode.Parse(Encoding.UTF8.GetString(Decrypt(key, ReadFrame(stream)))) as JsonObject ?? new JsonObject();

        var changed = new List<string>();
        JsonObject reply;
        lock (gate)
        {
            if (req["values"] is JsonObject incoming)
            {
                foreach (var (k, node) in incoming)
                {
                    if (node is not JsonObject v) continue;
                    long ts = v["ts"]?.GetValue<long>() ?? 0;
                    long mine = state.Values[k] is JsonObject cur ? cur["ts"]?.GetValue<long>() ?? 0 : -1;
                    if (ts > mine) { state.Values[k] = v.DeepClone(); changed.Add(k); }
                }
            }
            if (req["status"] is JsonObject st)
            {
                var status = (JsonObject)st.DeepClone();
                status["phoneName"] = phone.Name;
                status["syncedAt"] = DateTime.Now.ToString("h:mm:ss tt");
                state.Status = status;
            }
            phone.LastSyncUtc = DateTime.UtcNow;
            Save();
            reply = new JsonObject { ["values"] = state.Values.DeepClone(), ["pcName"] = PcName, ["pcId"] = state.PcId };
        }
        WriteFrame(stream, Encrypt(key, Encoding.UTF8.GetBytes(reply.ToJsonString())));
        if (changed.Count > 0) { Log?.Invoke($"Phone Link: {changed.Count} setting(s) changed on the phone"); RemoteChanged?.Invoke(changed); }
        StatusChanged?.Invoke();
    }

    static byte[] ReadFrame(NetworkStream s)
    {
        var len = new byte[4]; s.ReadExactly(len);
        int n = BinaryPrimitives.ReadInt32BigEndian(len);
        if (n < 0 || n > 16 * 1024 * 1024) throw new IOException("Bad frame");
        var b = new byte[n]; s.ReadExactly(b); return b;
    }

    static void WriteFrame(NetworkStream s, byte[] b)
    {
        var len = new byte[4]; BinaryPrimitives.WriteInt32BigEndian(len, b.Length);
        s.Write(len); s.Write(b); s.Flush();
    }

    // AES-256-GCM frame: 12-byte nonce + ciphertext + 16-byte tag (matches Java's AES/GCM/NoPadding output).
    static byte[] Encrypt(byte[] key, byte[] plain)
    {
        var nonce = RandomNumberGenerator.GetBytes(12);
        var ct = new byte[plain.Length]; var tag = new byte[16];
        using (var aes = new AesGcm(key, 16)) aes.Encrypt(nonce, plain, ct, tag);
        var o = new byte[12 + ct.Length + 16];
        nonce.CopyTo(o, 0); ct.CopyTo(o, 12); tag.CopyTo(o, 12 + ct.Length);
        return o;
    }

    static byte[] Decrypt(byte[] key, byte[] data)
    {
        if (data.Length < 28) throw new CryptographicException("Short frame");
        var nonce = data.AsSpan(0, 12); var tag = data.AsSpan(data.Length - 16); var ct = data.AsSpan(12, data.Length - 28);
        var plain = new byte[ct.Length];
        using (var aes = new AesGcm(key, 16)) aes.Decrypt(nonce, ct, tag, plain);
        return plain;
    }

    static byte[] PairKey(string code) => SHA256.HashData(Encoding.UTF8.GetBytes("NAU-pair:" + code));

    // ------------------------------------------------------------------ persistence

    void Load()
    {
        lock (gate)
        {
            try { if (File.Exists(StateFile)) state = JsonSerializer.Deserialize<State>(File.ReadAllText(StateFile), JsonOptions.Default) ?? new(); }
            catch { state = new(); }
        }
    }

    // Caller holds the gate.
    void Save()
    {
        try { AppPaths.Ensure(); AtomicFile.WriteAllText(StateFile, JsonSerializer.Serialize(state, JsonOptions.Default)); }
        catch (Exception ex) { Log?.Invoke("Phone Link save: " + ex.Message); }
    }
}
