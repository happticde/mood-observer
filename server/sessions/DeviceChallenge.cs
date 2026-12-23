using System.Data.Common;
using System.Security.Cryptography;
using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Mvc;

// Keep one nonce per session. The signature binds it to a single purpose and request.
internal static class DeviceChallenge
{
    [JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
    internal sealed record ChallengeRequest;

    [RequestSizeLimit(1024)]
    public static async Task<IResult> Issue(ChallengeRequest request, HttpRequest http, DbDataSource database,
        CancellationToken cancellation)
    {
        await using var connection = await database.OpenConnectionAsync(cancellation);
        return await Session.RunAsync(connection, http.Headers.Authorization.ToString(), async (account, session) =>
        {
            var nonce = RandomNumberGenerator.GetBytes(32);
            await using var issue = connection.CreateCommand();
            issue.CommandText = """
                INSERT INTO mood.revision_challenges (account_id, session_scope, digest, expires_at)
                SELECT account_id, sha256($2), $3, clock_timestamp() + interval '1 minute'
                FROM mood.first_enrollments WHERE account_id = $1
                ON CONFLICT (account_id, session_scope) DO UPDATE
                    SET digest = excluded.digest, expires_at = excluded.expires_at
                """;
            Session.Bind(issue, account, session, SHA256.HashData(nonce));
            if (await issue.ExecuteNonQueryAsync(cancellation) != 1) return Results.BadRequest();
            return Results.Ok(new { challenge = Convert.ToHexStringLower(nonce) });
        });
    }

    internal static async Task<byte[]?> Consume(DbConnection connection, Guid account, byte[] session,
        string challenge, CancellationToken cancellation)
    {
        // Consume once in the same transaction. Check expiry after waiting for the row.
        await using var consume = connection.CreateCommand();
        consume.CommandText = """
            DELETE FROM mood.revision_challenges c USING mood.first_enrollments e
            WHERE c.account_id = $1 AND c.session_scope = sha256($2) AND c.digest = $3 AND e.account_id = c.account_id
            RETURNING CASE WHEN c.expires_at > clock_timestamp() AND mood.session_account($2) = c.account_id
                THEN e.root END
            """;
        Session.Bind(consume, account, session, SHA256.HashData(Convert.FromHexString(challenge)));
        return await consume.ExecuteScalarAsync(cancellation) as byte[];
    }
}
