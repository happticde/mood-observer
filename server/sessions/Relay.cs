using System.Data.Common;
using System.Globalization;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Mvc;
using static EnrollmentKey;

internal static class Relay
{
    [JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
    internal sealed record Request(string[]? Fields, string? Challenge, string? Proof);

    private static string Digest(byte[] bytes) => Convert.ToHexStringLower(SHA256.HashData(bytes));
    private static byte[] Encode(string[] fields) => JsonSerializer.SerializeToUtf8Bytes(fields);

    [RequestSizeLimit(258 * 1024)]
    public static async Task<IResult> Exchange(Request request, HttpRequest http, DbDataSource database,
        CancellationToken cancellation)
    {
        await using var connection = await database.OpenConnectionAsync(cancellation);
        return await Session.RunAsync(connection, http.Headers.Authorization.ToString(), async (account, session) =>
        {
            if (request.Fields is not ["mood-observer", "1", "relay" or "inbox", ..] fields ||
                fields.Length != (fields[2] == "relay" ? 16 : 11) || fields.Any(value => value is null) ||
                !Hex(fields[7], 32) || !Hex(request.Challenge, 64) || !Hex(request.Proof, 128))
                return Results.BadRequest();

            var sending = fields[2] == "relay";
            var actor = fields[7];
            var recipient = sending ? fields[9] : actor;
            if (!Hex(recipient, 32) || sending && actor == recipient ||
                !await DeviceAccess.Lock(connection, account, exclusive: sending, cancellation))
                return Results.BadRequest();
            var body = await DeviceChallenge.Consume(connection, account, session, request.Challenge, cancellation);
            if (body is null) return Results.BadRequest();
            var root = JsonSerializer.Deserialize<string[]>(body);
            if (!FirstEnrollment.ValidRoot(root, account) || !fields.AsSpan(3, 4).SequenceEqual(root.AsSpan(3, 4)))
                return Results.BadRequest();

            var status = await DeviceAccess.Check(connection, account, recipient, cancellation);
            if (status.Unavailable || fields[8] != (status.Tip ?? Digest(body)) ||
                await Pairing.Load(connection, account, session, recipient, cancellation) is not
                    { Approval: not null, Configuration: not null, Abandoned: false } target)
                return Results.BadRequest();
            var grant = Digest(Encode(target.FullGrant ?? target.Approval));
            if (fields[sending ? 10 : 9] != grant) return Results.BadRequest();

            // The first enrollment signs with the root keys. A surviving
            // paired sender can also deliver without the first device online.
            if (sending && (await DeviceAccess.Check(connection, account, actor, cancellation)).Unavailable)
                return Results.BadRequest();
            var signer = actor == root[7] ? null :
                sending ? await Pairing.Load(connection, account, session, actor, cancellation) : target;
            if (actor != root[7] && signer is not { Approval: not null, Configuration: not null, Abandoned: false })
                return Results.BadRequest();
            string[] authorization = [.. fields[..9], request.Challenge, Digest(Encode(fields))];
            if (!DeviceAccess.Signed(signer?.Request[10] ?? root[8], authorization, request.Proof))
                return Results.BadRequest();
            var binding = Convert.FromHexString(grant);
            if (!sending)
            {
                var after = fields[10].Length == 0 ? "0" : fields[10];
                if (!long.TryParse(after, NumberStyles.None, CultureInfo.InvariantCulture, out var cursor) ||
                    cursor.ToString(CultureInfo.InvariantCulture) != after) return Results.BadRequest();
                return await Inbox(connection, account, recipient, binding, cursor, cancellation);
            }

            var writer = signer?.Request[11] ?? root[9];
            if (!Hex(fields[11], 130) || !fields[11].StartsWith("04", StringComparison.Ordinal) ||
                root.Contains(fields[11]) || target.Request.Contains(fields[11]) || signer?.Request.Contains(fields[11]) == true ||
                !Hex(fields[12], 96) || !Hex(fields[13], 24) || fields[14].Length is < 34 or > 262144 ||
                fields[14].Length % 2 != 0 || !fields[14].All(char.IsAsciiHexDigitLower) ||
                !DeviceAccess.Signed(writer, fields[..^1], fields[^1])) return Results.BadRequest();
            try { using var ephemeral = PublicKey(fields[11]); }
            catch (CryptographicException) { return Results.BadRequest(); }

            // The exclusive account lock serializes position assignment through commit.
            // Replaying the same signed envelope consumes no new position.
            await using var insert = connection.CreateCommand();
            insert.CommandText = """
                INSERT INTO mood.delivery_messages (account_id, device_id, grant_digest, position, envelope)
                SELECT $1, $2, $3, coalesce(max(position), 0) + 1, $4 FROM mood.delivery_messages
                WHERE account_id = $1 AND device_id = $2 AND grant_digest = $3
                ON CONFLICT (account_id, device_id, grant_digest, sha256(envelope)) DO NOTHING
                """;
            Session.Bind(insert, account, recipient, binding, Encode(fields));
            await insert.ExecuteNonQueryAsync(cancellation);
            return Results.Ok(new { result = Array.Empty<string[]>() });
        });
    }

    private static async Task<IResult> Inbox(DbConnection connection, Guid account, string recipient, byte[] grant,
        long after, CancellationToken cancellation)
    {
        await using var read = connection.CreateCommand();
        read.CommandText = """
            SELECT envelope, position FROM mood.delivery_messages
            WHERE account_id = $1 AND device_id = $2 AND grant_digest = $3 AND position > $4
            ORDER BY position LIMIT 16
            """;
        Session.Bind(read, account, recipient, grant, after);
        var result = new List<string[]>();
        await using var row = await read.ExecuteReaderAsync(cancellation);
        while (await row.ReadAsync(cancellation))
        {
            var fields = JsonSerializer.Deserialize<string[]>((byte[])row[0])
                ?? throw new InvalidOperationException("Missing delivery");
            result.Add([.. fields, row.GetInt64(1).ToString(CultureInfo.InvariantCulture)]);
        }
        return Results.Ok(new { result });
    }
}
