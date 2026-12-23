using System.Diagnostics.CodeAnalysis;
using System.Formats.Cbor;
using System.Security.Cryptography;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Identity;

// Disposable service for one synthetic account. No keys are provisioned by the runner.
var builder = WebApplication.CreateBuilder(args);
builder.Logging.ClearProviders();
builder.WebHost.ConfigureKestrel(options => options.Limits.MaxRequestBodySize = 128 * 1024);
var origin = Environment.GetEnvironmentVariable("CLIENT_ORIGIN") ?? throw new InvalidOperationException();
builder.Services.AddCors(options => options.AddDefaultPolicy(policy =>
    policy.WithOrigins(origin).WithMethods("POST").WithHeaders("Content-Type", "Authorization")));
builder.Services.ConfigureHttpJsonOptions(options =>
{
    var json = options.SerializerOptions;
    json.AllowDuplicateProperties = false;
    json.PropertyNameCaseInsensitive = false;
    json.UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow;
    json.RespectNullableAnnotations = true;
    json.RespectRequiredConstructorParameters = true;
});
var app = builder.Build();
app.UseCors();
app.Use(async (context, next) =>
{
    context.Response.Headers.CacheControl = "no-store";
    try { await next(context); }
    catch (Exception ex) when (ex is InvalidDataException or FormatException or CryptographicException or JsonException)
    {
        context.Response.StatusCode = 400;
    }
});
app.MapGet("/health", () => Results.Text("ready"));

var gate = new object();
var passwords = new PasswordHasher<string>();
// Match JSON.stringify for the synthetic account and base64 fields, including '+'.
var bindingJson = new JsonSerializerOptions { Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping };
string account = "", passwordHash = "", ticket = "", root = "", binding = "", generation = "", tip = "";
Setup? initial = null;
Proof? latest = null;
var sessions = new Dictionary<string, Session>();
var challenges = new Dictionary<string, Challenge>();
var active = new Dictionary<string, Keys>();
var knownDevices = new HashSet<string>();
var knownKeys = new HashSet<string>();
var generations = new HashSet<string>();

app.MapPost("/register", (Registration registration) =>
{
    lock (gate)
    {
        Require(initial == null && registration.Account != "" && registration.Password != "");
        if (account != "")
        {
            CheckCredentials(registration.Account, registration.Password);
            Require(root == registration.Root && binding == registration.Binding);
            return new { ticket };
        }
        Require(Decode(registration.Root).Length == 32 && Decode(registration.Binding).Length == 32);
        passwordHash = passwords.HashPassword(registration.Account, registration.Password);
        account = registration.Account;
        root = registration.Root;
        binding = registration.Binding;
        ticket = Token();
        return new { ticket };
    }
});
app.MapPost("/setup", (Setup setup) =>
{
    lock (gate)
    {
        Require(ticket != "" && setup.Ticket == ticket && setup.Root == root);
        if (initial is null)
        {
            Require(setup.Generation != "" && setup.Package != "" && setup.Archive != "");
            var digest = Digest(setup.Package);
            string[] fields = [account, root, setup.Device, setup.PublicKey, setup.Approval, setup.Recovery,
                setup.Generation, digest, Digest(setup.Archive)];
            Require(binding == Digest(JsonSerializer.Serialize(fields, bindingJson)));
            var proof = new Proof("setup", ticket, setup.Generation, setup.Root, setup.Device,
                setup.PublicKey, setup.Approval, setup.Recovery, digest, setup.Signature);
            Verify(setup.PublicKey, setup.Root, proof);
            CheckKey(setup.Recovery);
            Enroll(setup.Device, proof, setup.Recovery);
            knownKeys.Add(setup.Recovery);
            initial = setup;
            generation = setup.Generation;
            generations.Add(generation);
            tip = setup.Root;
        }
        // A lost response can be retried exactly, even after membership advances.
        Require(setup == initial);
        return new { setup.Generation, tip = setup.Root };
    }
});
app.MapPost("/login", (Credentials credentials) =>
{
    lock (gate)
    {
        CheckCredentials(credentials.Account, credentials.Password);
        var session = Token();
        sessions.Add(session, new Session());
        return new { session };
    }
});
app.MapPost("/evidence", (HttpRequest request, Empty body) =>
{
    lock (gate)
    {
        Authenticate(request);
        Require(initial != null);
        return new { initial.Root, initial.Package, generation, tip, latest };
    }
});
app.MapPost("/challenge", (HttpRequest request, Intent intent) =>
{
    lock (gate)
    {
        var session = Authenticate(request);
        Require(initial != null && intent.Purpose is "pair" or "device" or "recover" or "read");
        var nonce = Token();
        challenges.Add(nonce, new Challenge(session, intent.Purpose, generation, tip, DateTime.UtcNow.AddMinutes(2)));
        return new { nonce };
    }
});
app.MapPost("/prove", (HttpRequest request, Proof proof) =>
{
    lock (gate)
    {
        var session = Authenticate(request);
        Require(initial != null && challenges.TryGetValue(proof.Nonce, out var challenge) &&
            challenge.Session == session && challenge.Expires > DateTime.UtcNow &&
            challenge.Purpose == proof.Purpose && challenge.Generation == generation &&
            challenge.Tip == tip && proof.Generation == generation && proof.Tip == tip);
        string committedTip;
        switch (proof.Purpose)
        {
            case "read":
                Require(proof.Device == "" && proof.PublicKey == "" && proof.Approval == "" && proof.Next == "");
                Verify(initial.Recovery, initial.Root, proof);
                challenges.Remove(proof.Nonce);
                session.ReadTip = tip;
                return Results.Ok(new { generation, tip, initial.Archive });
            case "recover":
                Require(session.ReadTip == tip && proof.Next != "" && !generations.Contains(proof.Next));
                committedTip = Verify(initial.Recovery, initial.Root, proof);
                Enroll(proof.Device, proof, initial.Recovery);
                generation = proof.Next;
                generations.Add(generation);
                sessions.Clear();
                break;
            case "pair":
                Require(active.TryGetValue(proof.Device, out var actor));
                committedTip = Verify(actor.Approval, initial.Root, proof);
                VerifyApplicant(proof);
                Enroll(proof.Next, proof, initial.Recovery);
                break;
            case "device":
                Require(proof.Next == "" && active.TryGetValue(proof.Device, out var keys) &&
                    keys.Service == proof.PublicKey && keys.Approval == proof.Approval);
                Verify(proof.PublicKey, initial.Root, proof);
                challenges.Remove(proof.Nonce);
                return Results.Ok(new { generation, tip });
            default:
                return Results.BadRequest();
        }
        latest = proof;
        tip = committedTip;
        challenges.Clear();
        return Results.Ok(new { generation, tip });
    }
});
app.Run();

void CheckCredentials(string name, string password)
{
    Require(account != "" && account == name &&
        passwords.VerifyHashedPassword(account, passwordHash, password) != PasswordVerificationResult.Failed);
}

Session Authenticate(HttpRequest request)
{
    var header = request.Headers.Authorization.ToString();
    Require(header.StartsWith("Bearer ", StringComparison.Ordinal));
    Require(sessions.TryGetValue(header[7..], out var session) && session.Expires > DateTime.UtcNow);
    return session;
}

void Enroll(string device, Proof proof, string recovery)
{
    Require(device != "" && !knownDevices.Contains(device) && proof.PublicKey != proof.Approval &&
        proof.PublicKey != recovery && proof.Approval != recovery &&
        !knownKeys.Contains(proof.PublicKey) && !knownKeys.Contains(proof.Approval));
    CheckKey(proof.PublicKey);
    CheckKey(proof.Approval);
    // Keep retired identifiers and both key roles across generation changes.
    if (proof.Purpose == "recover")
        active.Clear();
    active.Add(device, new Keys(proof.PublicKey, proof.Approval));
    knownDevices.Add(device);
    knownKeys.Add(proof.PublicKey);
    knownKeys.Add(proof.Approval);
}

void VerifyApplicant(Proof proof)
{
    var parts = JsonSerializer.Deserialize<string[]>(proof.Binding);
    Require(parts is [not null, not null, not null]);
    Require(long.TryParse(parts[0], out var expires) && expires > DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
    Require(Decode(parts[1]).Length == 32);
    CheckKey(proof.PublicKey);
    string[] fields = ["mood", "1", "join", "test", account, root, generation, tip,
        proof.Next, proof.PublicKey, proof.Approval, parts[0], parts[1]];
    VerifyFields(proof.PublicKey, fields, parts[2]);
}

string Verify(string signer, string root, Proof proof)
{
    string[] fields = ["mood", "1", proof.Purpose, "test", account, root, proof.Generation, proof.Tip,
        proof.Nonce, proof.Device, proof.PublicKey, proof.Approval, proof.Next, proof.Binding];
    return VerifyFields(signer, fields, proof.Signature);
}

static string VerifyFields(string signer, string[] fields, string encodedSignature)
{
    var body = new CborWriter(CborConformanceMode.Canonical);
    body.WriteStartArray(fields.Length);
    foreach (var field in fields)
        body.WriteTextString(field);
    body.WriteEndArray();
    var payload = body.Encode();
    var input = new CborWriter(CborConformanceMode.Canonical);
    input.WriteStartArray(4);
    input.WriteTextString("Signature1");
    input.WriteByteString([0xa2, 1, 0x28, 4, 0x41, 1]);
    input.WriteByteString([]);
    input.WriteByteString(payload);
    input.WriteEndArray();
    var signature = Decode(encodedSignature);
    using var key = ECDsa.Create();
    key.ImportSubjectPublicKeyInfo(Decode(signer), out _);
    Require(signature.Length == 64 && key.VerifyData(input.Encode(), signature, HashAlgorithmName.SHA256,
        DSASignatureFormat.IeeeP1363FixedFieldConcatenation));
    return Convert.ToBase64String(SHA256.HashData(payload));
}

static void CheckKey(string encoded)
{
    using var key = ECDsa.Create();
    var bytes = Decode(encoded);
    key.ImportSubjectPublicKeyInfo(bytes, out var read);
    Require(read == bytes.Length && key.ExportParameters(false).Curve.Oid.Value == ECCurve.NamedCurves.nistP256.Oid.Value &&
        bytes.AsSpan().SequenceEqual(key.ExportSubjectPublicKeyInfo()));
}

static byte[] Decode(string value)
{
    var bytes = Convert.FromBase64String(value);
    Require(Convert.ToBase64String(bytes) == value);
    return bytes;
}

static string Token() => Convert.ToBase64String(RandomNumberGenerator.GetBytes(32));
static string Digest(string value) => Convert.ToBase64String(SHA256.HashData(Encoding.UTF8.GetBytes(value)));

static void Require([DoesNotReturnIf(false)] bool valid)
{
    if (!valid)
        throw new InvalidDataException();
}

record Empty();
record Registration(string Account, string Password, string Root, string Binding);
record Credentials(string Account, string Password);
record Setup(string Ticket, string Root, string Package, string Archive, string Device, string PublicKey,
    string Approval, string Recovery, string Generation, string Signature);
record Intent(string Purpose);
record Proof(string Purpose, string Nonce, string Generation, string Tip, string Device, string PublicKey,
    string Approval, string Next, string Binding, string Signature);
record Keys(string Service, string Approval);
record Challenge(Session Session, string Purpose, string Generation, string Tip, DateTime Expires);
class Session
{
    public DateTime Expires { get; } = DateTime.UtcNow.AddMinutes(5);
    public string? ReadTip { get; set; }
}
