using System.Data.Common;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Mvc;
using static EnrollmentKey;

internal static class Revisions
{
    [JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
    internal sealed record Request(string[]? Record, string[]? Device, string[]? Recovery, string? Challenge, string? Proof);

    [RequestSizeLimit(140 * 1024)]
    public static async Task<IResult> Commit(Request request, HttpRequest http, DbDataSource database,
        CancellationToken cancellation)
    {
        await using var connection = await database.OpenConnectionAsync(cancellation);
        return await Session.RunAsync(connection, http.Headers.Authorization.ToString(),
            (account, session) => AuthorizeAndStore(connection, account, session, request, cancellation));
    }

    internal static async Task<IResult> AuthorizeAndStore(DbConnection connection, Guid account, byte[] session,
        Request request, CancellationToken cancellation)
    {
        if (request.Record is not { Length: 15 } record || request.Device is not { Length: 14 } device ||
            request.Recovery is not { Length: 14 } recovery || !Hex(request.Challenge, 64) || !Hex(request.Proof, 128) ||
            !await DeviceAccess.Lock(connection, account, exclusive: false, cancellation))
            return Results.BadRequest();

        var root = await DeviceChallenge.Consume(connection, account, session, request.Challenge, cancellation);
        if (root is null || !Hex(record[7], 32)) return Results.BadRequest();
        var writer = await DeviceAccess.Check(connection, account, record[7], cancellation);
        if (writer.Unavailable || VerifyAttempt(account, root, writer.Tip, record, device, recovery,
            request.Challenge, request.Proof) is not { } digest)
            return Results.BadRequest();

        return await Store(connection, account, record, device, recovery, digest, cancellation);
    }

    private static byte[] Encode<T>(T value) => JsonSerializer.SerializeToUtf8Bytes(value);

    // The activated root remains the first writer. Each revocation advances the tip.
    // The server can authenticate the envelopes but cannot compare the encrypted intentions.
    private static byte[]? VerifyAttempt(Guid account, byte[] body, string? tip, string[] record, string[] device,
        string[] recovery, string challenge, string proof)
    {
        var root = JsonSerializer.Deserialize<string[]>(body);
        if (!FirstEnrollment.ValidRoot(root, account)) return null;
        string[] scope = [.. root[3..8], tip ?? Convert.ToHexStringLower(SHA256.HashData(body))];
        if (record is not ["mood-observer", "1", "revision", ..] || !record.AsSpan(3, 6).SequenceEqual(scope) ||
            !Hex(record[9], 32) || !Hex(record[10], 32) || record[11] != "" || !Hex(record[12], 24) ||
            record[13] is not { Length: >= 34 and <= 131104 } ciphertext || ciphertext.Length % 2 != 0 ||
            !ciphertext.All(char.IsAsciiHexDigitLower) || !Hex(record[14], 128)) return null;

        try
        {
            using var writer = PublicKey(root[9]);
            var signed = Encode(record[..^1]);
            if (!Verify(writer, signed, Convert.FromHexString(record[^1]))) return null;
            var digest = SHA256.HashData(signed);
            var receipt = Convert.ToHexStringLower(digest);

            bool ValidCopy(string[] copy, string purpose, string recipient)
            {
                if (copy is not ["mood-observer", "1", ..] || copy[2] != purpose ||
                    !copy.AsSpan(3, 6).SequenceEqual(scope) || copy[9] != receipt || copy[10] != recipient ||
                    !Hex(copy[11], 130) || !copy[11].StartsWith("04", StringComparison.Ordinal) ||
                    root.Contains(copy[11]) || !Hex(copy[12], 96) || !Hex(copy[13], 128)) return false;
                using var ephemeral = PublicKey(copy[11]);
                return Verify(writer, Encode(copy[..^1]), Convert.FromHexString(copy[^1]));
            }

            if (device[11] == recovery[11] || !ValidCopy(device, "device-copy", root[11]) ||
                !ValidCopy(recovery, "recovery-copy", root[13])) return null;
            var attempt = SHA256.HashData(Encode(new[] { record, device, recovery }));
            string[] authorization = ["mood-observer", "1", "commit", .. scope, challenge, Convert.ToHexStringLower(attempt)];
            using var service = PublicKey(root[8]);
            return Verify(service, Encode(authorization), Convert.FromHexString(proof)) ? digest : null;
        }
        catch (CryptographicException)
        {
            return null;
        }
    }

    private static async Task<IResult> Store(DbConnection connection, Guid account, string[] record, string[] device,
        string[] recovery, byte[] digest, CancellationToken cancellation)
    {
        var history = Convert.FromHexString(record[5]);
        var operation = Convert.FromHexString(record[9]);
        await using var insert = connection.CreateCommand();
        insert.CommandText = """
            INSERT INTO mood.revisions (account_id, history_id, operation_id, record, device, recovery, receipt)
            VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT DO NOTHING
            """;
        Session.Bind(insert, account, history, operation, Encode(record), Encode(device), Encode(recovery), digest);
        await insert.ExecuteNonQueryAsync(cancellation);

        // A separate statement sees a concurrent winner. Return its signed evidence
        // even on re-encryption so the client can detect a conflicting operation.
        await using var read = connection.CreateCommand();
        read.CommandText = """
            SELECT receipt, record, device FROM mood.revisions
            WHERE account_id = $1 AND history_id = $2 AND operation_id = $3
            """;
        Session.Bind(read, account, history, operation);
        await using var row = await read.ExecuteReaderAsync(cancellation);
        if (!await row.ReadAsync(cancellation)) throw new InvalidOperationException("Missing revision receipt");
        object[] receipt = [Convert.ToHexStringLower((byte[])row[0]),
            JsonSerializer.Deserialize<JsonElement>((byte[])row[1]), JsonSerializer.Deserialize<JsonElement>((byte[])row[2])];
        return Results.Ok(new { receipt });
    }
}
