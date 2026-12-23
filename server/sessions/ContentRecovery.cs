using System.Data.Common;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Mvc;
using static EnrollmentKey;

internal static class ContentRecovery
{
    [JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
    internal sealed record InspectRequest;

    [JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
    internal sealed record ReadRequest(string? After, string? Target, string? Challenge, string? Proof);

    [JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
    internal sealed record CommitRequest(string[]? Transition, FirstEnrollment.Request? Enrollment,
        string? Verifier, string? Challenge, string? Proof);

    private sealed record Material(FirstEnrollment.Request Enrollment, JsonElement[] Archives, string[]? Transition);
    private static string Digest(byte[] bytes) => Convert.ToHexStringLower(SHA256.HashData(bytes));
    private static string[] Decode(byte[] row) =>
        JsonSerializer.Deserialize<string[]>(row) ?? throw new InvalidOperationException("Missing signed evidence");

    private static async Task<Material?> Load(DbConnection connection, byte[] session, CancellationToken cancellation)
    {
        await using var read = connection.CreateCommand();
        read.CommandText = "SELECT * FROM mood.recovery_material($1)";
        Session.Bind(read, session);
        await using var row = await read.ExecuteReaderAsync(cancellation);
        if (!await row.ReadAsync(cancellation)) return null;
        string HexAt(int i) => Convert.ToHexStringLower((byte[])row[i]);
        var enrollment = new FirstEnrollment.Request(Decode((byte[])row[0]), HexAt(1), HexAt(2), HexAt(3));
        var archives = Array.ConvertAll(row.GetFieldValue<byte[][]>(4), bytes => JsonSerializer.Deserialize<JsonElement>(bytes));
        return new Material(enrollment, archives, row.IsDBNull(5) ? null : Decode((byte[])row[5]));
    }

    // A lost response is reconciled against the signed transition and live
    // grants. No observation or recovery copy is available on this route.
    [RequestSizeLimit(1024)]
    public static async Task<IResult> Inspect(InspectRequest request, HttpRequest http, DbDataSource database,
        CancellationToken cancellation)
    {
        await using var connection = await database.OpenConnectionAsync(cancellation);
        return await Session.RunAsync(connection, http.Headers.Authorization.ToString(), async (account, session) =>
        {
            if (!await DeviceAccess.Lock(connection, account, exclusive: false, cancellation) ||
                await Load(connection, session, cancellation) is not { } current) return Results.BadRequest();
            var state = await Revocations.Read(connection, account, cancellation);
            return Results.Ok(new { recovery = new { current.Enrollment, state, current.Archives, current.Transition } });
        });
    }

    [RequestSizeLimit(1024)]
    public static async Task<IResult> Read(ReadRequest request, HttpRequest http, DbDataSource database,
        CancellationToken cancellation)
    {
        await using var connection = await database.OpenConnectionAsync(cancellation);
        return await Session.RunAsync(connection, http.Headers.Authorization.ToString(), async (account, session) =>
        {
            if (request.After != "" && !Hex(request.After, 32) || !Hex(request.Challenge, 64) ||
                !Hex(request.Proof, 128) || !await DeviceAccess.Lock(connection, account, exclusive: false, cancellation) ||
                await DeviceChallenge.Consume(connection, account, session, request.Challenge, cancellation)
                    is not { } body) return Results.BadRequest();

            var root = Decode(body);
            string[] prefix = ["mood-observer", "1", "recovery-read", .. root[3..7], Digest(body), request.After];
            // Before confirmation the recovery authority can inspect records even
            // after total revocation. Resuming a restore additionally needs the
            // exact new enrollment, still authorized under the current grant.
            if (request.Target is { } target)
            {
                if (target != root[7] || (await DeviceAccess.Check(connection, account, target, cancellation)).Unavailable)
                    return Results.BadRequest();
                prefix = [.. prefix, target];
            }
            if (!DeviceAccess.Signed(root[12], [.. prefix, request.Challenge], request.Proof))
                return Results.BadRequest();
            await using var read = connection.CreateCommand();
            read.CommandText = "SELECT * FROM mood.recovery_batch($1, $2, $3)";
            Session.Bind(read, session, Convert.FromHexString(request.After), request.Target ?? "");
            var revisions = new List<object>();
            bool more;
            await using (var row = await read.ExecuteReaderAsync(cancellation))
            {
                while (revisions.Count < 2 && await row.ReadAsync(cancellation))
                    revisions.Add(new { record = Decode((byte[])row[0]), device = Decode((byte[])row[1]),
                        recovery = Decode((byte[])row[2]) });
                more = revisions.Count == 2 && await row.ReadAsync(cancellation);
            }
            // Expiry during a read must never look like the end of history.
            await using var fresh = connection.CreateCommand();
            fresh.CommandText = """
                SELECT mood.session_account($1) = $2 AND mood.reauthenticated($1, enrolled_at)
                FROM mood.device_access WHERE account_id = $2
                """;
            Session.Bind(fresh, session, account);
            if (await fresh.ExecuteScalarAsync(cancellation) is not true) return Results.BadRequest();
            return Results.Ok(new { batch = new { revisions, more } });
        });
    }

    [RequestSizeLimit(32 * 1024)]
    public static async Task<IResult> Commit(CommitRequest request, HttpRequest http, DbDataSource database,
        CancellationToken cancellation)
    {
        await using var connection = await database.OpenConnectionAsync(cancellation);
        return await Session.RunAsync(connection, http.Headers.Authorization.ToString(), async (account, session) =>
        {
            if (request.Transition is not { Length: 14 or 17 } transition ||
                transition is not ["mood-observer", "1", "recover" or "fresh-start", ..] ||
                !Hex(transition[10], 32) || !Hex(request.Verifier, 64) ||
                !Hex(request.Challenge, 64) || !Hex(request.Proof, 128) || request.Enrollment is not { } enrollment ||
                !FirstEnrollment.ValidRoot(enrollment.Root, account) || !Hex(enrollment.Signature, 128) ||
                !Hex(enrollment.Package, 184) || !Hex(enrollment.Proof, 128) ||
                !await DeviceAccess.Lock(connection, account, exclusive: true, cancellation) ||
                await DeviceChallenge.Consume(connection, account, session, request.Challenge, cancellation) is not { } parent ||
                await Load(connection, session, cancellation) is not { } current) return Results.BadRequest();

            var root = enrollment.Root;
            var previous = Decode(parent);
            var state = await Revocations.Read(connection, account, cancellation);
            var fingerprint = Digest(parent);
            var tip = state.Changes.Length == 0 ? fingerprint : Digest(PairingProof.Encode(state.Changes[^1]));
            var body = PairingProof.Encode(root);
            var signature = Convert.FromHexString(enrollment.Signature);
            var package = Convert.FromHexString(enrollment.Package);
            var proof = Convert.FromHexString(enrollment.Proof);
            var verifier = Convert.FromHexString(request.Verifier);
            var fresh = transition[2] == "fresh-start";
            if (!transition.AsSpan(3, 4).SequenceEqual(previous.AsSpan(3, 4)) || transition[7] != fingerprint ||
                transition[8] != tip || transition[9] != Digest(JsonSerializer.SerializeToUtf8Bytes(state.Grants)) ||
                transition[11] != Digest(body) || transition[12] != Digest(verifier) ||
                transition.Length == 17 && (fresh || !DeviceResolution.Covers(transition[13..16], state, root[7])) ||
                (await DeviceAccess.Check(connection, account, root[7], cancellation)).Unavailable ||
                root[3] != previous[3] || root[14] != Digest(package) ||
                fresh == (root[5] == previous[5]) || fresh == verifier.All(b => b == 0) ||
                !fresh && (root[12] != previous[12] || root[13] != previous[13]) ||
                !FirstEnrollment.ValidSignatures(root, body, signature, Digest([.. body, .. signature, .. verifier]), proof))
                return Results.BadRequest();

            // Recovery keeps the pinned authority. Only the distinct fresh-start
            // action may use a new one and replace the account-code verifier.
            var signed = PairingProof.Encode(transition);
            string[] authorization = ["mood-observer", "1", "recovery-commit", Digest(signed), root[7], request.Challenge];
            if (!DeviceAccess.Signed(root[12], transition[..^1], transition[^1]) ||
                !DeviceAccess.Signed(root[12], authorization, request.Proof)) return Results.BadRequest();
            var archive = JsonSerializer.SerializeToUtf8Bytes(new { current.Enrollment, state, transition },
                JsonSerializerOptions.Web);
            await using var commit = connection.CreateCommand();
            commit.CommandText = "SELECT mood.commit_recovery($1, $2, $3, $4, $5, $6, $7, $8)";
            Session.Bind(commit, session, body, signature, package, proof, archive, signed, verifier);
            return await commit.ExecuteScalarAsync(cancellation) is true
                ? Results.Ok(new { transition }) : Results.BadRequest();
        }, exclusive: true);
    }
}
