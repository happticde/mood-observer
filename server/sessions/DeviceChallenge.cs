using System.Data.Common;
using System.Security.Cryptography;
using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Mvc;

// Keep one nonce per session. The signature binds it to a single purpose and request.
internal static class DeviceChallenge
{
    [JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
    internal sealed record ChallengeRequest(string? Unblock);

    [RequestSizeLimit(1024)]
    public static async Task<IResult> Issue(ChallengeRequest request, HttpRequest http, DbDataSource database,
        CancellationToken cancellation)
    {
        await using var connection = await database.OpenConnectionAsync(cancellation);
        return await Session.RunAsync(connection, http.Headers.Authorization.ToString(), async (account, session) =>
        {
            if (request.Unblock is not null && !EnrollmentKey.Hex(request.Unblock, 32) ||
                !await DeviceAccess.Lock(connection, account, exclusive: false, cancellation))
                return Results.BadRequest();
            var nonce = RandomNumberGenerator.GetBytes(32);
            await using var issue = connection.CreateCommand();
            issue.CommandText = """
                INSERT INTO mood.revision_challenges (account_id, session_scope, digest, expires_at, unblock_target)
                SELECT account_id, sha256($2), $3, clock_timestamp() + interval '1 minute', $4
                FROM mood.device_access WHERE account_id = $1 AND mood.session_account($2) = account_id
                    AND ($4 = '' OR ($4 = ANY(blocked) AND NOT $4 = ANY(revoked)))
                ON CONFLICT (account_id, session_scope) DO UPDATE
                    SET digest = excluded.digest, expires_at = excluded.expires_at, unblock_target = excluded.unblock_target
                """;
            Session.Bind(issue, account, session, SHA256.HashData(nonce), request.Unblock ?? "");
            if (await issue.ExecuteNonQueryAsync(cancellation) != 1) return Results.BadRequest();
            return Results.Ok(new { challenge = Convert.ToHexStringLower(nonce) });
        });
    }

    internal static async Task<byte[]?> Consume(DbConnection connection, Guid account, byte[] session,
        string challenge, CancellationToken cancellation, string unblockTarget = "")
    {
        // Consume once in the same transaction. Check expiry after waiting for the row.
        await using var consume = connection.CreateCommand();
        consume.CommandText = """
            DELETE FROM mood.revision_challenges c USING mood.first_enrollments e
            WHERE c.account_id = $1 AND c.session_scope = sha256($2) AND c.digest = $3 AND e.account_id = c.account_id
            RETURNING CASE WHEN c.unblock_target = $4 AND c.expires_at > clock_timestamp()
                AND mood.session_account($2) = c.account_id
                THEN e.root END
            """;
        Session.Bind(consume, account, session, SHA256.HashData(Convert.FromHexString(challenge)), unblockTarget);
        return await consume.ExecuteScalarAsync(cancellation) as byte[];
    }
}
