using System.Data.Common;
using System.Diagnostics.CodeAnalysis;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using static EnrollmentKey;

internal static class FirstEnrollment
{
    [JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
    internal sealed record Request(string[]? Root, string? Signature, string? Package, string? Proof);

    public static async Task<IResult> Activate(Request request, HttpRequest http, DbDataSource database,
        CancellationToken cancellation)
    {
        await using var connection = await database.OpenConnectionAsync(cancellation);
        return await Session.RunAsync(connection, http.Headers.Authorization.ToString(),
            (account, session) => Commit(connection, account, session, request, cancellation));
    }

    internal static bool ValidRoot([NotNullWhen(true)] string[]? root, Guid account) =>
        root is ["mood-observer", "1", "first-full", ..] && root.Length == 15 &&
        Guid.TryParseExact(root[3], "D", out var instance) && instance.ToString() == root[3] &&
        account.ToString() == root[4] && root[5..8].All(id => Hex(id, 32)) &&
        root[8..14].All(key => Hex(key, 130) && key.StartsWith("04", StringComparison.Ordinal)) &&
        root[8..14].Distinct().Count() == 6 && Hex(root[14], 64);

    internal static bool ValidSignatures(string[] root, byte[] body, byte[] signature, string commitment, byte[] proof)
    {
        try
        {
            // Import every point, including keys that do not sign this exchange.
            for (var index = 8; index < 14; index++)
            {
                using var key = PublicKey(root[index]);
                if (index == 8 && !Verify(key, Encoding.UTF8.GetBytes("mood-observer:activate:1:" + commitment), proof))
                    return false;
                if (index == 12 && !Verify(key, body, signature)) return false;
            }
            return true;
        }
        catch (CryptographicException)
        {
            return false;
        }
    }

    private static async Task<IResult> Commit(DbConnection connection, Guid account, byte[] session, Request request,
        CancellationToken cancellation)
    {
        if (!ValidRoot(request.Root, account) || !Hex(request.Signature, 128) || !Hex(request.Proof, 128) ||
            !Hex(request.Package, 184))
            return Results.BadRequest();

        // The fixed array contains only validated ASCII strings. Its compact UTF-8
        // representation, independent of request whitespace, is the signed body.
        var body = JsonSerializer.SerializeToUtf8Bytes(request.Root);
        var signature = Convert.FromHexString(request.Signature);
        var package = Convert.FromHexString(request.Package);
        var proof = Convert.FromHexString(request.Proof);
        await using var match = connection.CreateCommand();
        match.CommandText = "SELECT mood.match_registration($1, $2, $3)";
        Session.Bind(match, body, signature, package);
        if (await match.ExecuteScalarAsync(cancellation) is not byte[] digest) return Results.BadRequest();
        var commitment = Convert.ToHexStringLower(digest);
        if (!ValidSignatures(request.Root, body, signature, commitment, proof)) return Results.BadRequest();

        await using var insert = connection.CreateCommand();
        insert.CommandText = """
            INSERT INTO mood.first_enrollments (account_id, root, signature, package, proof)
            VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING
            """;
        Session.Bind(insert, account, body, signature, package, proof);
        if (await insert.ExecuteNonQueryAsync(cancellation) == 0)
        {
            if (!await DeviceAccess.Lock(connection, account, exclusive: false, cancellation) ||
                (await DeviceAccess.Check(connection, account, request.Root[7], cancellation)).Unavailable)
                return Results.BadRequest();
            // A separate statement sees a concurrent winner after the insert waited.
            await using var retry = connection.CreateCommand();
            retry.CommandText = """
                SELECT receipt = sha256($2 || $3 || $4 || $5) FROM mood.first_enrollments
                WHERE account_id = $1 AND mood.session_account($6) = account_id
                """;
            Session.Bind(retry, account, body, signature, package, proof, session);
            if (await retry.ExecuteScalarAsync(cancellation) is not true) return Results.BadRequest();
        }
        return Results.Ok(new { commitment });
    }
}
