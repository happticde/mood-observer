using System.Data.Common;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Mvc;
using static EnrollmentKey;

internal static class Revocations
{
    [JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
    internal sealed record Request(string[]? Fields, string? Challenge, string? Proof, string? RecoveryProof,
        string? Fingerprint);

    [RequestSizeLimit(32 * 1024)]
    public static async Task<IResult> Exchange(Request request, HttpRequest http, DbDataSource database,
        CancellationToken cancellation)
    {
        var retiring = request.Fields is [_, _, "retire", ..];
        await using var connection = await database.OpenConnectionAsync(cancellation);
        return await Session.RunAsync(connection, http.Headers.Authorization.ToString(), async (account, session) =>
        {
            if (!await DeviceAccess.Lock(connection, account, exclusive: request.Fields is not null, cancellation))
                return Results.BadRequest();
            if (request.Fields is null)
            {
                if (request.Challenge is not null || request.Proof is not null || request.RecoveryProof is not null)
                    return Results.BadRequest();
                await using var check = connection.CreateCommand();
                // An empty chain in a new generation must not look like the old
                // writer's original grant when it reconnects with a new session.
                check.CommandText = """
                    SELECT encode(sha256(root), 'hex') FROM mood.first_enrollments
                    WHERE account_id = $2 AND mood.session_account($1) = $2
                    """;
                Session.Bind(check, session, account);
                if (await check.ExecuteScalarAsync(cancellation) is not string fingerprint) return Results.Unauthorized();
                if (request.Fingerprint is not null && request.Fingerprint != fingerprint) return Results.BadRequest();
            }
            else if (request.Fingerprint is not null || !await Apply(connection, account, session, request, cancellation))
                return Results.BadRequest();

            var result = await Read(connection, account, cancellation);
            if (retiring)
            {
                // Commit the removal and sign-out together. After a lost reply,
                // a new sign-in can read the durable evidence of both.
                await using var logout = connection.CreateCommand();
                logout.CommandText = "SELECT mood.end_session($1)";
                Session.Bind(logout, session);
                await logout.ExecuteNonQueryAsync(cancellation);
            }
            return Results.Ok(new { state = result });
        }, retiring);
    }

    private static async Task<bool> Apply(DbConnection connection, Guid account, byte[] session, Request request,
        CancellationToken cancellation)
    {
        if (request.Fields is { Length: 15 } resolution && resolution[2] == "resolve")
        {
            if (request.RecoveryProof is not null || !Hex(request.Challenge, 64) || !Hex(request.Proof, 128) ||
                await DeviceChallenge.Consume(connection, account, session, request.Challenge, cancellation) is null ||
                !DeviceResolution.Authorized(resolution, request.Challenge, request.Proof,
                    await DeviceAccess.Read(connection, account, cancellation),
                    await Read(connection, account, cancellation))) return false;
            return await Append(connection, account, resolution, cancellation);
        }
        if (request.Fields is not { Length: 13 } fields || fields[2] is not ("revoke" or "retire" or "confirm") ||
            !Hex(fields[8], 32) || !Hex(request.Challenge, 64) || !Hex(request.Proof, 128) ||
            fields[11] is not { Length: 13 } started || !started.All(char.IsAsciiDigit) ||
            fields[12] != Convert.ToHexStringLower(SHA256.HashData(Convert.FromHexString(request.Challenge))) ||
            await DeviceChallenge.Consume(connection, account, session, request.Challenge, cancellation) is null)
            return false;

        var membership = await DeviceAccess.Read(connection, account, cancellation);
        if (membership.Target(fields) is not { } target) return false;
        var status = await DeviceAccess.Check(connection, account, target.Id, cancellation);
        if (fields[10] != (status.Tip ?? membership.Scope[4])) return false;

        var actor = fields[9];
        var proof = request.Proof;
        var recovery = request.RecoveryProof;
        if (fields[2] == "confirm")
        {
            if (actor != target.Id || target.Blocked || status.Tip is null || recovery is not null ||
                !DeviceAccess.Signed(target.ServiceKey, fields, proof)) return false;
            // A retry can carry a fresh proof. Retain one signature per device at this tip.
            await using var confirm = connection.CreateCommand();
            confirm.CommandText = """
                UPDATE mood.device_access SET confirmations = array_append(confirmations, $2)
                WHERE account_id = $1 AND NOT EXISTS (
                    SELECT FROM unnest(confirmations) AS previous
                    WHERE convert_from(previous, 'UTF8')::json ->> 8 = $3)
                """;
            Session.Bind(confirm, account, JsonSerializer.SerializeToUtf8Bytes<string[]>([.. fields, proof]), target.Id);
            await confirm.ExecuteNonQueryAsync(cancellation);
            return true;
        }

        if (fields[2] == "retire")
        {
            if (actor != target.Id || target.Blocked || !DeviceAccess.Signed(target.ApprovalKey, fields, proof))
                return false;
            // Blocks do not remove cryptographic grants. A limited peer cannot
            // stand in for the last full-history enrollment.
            var last = !membership.Devices.Any(d => !d.Revoked && d.Id != actor && (!target.Full || d.Full));
            if (recovery is null ? last : !DeviceAccess.Signed(membership.RecoveryKey, fields, recovery))
                return false;
            await using var fresh = connection.CreateCommand();
            fresh.CommandText = "SELECT mood.reauthenticated($1, $2)";
            Session.Bind(fresh, session, target.EnrolledAt);
            if (await fresh.ExecuteScalarAsync(cancellation) is not true) return false;
        }
        else
        {
            if (actor == target.Id || recovery is not null) return false;
            var signer = membership.Devices.Find(d =>
                d.Id == actor && !d.Revoked && !d.Blocked && (!target.Full || d.Full));
            var key = actor == "recovery" ? membership.RecoveryKey : signer?.ApprovalKey;
            if (key is null || !DeviceAccess.Signed(key, fields, proof)) return false;
        }

        return await Append(connection, account, [.. fields, proof, recovery ?? ""], cancellation);
    }

    private static async Task<bool> Append(DbConnection connection, Guid account, string[] change,
        CancellationToken cancellation)
    {
        await using var append = connection.CreateCommand();
        append.CommandText = """
            UPDATE mood.device_access SET revocations = array_append(revocations, $2) WHERE account_id = $1
            """;
        Session.Bind(append, account, JsonSerializer.SerializeToUtf8Bytes(change));
        return await append.ExecuteNonQueryAsync(cancellation) == 1;
    }

    internal sealed record State(List<string[][]> Grants, string[][] Changes, string[][] Confirmations);

    internal static async Task<State> Read(DbConnection connection, Guid account, CancellationToken cancellation)
    {
        static string[] Decode(byte[] row) =>
            JsonSerializer.Deserialize<string[]>(row) ?? throw new InvalidOperationException("Missing signed evidence");
        // Account access permits review of signed grants even for removed
        // peers. Keep configuration and observation copies behind device proofs.
        var grants = new List<string[][]>();
        await using (var read = connection.CreateCommand())
        {
            read.CommandText = """
                SELECT request, approval, full_request, full_grant
                FROM mood.pairings WHERE account_id = $1 AND configuration IS NOT NULL ORDER BY device_id
                """;
            Session.Bind(read, account);
            await using var row = await read.ExecuteReaderAsync(cancellation);
            while (await row.ReadAsync(cancellation))
            {
                var grant = new string[row.IsDBNull(3) ? 2 : 4][];
                for (var i = 0; i < grant.Length; ++i) grant[i] = Decode((byte[])row[i]);
                grants.Add(grant);
            }
        }
        await using var chain = connection.CreateCommand();
        chain.CommandText = "SELECT revocations, confirmations FROM mood.device_access WHERE account_id = $1";
        Session.Bind(chain, account);
        await using var state = await chain.ExecuteReaderAsync(cancellation);
        if (!await state.ReadAsync(cancellation)) throw new InvalidOperationException("Missing device access");
        var changes = Array.ConvertAll(state.GetFieldValue<byte[][]>(0), Decode);
        var confirmations = Array.ConvertAll(state.GetFieldValue<byte[][]>(1), Decode);
        return new State(grants, changes, confirmations);
    }
}
