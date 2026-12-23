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
        string[]? FullRequest, string[]? FullGrant, bool Expired, bool Reauthenticated);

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
            if (request.Fields is not { Length: >= 9 and <= 18 } fields ||
                !Hex(request.Challenge, 64) || !Hex(request.Proof, 128)) return Results.BadRequest();

            var state = await Load(connection, account, session, cancellation);
            var body = await DeviceChallenge.Consume(connection, account, session, request.Challenge, cancellation);
            try
            {
                if (body is null || !PairingProof.Valid(account, body, fields, request.Challenge, request.Proof, state))
                    return Results.BadRequest();
            }
            catch (CryptographicException)
            {
                return Results.BadRequest();
            }

            switch (fields[2])
            {
                case "pair-request":
                    if ((state is null || !state.Request.SequenceEqual(fields)) &&
                        !await Begin(connection, account, fields, cancellation)) return Results.BadRequest();
                    return Results.Ok(new { result = new[] { fields } });
                case "pair-source":
                case "pair-record":
                    return await Revision(connection, account, fields, cancellation);
                case "pair-inspect":
                case "pair-read":
                    break;
                case "pair-copy":
                    if (!await StoreCopy(connection, account, fields, cancellation)) return Results.BadRequest();
                    break;
                default:
                    if (!await Append(connection, account, fields, cancellation)) return Results.BadRequest();
                    state = await Load(connection, account, session, cancellation);
                    break;
            }
            if (state is null) throw new InvalidOperationException("Missing pairing");
            var result = new List<string[]> { state.Request };
            if (state.Approval is not null) result.Add(state.Approval);
            if (state.Configuration is not null) result.Add(state.Configuration);
            if (state.FullRequest is not null) result.Add(state.FullRequest);
            if (state.FullGrant is not null) result.Add(state.FullGrant);
            await using var copies = connection.CreateCommand();
            copies.CommandText = "SELECT copy FROM mood.pairing_copies WHERE account_id = $1";
            Session.Bind(copies, account);
            await using var reader = await copies.ExecuteReaderAsync(cancellation);
            while (await reader.ReadAsync(cancellation)) result.Add(Decode(reader[0]));
            return Results.Ok(new { result });
        });
    }

    private static string[] Decode(object data) =>
        JsonSerializer.Deserialize<string[]>((byte[])data) ?? throw new InvalidOperationException("Missing evidence");

    // Every change after the initial insert holds this row through proof consumption,
    // the transition and the read of committed evidence. A retry sees the winner.
    private static async Task<State?> Load(DbConnection connection, Guid account, byte[] session,
        CancellationToken cancellation)
    {
        await using var read = connection.CreateCommand();
        read.CommandText = """
            WITH locked AS MATERIALIZED (
                SELECT * FROM mood.pairings WHERE account_id = $1 FOR UPDATE
            )
            SELECT request, approval, configuration, full_request, full_grant,
                expires_at <= clock_timestamp(), mood.reauthenticated($2, approved_at)
            FROM locked
            """;
        Session.Bind(read, account, session);
        await using var row = await read.ExecuteReaderAsync(cancellation);
        if (!await row.ReadAsync(cancellation)) return null;
        string[]? Optional(int index) => row.IsDBNull(index) ? null : Decode(row[index]);
        return new State(Decode(row[0]), Optional(1), Optional(2), Optional(3), Optional(4),
            row.GetBoolean(5), row.GetBoolean(6));
    }

    private static async Task<bool> Begin(DbConnection connection, Guid account, string[] fields,
        CancellationToken cancellation)
    {
        var expiry = DateTimeOffset.FromUnixTimeMilliseconds(long.Parse(fields[9])).UtcDateTime;
        await using var insert = connection.CreateCommand();
        insert.CommandText = """
            INSERT INTO mood.pairings (account_id, request, expires_at)
            SELECT $1, $2, $3 WHERE $3 > clock_timestamp() AND $3 <= clock_timestamp() + interval '15 minutes'
            ON CONFLICT (account_id) DO UPDATE SET request = excluded.request, expires_at = excluded.expires_at
            WHERE mood.pairings.approval IS NULL
              AND (mood.pairings.expires_at <= clock_timestamp() OR mood.pairings.request = excluded.request)
            """;
        Session.Bind(insert, account, PairingProof.Encode(fields), expiry);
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
                WHERE account_id = $1 AND (approval = $2 OR (approval IS NULL AND expires_at > clock_timestamp()))
                """,
            "pair-config" => """
                UPDATE mood.pairings SET configuration = $2
                WHERE account_id = $1 AND (configuration IS NULL OR configuration = $2)
                """,
            "pair-full-request" => """
                UPDATE mood.pairings SET full_request = $2
                WHERE account_id = $1 AND (full_request IS NULL OR full_request = $2)
                """,
            "pair-peer-full" or "pair-recover-full" => """
                UPDATE mood.pairings SET full_grant = $2
                WHERE account_id = $1 AND (full_grant IS NULL OR full_grant = $2)
                """,
            _ => throw new InvalidOperationException("Unexpected pairing action")
        };
        Session.Bind(update, account, PairingProof.Encode(fields));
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
            INSERT INTO mood.pairing_copies (account_id, grant_digest, receipt, copy)
            SELECT $1, $2, $3, $4 WHERE EXISTS (
                SELECT FROM mood.revisions WHERE account_id = $1 AND history_id = $5 AND receipt = $3
            ) ON CONFLICT DO NOTHING
            """;
        Session.Bind(insert, account, grant, receipt, copy, Convert.FromHexString(fields[5]));
        if (await insert.ExecuteNonQueryAsync(cancellation) == 1) return true;
        await using var retry = connection.CreateCommand();
        retry.CommandText = """
            SELECT copy = $4 FROM mood.pairing_copies
            WHERE account_id = $1 AND grant_digest = $2 AND receipt = $3
            """;
        Session.Bind(retry, account, grant, receipt, copy);
        return await retry.ExecuteScalarAsync(cancellation) is true;
    }

    private static async Task<IResult> Revision(DbConnection connection, Guid account, string[] fields,
        CancellationToken cancellation)
    {
        await using var read = connection.CreateCommand();
        read.CommandText = fields[2] == "pair-source" ? """
            SELECT record, device FROM mood.revisions
            WHERE account_id = $1 AND history_id = $2 AND operation_id = $3
            """ : """
            SELECT record FROM mood.revisions
            WHERE account_id = $1 AND history_id = $2 AND receipt = $3
              AND EXISTS (SELECT FROM mood.pairing_copies WHERE account_id = $1 AND receipt = $3)
            """;
        Session.Bind(read, account, Convert.FromHexString(fields[5]), Convert.FromHexString(fields[9]));
        await using var row = await read.ExecuteReaderAsync(cancellation);
        if (!await row.ReadAsync(cancellation)) return Results.BadRequest();
        var result = new List<string[]> { Decode(row[0]) };
        if (row.FieldCount == 2) result.Add(Decode(row[1]));
        return Results.Ok(new { result });
    }
}
