using System.Data.Common;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Mvc;
using static EnrollmentKey;

internal static class Pairing
{
    [JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
    internal sealed record Request(string[]? Fields, string? Challenge, string? Proof);

    internal sealed record State(string[] Request, string[]? Approval, string[]? Configuration,
        string[]? FullRequest, string[]? FullGrant, bool Expired, bool Reauthenticated, bool Abandoned);

    // Reject a misdirected invitation before creating local keys. The two
    // screens still authenticate this root independently of the service.
    [RequestSizeLimit(1024)]
    public static async Task<IResult> Root(HttpRequest http, DbDataSource database, CancellationToken cancellation)
    {
        await using var connection = await database.OpenConnectionAsync(cancellation);
        return await Session.RunAsync(connection, http.Headers.Authorization.ToString(), async account =>
        {
            await using var read = connection.CreateCommand();
            read.CommandText = "SELECT encode(sha256(root), 'hex') FROM mood.first_enrollments WHERE account_id = $1";
            Session.Bind(read, account);
            return await read.ExecuteScalarAsync(cancellation) is string fingerprint
                ? Results.Ok(new { fingerprint }) : Results.BadRequest();
        });
    }

    [RequestSizeLimit(36 * 1024)]
    public static async Task<IResult> Exchange(Request request, HttpRequest http, DbDataSource database,
        CancellationToken cancellation)
    {
        await using var connection = await database.OpenConnectionAsync(cancellation);
        return await Session.RunAsync(connection, http.Headers.Authorization.ToString(), async (account, session) =>
        {
            if (request.Fields is not { Length: >= 9 and <= 18 } fields || !Hex(fields[8], 32) ||
                !Hex(request.Challenge, 64) || !Hex(request.Proof, 128) ||
                !await DeviceAccess.Lock(connection, account, exclusive: true, cancellation)) return Results.BadRequest();

            var target = fields[8];
            var state = await Load(connection, account, session, target, cancellation);
            var body = await DeviceChallenge.Consume(connection, account, session, request.Challenge, cancellation);
            var root = body is null ? null : JsonSerializer.Deserialize<string[]>(body);
            if (!FirstEnrollment.ValidRoot(root, account) || state?.Abandoned == true) return Results.BadRequest();
            // Only the writer's own reads are independent of the target's block.
            var recipient = await DeviceAccess.Check(connection, account, target, cancellation);
            if (recipient.Revoked || recipient.Blocked && fields[2] is not ("pair-inspect" or "pair-source"))
                return Results.BadRequest();
            var writer = await DeviceAccess.Check(connection, account, root[7], cancellation);
            try
            {
                if (!PairingProof.Valid(root, fields, request.Challenge, request.Proof, state, writer.Unavailable))
                    return Results.BadRequest();
            }
            catch (CryptographicException)
            {
                return Results.BadRequest();
            }

            switch (fields[2])
            {
                case "pair-request":
                    if (state is null && !await Begin(connection, account, fields, cancellation))
                        return Results.BadRequest();
                    return Results.Ok(new { result = new[] { fields } });
                case "pair-source":
                case "pair-record":
                    return await Revision(connection, account, fields, cancellation);
                case "pair-authored":
                    if (state?.Approval is not { } approval) return Results.BadRequest();
                    return await Authored(connection, account, fields, PairingProof.Digest(approval), cancellation);
                case "pair-receipt":
                    return await Receipt(connection, account, fields, cancellation);
                case "pair-inspect":
                case "pair-read":
                    break;
                case "pair-copy":
                    if (!await StoreCopy(connection, account, fields, cancellation)) return Results.BadRequest();
                    break;
                default:
                    if (!await Append(connection, account, fields, cancellation)) return Results.BadRequest();
                    state = await Load(connection, account, session, target, cancellation);
                    break;
            }
            if (state is null) throw new InvalidOperationException("Missing pairing");
            var result = new List<string[]> { state.Request };
            if (state.Approval is not null) result.Add(state.Approval);
            if (state.Configuration is not null) result.Add(state.Configuration);
            if (state.FullRequest is not null) result.Add(state.FullRequest);
            if (state.FullGrant is not null) result.Add(state.FullGrant);
            await using var copies = connection.CreateCommand();
            copies.CommandText = "SELECT copy FROM mood.pairing_copies WHERE account_id = $1 AND device_id = $2";
            Session.Bind(copies, account, target);
            await using var reader = await copies.ExecuteReaderAsync(cancellation);
            while (await reader.ReadAsync(cancellation)) result.Add(Decode(reader[0]));
            return Results.Ok(new { result });
        });
    }

    private static string[] Decode(object data) =>
        JsonSerializer.Deserialize<string[]>((byte[])data) ?? throw new InvalidOperationException("Missing evidence");

    // Load in a separate statement after taking the account lock so a retry sees the winner.
    internal static async Task<State?> Load(DbConnection connection, Guid account, byte[] session, string target,
        CancellationToken cancellation)
    {
        await using var read = connection.CreateCommand();
        read.CommandText = """
            SELECT request, approval, configuration, full_request, full_grant,
                expires_at <= clock_timestamp(), mood.reauthenticated($2, approved_at), abandoned
            FROM mood.pairings WHERE account_id = $1 AND device_id = $3
            """;
        Session.Bind(read, account, session, target);
        await using var row = await read.ExecuteReaderAsync(cancellation);
        if (!await row.ReadAsync(cancellation)) return null;
        string[]? Optional(int index) => row.IsDBNull(index) ? null : Decode(row[index]);
        return new State(Decode(row[0]), Optional(1), Optional(2), Optional(3), Optional(4),
            row.GetBoolean(5), row.GetBoolean(6), row.GetBoolean(7));
    }

    internal static async Task<bool> Begin(DbConnection connection, Guid account, string[] fields,
        CancellationToken cancellation, DateTime? deadline = null)
    {
        // A returning device must enroll again with a fresh identity, even
        // if the previous account-scoped grant is absent from this history.
        await using (var closed = connection.CreateCommand())
        {
            closed.CommandText = """
                SELECT EXISTS (SELECT FROM mood.history_transitions WHERE account_id = $1 AND excluded && $2)
                """;
            string[] identity = [fields[8], .. fields[10..14]];
            Session.Bind(closed, account, identity);
            if (await closed.ExecuteScalarAsync(cancellation) is true) return false;
        }
        // A new identifier must not let a blocked peer reuse a key in any role.
        // Include the expired request about to be replaced.
        await using (var read = connection.CreateCommand())
        {
            read.CommandText = "SELECT request FROM mood.pairings WHERE account_id = $1";
            Session.Bind(read, account);
            var points = fields[10..14];
            await using var row = await read.ExecuteReaderAsync(cancellation);
            while (await row.ReadAsync(cancellation))
                if (Decode(row[0])[10..14].Any(point => points.Contains(point))) return false;
        }
        var expiry = DateTimeOffset.FromUnixTimeMilliseconds(long.Parse(fields[9])).UtcDateTime;
        await using var insert = connection.CreateCommand();
        insert.CommandText = """
            INSERT INTO mood.pairings (account_id, request, expires_at, device_id)
            SELECT $1, $2, least($3, $5), $4
            WHERE least($3, $5) > clock_timestamp() AND $3 <= clock_timestamp() + interval '15 minutes'
            ON CONFLICT (account_id) WHERE configuration IS NULL AND NOT abandoned DO UPDATE
                SET request = excluded.request, expires_at = excluded.expires_at, device_id = excluded.device_id
            WHERE mood.pairings.approval IS NULL AND mood.pairings.expires_at <= clock_timestamp()
            """;
        Session.Bind(insert, account, PairingProof.Encode(fields), expiry, fields[8], deadline ?? expiry);
        return await insert.ExecuteNonQueryAsync(cancellation) == 1;
    }

    private static async Task<bool> Append(DbConnection connection, Guid account, string[] fields,
        CancellationToken cancellation)
    {
        await using var update = connection.CreateCommand();
        update.CommandText = fields[2] switch
        {
            "pair-approve" => """
                UPDATE mood.pairings SET approval = $2, approved_at = coalesce(approved_at, clock_timestamp())
                WHERE account_id = $1 AND device_id = $3
                    AND (approval = $2 OR (approval IS NULL AND expires_at > clock_timestamp()))
                """,
            "pair-config" => """
                UPDATE mood.pairings SET configuration = $2
                WHERE account_id = $1 AND device_id = $3 AND (configuration IS NULL OR configuration = $2)
                """,
            "pair-full-request" => """
                UPDATE mood.pairings SET full_request = $2
                WHERE account_id = $1 AND device_id = $3 AND (full_request IS NULL OR full_request = $2)
                """,
            "pair-peer-full" or "pair-recover-full" => """
                UPDATE mood.pairings SET full_grant = $2
                WHERE account_id = $1 AND device_id = $3 AND (full_grant IS NULL OR full_grant = $2)
                """,
            _ => throw new InvalidOperationException("Unexpected pairing action")
        };
        Session.Bind(update, account, PairingProof.Encode(fields), fields[8]);
        return await update.ExecuteNonQueryAsync(cancellation) == 1;
    }

    private static async Task<bool> StoreCopy(DbConnection connection, Guid account, string[] fields,
        CancellationToken cancellation)
    {
        var grant = Convert.FromHexString(fields[9]);
        var receipt = Convert.FromHexString(fields[10]);
        var copy = PairingProof.Encode(fields);
        await using var insert = connection.CreateCommand();
        insert.CommandText = """
            INSERT INTO mood.pairing_copies (account_id, grant_digest, receipt, copy, device_id)
            SELECT $1, $2, $3, $4, $6 WHERE EXISTS (
                SELECT FROM mood.revisions WHERE account_id = $1 AND history_id = $5 AND receipt = $3
            ) ON CONFLICT DO NOTHING
            """;
        Session.Bind(insert, account, grant, receipt, copy, Convert.FromHexString(fields[5]), fields[8]);
        if (await insert.ExecuteNonQueryAsync(cancellation) == 1) return true;
        await using var retry = connection.CreateCommand();
        retry.CommandText = """
            SELECT copy = $4 FROM mood.pairing_copies
            WHERE account_id = $1 AND grant_digest = $2 AND receipt = $3 AND device_id = $5
            """;
        Session.Bind(retry, account, grant, receipt, copy, fields[8]);
        return await retry.ExecuteScalarAsync(cancellation) is true;
    }

    // A copy for the first device does not prove it forwarded the edit.
    // Return only this author's record and own copy under the original approval.
    private static async Task<IResult> Authored(DbConnection connection, Guid account, string[] fields,
        string grant, CancellationToken cancellation)
    {
        await using var read = connection.CreateCommand();
        read.CommandText = """
            SELECT record, device FROM mood.revisions
            WHERE account_id = $1 AND history_id = $2
              AND convert_from(record, 'UTF8')::json ->> 6 = $3
              AND convert_from(record, 'UTF8')::json ->> 7 = $4
              AND convert_from(record, 'UTF8')::json ->> 11 = $5
              AND operation_id > $6
            ORDER BY operation_id LIMIT 16
            """;
        Session.Bind(read, account, Convert.FromHexString(fields[5]), fields[6], fields[8], grant,
            Convert.FromHexString(fields[9]));
        var result = new List<string[]>();
        await using var row = await read.ExecuteReaderAsync(cancellation);
        while (await row.ReadAsync(cancellation))
        {
            result.Add(Decode(row[0]));
            result.Add(Decode(row[1]));
        }
        return Results.Ok(new { result });
    }

    // Let a re-enrolled device compare the digest of its retained attempt
    // without disclosing any prior enrollment's record or key copy.
    private static async Task<IResult> Receipt(DbConnection connection, Guid account, string[] fields,
        CancellationToken cancellation)
    {
        await using var read = connection.CreateCommand();
        read.CommandText = """
            SELECT encode(receipt, 'hex') FROM mood.revisions
            WHERE account_id = $1 AND history_id = $2 AND operation_id = $3
            """;
        Session.Bind(read, account, Convert.FromHexString(fields[5]), Convert.FromHexString(fields[9]));
        string[][] result = await read.ExecuteScalarAsync(cancellation) is string receipt ? [[receipt]] : [];
        return Results.Ok(new { result });
    }

    private static async Task<IResult> Revision(DbConnection connection, Guid account, string[] fields,
        CancellationToken cancellation)
    {
        await using var read = connection.CreateCommand();
        read.CommandText = fields[2] == "pair-source" ? """
            SELECT record, coalesce(recipient, device) FROM mood.revisions
            WHERE account_id = $1 AND history_id = $2 AND operation_id = $3
              AND convert_from(record, 'UTF8')::json ->> 6 = $4
            """ : """
            SELECT record FROM mood.revisions
            WHERE account_id = $1 AND history_id = $2 AND receipt = $3
              AND EXISTS (SELECT FROM mood.pairing_copies WHERE account_id = $1 AND receipt = $3 AND device_id = $4)
            """;
        Session.Bind(read, account, Convert.FromHexString(fields[5]), Convert.FromHexString(fields[9]),
            fields[2] == "pair-record" ? fields[8] : fields[6]);
        await using var row = await read.ExecuteReaderAsync(cancellation);
        if (!await row.ReadAsync(cancellation)) return Results.BadRequest();
        var result = new List<string[]> { Decode(row[0]) };
        if (row.FieldCount == 2) result.Add(Decode(row[1]));
        return Results.Ok(new { result });
    }
}
