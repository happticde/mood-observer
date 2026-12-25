using System.Data.Common;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Mvc;
using static EnrollmentKey;

internal static class Revisions
{
    [JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
    internal sealed record Request(string[]? Record, string[]? Device, string[]? Recovery, string[]? Recipient,
        string? Challenge, string? Proof);

    [JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
    internal sealed record SyncRequest(string? Challenge, string? Proof);

    private static byte[] Encode<T>(T value) => JsonSerializer.SerializeToUtf8Bytes(value);
    private static string Digest(byte[] bytes) => Convert.ToHexStringLower(SHA256.HashData(bytes));

    // Keep the first enrollment's status and the peer's current grant stable
    // through commit. The signed root still identifies the generation after removal.
    private static async Task<(string[] Root, string Tip, DeviceAccess.Status First)?> Current(
        DbConnection connection, Guid account, byte[] session, string challenge, CancellationToken cancellation)
    {
        if (!await DeviceAccess.Lock(connection, account, exclusive: false, cancellation)) return null;
        var body = await DeviceChallenge.Consume(connection, account, session, challenge, cancellation);
        if (body is null) return null;
        var root = JsonSerializer.Deserialize<string[]>(body);
        if (!FirstEnrollment.ValidRoot(root, account)) return null;
        var first = await DeviceAccess.Check(connection, account, root[7], cancellation);
        return (root, first.Tip ?? Digest(body), first);
    }

    [RequestSizeLimit(1024)]
    public static async Task<IResult> Sync(SyncRequest request, HttpRequest http, DbDataSource database,
        CancellationToken cancellation)
    {
        await using var connection = await database.OpenConnectionAsync(cancellation);
        return await Session.RunAsync(connection, http.Headers.Authorization.ToString(), async (account, session) =>
        {
            if (!Hex(request.Challenge, 64) || !Hex(request.Proof, 128) ||
                await Current(connection, account, session, request.Challenge, cancellation) is not { } current ||
                current.First.Unavailable)
                return Results.BadRequest();
            var root = current.Root;
            string[] fields = ["mood-observer", "1", "sync", .. root[3..8], current.Tip, request.Challenge];
            if (!DeviceAccess.Signed(root[8], fields, request.Proof)) return Results.BadRequest();

            // Retain already committed history after a peer is removed. Never
            // include that peer's own key copy or another generation's rows.
            await using var read = connection.CreateCommand();
            read.CommandText = """
                SELECT record, recipient FROM mood.revisions
                WHERE account_id = $1 AND history_id = $2 AND recipient IS NOT NULL
                    AND convert_from(record, 'UTF8')::json ->> 6 = $3
                ORDER BY operation_id
                """;
            Session.Bind(read, account, Convert.FromHexString(root[5]), root[6]);
            await using var row = await read.ExecuteReaderAsync(cancellation);
            var revisions = new List<object>();
            while (await row.ReadAsync(cancellation))
                revisions.Add(new { record = JsonSerializer.Deserialize<JsonElement>((byte[])row[0]),
                    recipient = JsonSerializer.Deserialize<JsonElement>((byte[])row[1]) });
            return Results.Ok(new { revisions });
        });
    }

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
            !Hex(record[7], 32) ||
            await Current(connection, account, session, request.Challenge, cancellation) is not { } current)
            return Results.BadRequest();

        var root = current.Root;
        Pairing.State? peer = null;
        if (record[7] != root[7])
        {
            // A temporary block pauses delivery. Permanent removal requires
            // every new attempt to omit the first enrollment's key copy.
            if (current.First.Revoked)
            {
                if (request.Recipient is not null) return Results.BadRequest();
            }
            else if (current.First.Blocked || request.Recipient is not { Length: 14 }) return Results.BadRequest();
            peer = await Pairing.Load(connection, account, session, record[7], cancellation);
            if (peer is not { Configuration: not null, Approval: not null, Abandoned: false } ||
                (await DeviceAccess.Check(connection, account, record[7], cancellation)).Unavailable)
                return Results.BadRequest();
        }
        else if (current.First.Unavailable || request.Recipient is not null) return Results.BadRequest();

        if (VerifyAttempt(root, current.Tip, peer, record, device, recovery, request.Recipient,
            request.Challenge, request.Proof) is not { } digest)
            return Results.BadRequest();

        return await Store(connection, account, record, device, recovery, request.Recipient, digest, cancellation);
    }

    // The server can authenticate the envelopes but cannot compare the encrypted intentions.
    private static byte[]? VerifyAttempt(string[] root, string tip, Pairing.State? peer, string[] record,
        string[] device, string[] recovery, string[]? recipient, string challenge, string proof)
    {
        var grant = peer is null ? "" : Digest(Encode(peer.FullGrant ?? peer.Approval));
        string[] scope = [.. root[3..7], peer?.Request[8] ?? root[7], tip];
        if (record is not ["mood-observer", "1", "revision", ..] || !record.AsSpan(3, 6).SequenceEqual(scope) ||
            !Hex(record[9], 32) || !(Hex(record[10], 32) || Hex(record[10], 64)) || record[10][32..] == record[9] ||
            record[11] != grant || !Hex(record[12], 24) ||
            record[13] is not { Length: >= 34 and <= 131104 } ciphertext || ciphertext.Length % 2 != 0 ||
            !ciphertext.All(char.IsAsciiHexDigitLower) || !Hex(record[14], 128)) return null;

        try
        {
            using var writer = PublicKey(peer?.Request[11] ?? root[9]);
            var signed = Encode(record[..^1]);
            if (!Verify(writer, signed, Convert.FromHexString(record[^1]))) return null;
            var digest = SHA256.HashData(signed);
            var receipt = Convert.ToHexStringLower(digest);

            bool ValidCopy(string[] copy, string purpose, string point)
            {
                if (copy is not ["mood-observer", "1", ..] || copy[2] != purpose ||
                    !copy.AsSpan(3, 6).SequenceEqual(scope) || copy[9] != receipt || copy[10] != point ||
                    !Hex(copy[11], 130) || !copy[11].StartsWith("04", StringComparison.Ordinal) ||
                    root.Contains(copy[11]) || peer?.Request.Contains(copy[11]) == true ||
                    !Hex(copy[12], 96) || !Hex(copy[13], 128)) return false;
                using var ephemeral = PublicKey(copy[11]);
                return Verify(writer, Encode(copy[..^1]), Convert.FromHexString(copy[^1]));
            }

            if (device[11] == recovery[11] || !ValidCopy(device, "device-copy", peer?.Request[13] ?? root[11]) ||
                !ValidCopy(recovery, "recovery-copy", root[13])) return null;
            if (recipient is not null && (recipient[11] == device[11] || recipient[11] == recovery[11] ||
                !ValidCopy(recipient, "root-copy", root[11]))) return null;
            string[][] attempt = recipient is null ? [record, device, recovery] : [record, device, recovery, recipient];
            string[] authorization = ["mood-observer", "1", "commit", .. scope, challenge, Digest(Encode(attempt))];
            using var service = PublicKey(peer?.Request[10] ?? root[8]);
            return Verify(service, Encode(authorization), Convert.FromHexString(proof)) ? digest : null;
        }
        catch (CryptographicException)
        {
            return null;
        }
    }

    private static async Task<IResult> Store(DbConnection connection, Guid account, string[] record, string[] device,
        string[] recovery, string[]? recipient, byte[] digest, CancellationToken cancellation)
    {
        var history = Convert.FromHexString(record[5]);
        var operation = Convert.FromHexString(record[9]);
        // The signed attempt may append an opaque expected parent. Do not
        // let a new generation advance an archived chain in the same history.
        var parent = record[10][32..];
        await using var insert = connection.CreateCommand();
        insert.CommandText = """
            INSERT INTO mood.revisions
                (account_id, history_id, operation_id, record, device, recovery, receipt, recipient, parent_id)
            SELECT $1, $2, $3, $4, $5, $6, $7, $8::bytea, $9::bytea
            WHERE $9::bytea IS NULL OR EXISTS (
                SELECT FROM mood.revisions
                WHERE account_id = $1 AND history_id = $2 AND operation_id = $9
                    AND convert_from(record, 'UTF8')::json ->> 6 = $10
            )
            ON CONFLICT DO NOTHING
            """;
        Session.Bind(insert, account, history, operation, Encode(record), Encode(device), Encode(recovery), digest,
            recipient is null ? DBNull.Value : Encode(recipient),
            parent.Length == 0 ? DBNull.Value : Convert.FromHexString(parent), record[6]);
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
        // The parent was missing or another child won. Return no other operation's evidence.
        if (!await row.ReadAsync(cancellation)) return Results.Conflict();
        var stored = JsonSerializer.Deserialize<JsonElement>((byte[])row[1]);
        // An operation survives re-enrollment. Do not send a prior writer's
        // key copy to the new writer when their operation IDs collide.
        // A pre-migration undo has no public parent. Only its original
        // writer can open the receipt and compare the encrypted target.
        var storedParent = stored[10].GetString()![32..];
        if (stored[6].GetString() != record[6] || stored[7].GetString() != record[7] ||
            storedParent.Length > 0 && storedParent != parent) return Results.Conflict();
        object[] receipt = [Convert.ToHexStringLower((byte[])row[0]), stored,
            JsonSerializer.Deserialize<JsonElement>((byte[])row[2])];
        return Results.Ok(new { receipt });
    }
}
