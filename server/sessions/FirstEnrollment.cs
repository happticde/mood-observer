using System.Data.Common;
using System.Diagnostics.CodeAnalysis;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;

internal static class FirstEnrollment
{
    [JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
    internal sealed record Request(string[]? Root, string? Signature, string? Package, string? Proof);

    public static async Task<IResult> Activate(Request request, HttpRequest http, DbDataSource database,
        CancellationToken cancellation)
    {
        await using var connection = await database.OpenConnectionAsync(cancellation);
        return await Session.RunAsync(connection, http.Headers.Authorization.ToString(),
            account => Commit(connection, account, request, cancellation));
    }

    private static bool Hex([NotNullWhen(true)] string? value, int length) =>
        value?.Length == length && value.All(char.IsAsciiHexDigitLower);

    private static bool ValidRoot([NotNullWhen(true)] string[]? root, Guid account) =>
        root is ["mood-observer", "1", "first-full", ..] && root.Length == 15 &&
        Guid.TryParseExact(root[3], "D", out var instance) && instance.ToString() == root[3] &&
        account.ToString() == root[4] && root[5..8].All(id => Hex(id, 32)) &&
        root[8..14].All(key => Hex(key, 130) && key.StartsWith("04", StringComparison.Ordinal)) &&
        root[8..14].Distinct().Count() == 6 && Hex(root[14], 64);

    private static bool ValidSignatures(string[] root, byte[] body, byte[] signature, string commitment, byte[] proof)
    {
        try
        {
            // Import every point, including keys that do not sign this exchange.
            for (var index = 8; index < 14; index++)
            {
                var point = Convert.FromHexString(root[index]);
                using var key = ECDsa.Create(new ECParameters
                {
                    Curve = ECCurve.NamedCurves.nistP256,
                    Q = new ECPoint { X = point[1..33], Y = point[33..] }
                });
                if (index == 8 && !key.VerifyData(Encoding.UTF8.GetBytes("mood-observer:activate:1:" + commitment),
                    proof, HashAlgorithmName.SHA256, DSASignatureFormat.IeeeP1363FixedFieldConcatenation))
                    return false;
                if (index == 12 && !key.VerifyData(body, signature, HashAlgorithmName.SHA256,
                    DSASignatureFormat.IeeeP1363FixedFieldConcatenation))
                    return false;
            }
            return true;
        }
        catch (CryptographicException)
        {
            return false;
        }
    }

    private static async Task<IResult> Commit(DbConnection connection, Guid account, Request request,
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
            // A separate statement sees a concurrent winner after the insert waited.
            await using var retry = connection.CreateCommand();
            retry.CommandText = """
                SELECT receipt = sha256($2 || $3 || $4 || $5) FROM mood.first_enrollments WHERE account_id = $1
                """;
            Session.Bind(retry, account, body, signature, package, proof);
            if (await retry.ExecuteScalarAsync(cancellation) is not true) return Results.BadRequest();
        }
        return Results.Ok(new { commitment });
    }
}
