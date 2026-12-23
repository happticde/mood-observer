using System.Collections.Concurrent;
using System.Formats.Cbor;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Serialization;

// Single synthetic scope. The runner provisions the writer independently of each upload.
var builder = WebApplication.CreateBuilder(args);
builder.Logging.ClearProviders();
builder.WebHost.ConfigureKestrel(options => options.Limits.MaxRequestBodySize = 16 * 1024);
var origin = Environment.GetEnvironmentVariable("CLIENT_ORIGIN") ?? throw new InvalidOperationException();
var publicKey = Convert.FromBase64String(Environment.GetEnvironmentVariable("WRITER_SPKI") ?? "");
using var pinned = ECDsa.Create();
pinned.ImportSubjectPublicKeyInfo(publicKey, out int consumed);
var parameters = pinned.ExportParameters(false);
Require(consumed == publicKey.Length && parameters.Curve.Oid.Value == ECCurve.NamedCurves.nistP256.Oid.Value);

builder.Services.AddCors(options => options.AddDefaultPolicy(policy =>
    policy.WithOrigins(origin).WithMethods("POST").WithHeaders("Content-Type")));
var app = builder.Build();
app.Use((context, next) =>
{
    context.Response.Headers.CacheControl = "no-store";
    return next(context);
});
app.UseCors();
// This independent test key exercises the reverse direction. It cannot grant access.
using var diagnostic = ECDsa.Create(ECCurve.NamedCurves.nistP256);
var diagnosticKey = Convert.ToBase64String(diagnostic.ExportSubjectPublicKeyInfo());
app.MapGet("/health", () => Results.Text(diagnosticKey));

var commits = new ConcurrentDictionary<string, Upload>();
var json = new JsonSerializerOptions(JsonSerializerDefaults.Web)
{
    PropertyNameCaseInsensitive = false,
    UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow,
    AllowDuplicateProperties = false
};
app.MapPost("/sync", async (HttpRequest request) =>
{
    if (!request.HasJsonContentType())
        return Results.BadRequest();
    try
    {
        var upload = await request.ReadFromJsonAsync<Upload>(json, request.HttpContext.RequestAborted);
        if (upload is not { Record: not null, Copy: not null })
            return Results.BadRequest();

        using var writer = ECDsa.Create(parameters);
        var record = Verify(upload.Record, writer);
        var copy = Verify(upload.Copy, writer);
        var operation = CheckRecord(record);
        CheckCopy(copy, SHA256.HashData(record));

        // Return the first signed bytes, even after re-encryption for a retry.
        var saved = commits.GetOrAdd(operation, upload);
        var proof = Receipt(saved, diagnostic);
        return Results.Json(new { saved.Record, saved.Copy, proof },
            statusCode: ReferenceEquals(saved, upload) ? 201 : 200);
    }
    catch (Exception ex) when (ex is JsonException or CborContentException or CryptographicException
        or InvalidDataException or InvalidOperationException or OverflowException or BadHttpRequestException)
    {
        return Results.BadRequest();
    }
});
app.Run();

static void Require(bool condition)
{
    if (!condition)
        throw new InvalidDataException();
}

static byte[] Verify(byte[] message, ECDsa writer)
{
    var envelope = new CborReader(message, CborConformanceMode.Canonical);
    Require((ulong)envelope.ReadTag() == 18 && envelope.ReadStartArray() == 4);
    var headers = envelope.ReadByteString();
    // Exactly {1: -9, 4: h'01'} (ESP256 and the pinned writer key identifier).
    Require(headers.AsSpan().SequenceEqual(new byte[] { 0xa2, 1, 0x28, 4, 0x41, 1 }));
    Require(envelope.ReadStartMap() == 0);
    envelope.ReadEndMap();
    var body = envelope.ReadByteString();
    var signature = envelope.ReadByteString();
    envelope.ReadEndArray();
    Require(envelope.BytesRemaining == 0 && signature.Length == 64);

    Require(writer.VerifyData(SignatureInput(headers, body), signature, HashAlgorithmName.SHA256,
        DSASignatureFormat.IeeeP1363FixedFieldConcatenation));
    return body;
}

static byte[] SignatureInput(byte[] headers, byte[] body)
{
    var input = new CborWriter(CborConformanceMode.Canonical);
    input.WriteStartArray(4);
    input.WriteTextString("Signature1");
    input.WriteByteString(headers);
    input.WriteByteString(Array.Empty<byte>());
    input.WriteByteString(body);
    input.WriteEndArray();
    return input.Encode();
}

static byte[] Receipt(Upload saved, ECDsa diagnostic)
{
    byte[] headers = [0xa2, 1, 0x28, 4, 0x41, 2];
    var message = new CborWriter(CborConformanceMode.Canonical);
    message.WriteStartArray(8);
    message.WriteTextString("mood");
    message.WriteInt32(1);
    message.WriteTextString("test-receipt");
    message.WriteStartArray(3);
    message.WriteTextString("test");
    message.WriteTextString("A");
    message.WriteTextString("history");
    message.WriteEndArray();
    message.WriteTextString("g1");
    message.WriteByteString(new byte[] { 2 });
    message.WriteByteString(SHA256.HashData(saved.Record));
    message.WriteByteString(SHA256.HashData(saved.Copy));
    message.WriteEndArray();
    var body = message.Encode();
    byte[] signature;
    lock (diagnostic)
        signature = diagnostic.SignData(SignatureInput(headers, body), HashAlgorithmName.SHA256,
            DSASignatureFormat.IeeeP1363FixedFieldConcatenation);

    var envelope = new CborWriter(CborConformanceMode.Canonical);
    envelope.WriteTag((CborTag)18);
    envelope.WriteStartArray(4);
    envelope.WriteByteString(headers);
    envelope.WriteStartMap(0);
    envelope.WriteEndMap();
    envelope.WriteByteString(body);
    envelope.WriteByteString(signature);
    envelope.WriteEndArray();
    return envelope.Encode();
}

static CborReader ReadHeader(byte[] body, string purpose)
{
    var reader = new CborReader(body, CborConformanceMode.Canonical);
    Require(reader.ReadStartArray() == 12 && reader.ReadTextString() == "mood");
    Require(reader.ReadInt32() == 1 && reader.ReadTextString() == purpose);
    Require(reader.ReadStartArray() == 3 && reader.ReadTextString() == "test");
    Require(reader.ReadTextString() == "A" && reader.ReadTextString() == "history");
    reader.ReadEndArray();
    Require(reader.ReadTextString() == "g1" && reader.ReadByteString() is [1]);
    Require(reader.ReadTextString() == "tip");
    return reader;
}

static string CheckRecord(byte[] body)
{
    var reader = ReadHeader(body, "record");
    var operation = reader.ReadByteString();
    Require(operation.Length == 16 && reader.ReadByteString().Length == 16);
    reader.ReadNull();
    Require(reader.ReadByteString().Length == 12);
    Require(reader.ReadByteString().Length is >= 17 and <= 4096);
    reader.ReadEndArray();
    Require(reader.BytesRemaining == 0);
    return Convert.ToHexString(operation);
}

static void CheckCopy(byte[] body, byte[] digest)
{
    var reader = ReadHeader(body, "copy");
    Require(reader.ReadByteString().AsSpan().SequenceEqual(digest));
    Require(reader.ReadTextString() == "recipient" && reader.ReadTextString() == "grant");
    var encapsulated = reader.ReadByteString();
    Require(encapsulated.Length == 65 && encapsulated[0] == 4);
    Require(reader.ReadByteString().Length == 48);
    reader.ReadEndArray();
    Require(reader.BytesRemaining == 0);
}

record Upload(byte[] Record, byte[] Copy);
