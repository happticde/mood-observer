using System.Data.Common;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Mvc;
using static EnrollmentKey;

internal static class DeviceAccess
{
    [JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
    internal sealed record ListRequest;

    [JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
    internal sealed record Request(string[]? Fields, string? Challenge, string? Proof);

    // Take this lock before consuming a challenge. Read grants in a subsequent
    // statement so an operation that had to wait sees the committed transition.
    // Shared locks let independent revision retries reach the unique index together.
    internal static async Task<bool> Lock(DbConnection connection, Guid account, bool exclusive,
        CancellationToken cancellation)
    {
        await using var command = connection.CreateCommand();
        command.CommandText = "SELECT 1 FROM mood.device_access WHERE account_id = $1 " +
            (exclusive ? "FOR UPDATE" : "FOR SHARE");
        Session.Bind(command, account);
        return await command.ExecuteScalarAsync(cancellation) is 1;
    }

    internal sealed record Status(bool Blocked, bool Revoked, string? Tip)
    {
        internal bool Unavailable => Blocked || Revoked;
    }

    internal static async Task<Status> Check(DbConnection connection, Guid account, string device,
        CancellationToken cancellation)
    {
        await using var command = connection.CreateCommand();
        command.CommandText = """
            SELECT $2 = ANY(blocked), $2 = ANY(revoked), encode(sha256(revocations[cardinality(revocations)]), 'hex')
            FROM mood.device_access WHERE account_id = $1
            """;
        Session.Bind(command, account, device);
        await using var row = await command.ExecuteReaderAsync(cancellation);
        if (!await row.ReadAsync(cancellation)) throw new InvalidOperationException("Missing device access");
        return new Status(row.GetBoolean(0), row.GetBoolean(1), row.IsDBNull(2) ? null : row.GetString(2));
    }

    internal sealed record Device(string Id, string ServiceKey, string ApprovalKey, bool Full,
        bool Blocked, bool Revoked, DateTime EnrolledAt);
    internal sealed record Membership(string[] Scope, string RecoveryKey, List<Device> Devices)
    {
        internal IResult List()
        {
            var entries = Devices.OrderBy(d => d.Id, StringComparer.Ordinal).Select(d => d.Revoked
                ? (object)new { d.Id, d.Full, d.Blocked, d.Revoked } : new { d.Id, d.Full, d.Blocked });
            return Results.Ok(new { devices = new { Scope, entries } });
        }

        internal Device? Target(string[] fields) =>
            fields[0] == "mood-observer" && fields[1] == "1" && fields.AsSpan(3, 5).SequenceEqual(Scope)
                ? Devices.Find(d => !d.Revoked && d.Id == fields[8]) : null;

        internal bool CanChange(Device target, string[] fields, string challenge, string proof)
        {
            var actor = fields[9];
            var block = fields[2] == "block";
            if (block == target.Blocked) return false;
            if (actor == "account")
            {
                if (!block || proof != "") return false;
                var others = Devices.Where(d => !d.Revoked && !d.Blocked && d.Id != target.Id);
                return others.Any() && (!target.Full || others.Any(d => d.Full));
            }

            if (actor == "recovery") return Signed(RecoveryKey, [.. fields, challenge], proof);
            // Only the target may confirm its own last-device block. Only a
            // different, still unblocked enrollment may approve its return.
            var signer = Devices.Find(d => !d.Revoked && !d.Blocked && d.Id == actor);
            return signer is not null && block == (actor == target.Id) &&
                Signed(signer.ApprovalKey, [.. fields, challenge], proof);
        }
    }

    internal static bool Signed(string point, string[] message, string proof)
    {
        if (!Hex(proof, 128)) return false;
        using var key = PublicKey(point);
        return Verify(key, JsonSerializer.SerializeToUtf8Bytes(message), Convert.FromHexString(proof));
    }

    // Only the signed root and configured grants confer membership. A pending
    // offer or an approval awaiting delivery cannot protect against lockout.
    internal static async Task<Membership> Read(DbConnection connection, Guid account, CancellationToken cancellation)
    {
        await using var read = connection.CreateCommand();
        read.CommandText = """
            SELECT e.root, a.blocked, a.enrolled_at, p.request, p.full_grant IS NOT NULL, p.approved_at, a.revoked
            FROM mood.device_access a JOIN mood.first_enrollments e USING (account_id)
            LEFT JOIN mood.pairings p ON p.account_id = a.account_id AND p.configuration IS NOT NULL
            WHERE a.account_id = $1
            """;
        Session.Bind(read, account);
        await using var row = await read.ExecuteReaderAsync(cancellation);
        if (!await row.ReadAsync(cancellation)) throw new InvalidOperationException("Missing first grant");
        var body = (byte[])row[0];
        var root = JsonSerializer.Deserialize<string[]>(body);
        if (!FirstEnrollment.ValidRoot(root, account)) throw new InvalidOperationException("Invalid first grant");
        string[] scope = [.. root[3..7], Convert.ToHexStringLower(SHA256.HashData(body))];
        var blocked = row.GetFieldValue<string[]>(1).ToHashSet(StringComparer.Ordinal);
        var revoked = row.GetFieldValue<string[]>(6).ToHashSet(StringComparer.Ordinal);
        List<Device> devices = [new(root[7], root[8], root[10], true,
            blocked.Contains(root[7]), revoked.Contains(root[7]), row.GetDateTime(2))];
        do
        {
            if (row.IsDBNull(3)) break;
            var peer = JsonSerializer.Deserialize<string[]>((byte[])row[3])
                ?? throw new InvalidOperationException("Missing peer keys");
            devices.Add(new Device(peer[8], peer[10], peer[12], row.GetBoolean(4),
                blocked.Contains(peer[8]), revoked.Contains(peer[8]), row.GetDateTime(5)));
        } while (await row.ReadAsync(cancellation));
        return new Membership(scope, root[12], devices);
    }

    [RequestSizeLimit(1024)]
    public static async Task<IResult> List(ListRequest request, HttpRequest http, DbDataSource database,
        CancellationToken cancellation)
    {
        await using var connection = await database.OpenConnectionAsync(cancellation);
        return await Session.RunAsync(connection, http.Headers.Authorization.ToString(), async (account, session) =>
        {
            if (!await Lock(connection, account, exclusive: false, cancellation)) return Results.BadRequest();
            await using var check = connection.CreateCommand();
            check.CommandText = "SELECT mood.session_account($1) = $2";
            Session.Bind(check, session, account);
            if (await check.ExecuteScalarAsync(cancellation) is not true) return Results.Unauthorized();
            return (await Read(connection, account, cancellation)).List();
        });
    }

    [RequestSizeLimit(2048)]
    public static async Task<IResult> Change(Request request, HttpRequest http, DbDataSource database,
        CancellationToken cancellation)
    {
        await using var connection = await database.OpenConnectionAsync(cancellation);
        return await Session.RunAsync(connection, http.Headers.Authorization.ToString(), async (account, session) =>
        {
            if (request.Fields is not { Length: 10 } fields || fields[2] is not ("block" or "unblock") ||
                !Hex(fields[8], 32) || !Hex(request.Challenge, 64) || request.Proof is null ||
                !await Lock(connection, account, exclusive: true, cancellation) ||
                await DeviceChallenge.Consume(connection, account, session, request.Challenge, cancellation,
                    fields[2] == "unblock" ? fields[8] : "") is null)
                return Results.BadRequest();

            var membership = await Read(connection, account, cancellation);
            if (membership.Target(fields) is not { } target ||
                !membership.CanChange(target, fields, request.Challenge, request.Proof)) return Results.BadRequest();

            await using var change = connection.CreateCommand();
            change.CommandText = """
                UPDATE mood.device_access
                SET blocked = CASE WHEN $3 THEN array_append(blocked, $2) ELSE array_remove(blocked, $2) END
                WHERE account_id = $1 AND mood.reauthenticated($4, $5)
                """;
            Session.Bind(change, account, target.Id, !target.Blocked, session, target.EnrolledAt);
            if (await change.ExecuteNonQueryAsync(cancellation) != 1) return Results.BadRequest();
            if (target.Blocked)
            {
                // A proof prepared before or during a block must never become
                // usable after a return. Queued work can request a fresh nonce.
                await using var discard = connection.CreateCommand();
                discard.CommandText = "DELETE FROM mood.revision_challenges WHERE account_id = $1";
                Session.Bind(discard, account);
                await discard.ExecuteNonQueryAsync(cancellation);
            }
            return (await Read(connection, account, cancellation)).List();
        });
    }

    // Called with the account and grants locked through challenge consumption.
    internal static async Task<bool> VerifyResetProof(DbConnection connection, Guid account,
        string[] fields, string challenge, string password, string proof, CancellationToken cancellation)
    {
        var membership = await Read(connection, account, cancellation);
        if (membership.Target(fields) is not { Blocked: false } target) return false;
        // Bind the new credential without storing a fast password verifier.
        var encoded = Convert.ToHexStringLower(Encoding.UTF8.GetBytes(password));
        return Signed(target.ApprovalKey, [.. fields, challenge, encoded], proof);
    }
}
