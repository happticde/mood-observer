using System.Data.Common;
using System.Security.Cryptography;
using System.Text;
using Microsoft.AspNetCore.Identity;

internal static class Session
{
    private static byte[] Digest(string handle) => SHA256.HashData(Encoding.ASCII.GetBytes(handle));

    internal static byte[]? Verifier(string authorization)
    {
        const string prefix = "Bearer ";
        if (authorization.Length != prefix.Length + 64 ||
            !authorization.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) return null;
        var handle = authorization[prefix.Length..];
        return handle.All(char.IsAsciiHexDigitLower) ? Digest(handle) : null;
    }

    internal static void Bind(DbCommand command, params object[] values)
    {
        foreach (var value in values)
        {
            var parameter = command.CreateParameter();
            parameter.Value = value;
            command.Parameters.Add(parameter);
        }
    }

    public static async Task<IResult> LoginAsync(DbDataSource database, UserManager<LocalAccount> users,
        string username, string password, string authorization, CancellationToken cancellation)
    {
        var previous = Verifier(authorization);
        if (authorization.Length > 0 && previous is null) return Results.BadRequest();

        var account = new LocalAccount { NormalizedUserName = users.NormalizeName(username) };
        long generation = 0;
        await using (var query = database.CreateCommand("SELECT * FROM mood.local_credential($1)"))
        {
            Bind(query, account.NormalizedUserName!);
            await using var row = await query.ExecuteReaderAsync(cancellation);
            if (await row.ReadAsync(cancellation))
            {
                account.Id = row.GetGuid(0);
                account.PasswordHash = row.GetString(1);
                generation = row.GetInt64(2);
            }
        }

        // Do comparable work on unknown names without holding a pooled connection.
        if (account.PasswordHash is null)
        {
            users.PasswordHasher.HashPassword(account, password);
            return Results.Unauthorized();
        }
        if (users.PasswordHasher.VerifyHashedPassword(account, account.PasswordHash, password)
            == PasswordVerificationResult.Failed) return Results.Unauthorized();

        var handle = Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(32));
        await using var issue = database.CreateCommand("SELECT mood.start_session($1, $2, $3, $4)");
        Bind(issue, account.Id, generation, Digest(handle), previous ?? []);
        return await issue.ExecuteScalarAsync(cancellation) is true
            ? Results.Ok(new { handle }) : Results.Unauthorized();
    }

    public static async Task<IResult> LogoutAsync(DbDataSource database, string authorization,
        CancellationToken cancellation)
    {
        if (Verifier(authorization) is not { } verifier) return Results.Unauthorized();
        await using var revoke = database.CreateCommand("SELECT mood.end_session($1)");
        Bind(revoke, verifier);
        return await revoke.ExecuteScalarAsync(cancellation) is true
            ? Results.NoContent() : Results.Unauthorized();
    }

    // Repeat authentication and the complete transaction on every worker attempt.
    public static Task<IResult> RunAsync(DbConnection connection, string authorization,
        Func<Guid, Task<IResult>> operation) =>
        RunAsync(connection, authorization, (account, _) => operation(account));

    public static Task<IResult> RunAsync(DbConnection connection, string authorization,
        Func<Guid, byte[], Task<IResult>> operation, bool exclusive = false) =>
        RunVerifiedAsync(connection, Verifier(authorization), null, operation, exclusive);

    // Only for a server-held verifier. Recheck the issuing account and live
    // session for each delegated operation without retaining its bearer handle.
    internal static Task<IResult> RunAsync(DbConnection connection, Guid account, byte[] verifier,
        Func<Guid, byte[], Task<IResult>> operation) =>
        RunVerifiedAsync(connection, verifier, account, operation, false);

    private static Task<IResult> RunVerifiedAsync(DbConnection connection, byte[]? verifier, Guid? expected,
        Func<Guid, byte[], Task<IResult>> operation, bool exclusive)
    {
        return AccountTransaction.RunAsync(connection, async transaction =>
        {
            if (verifier is null) return null;
            await using var query = connection.CreateCommand();
            query.Transaction = transaction;
            query.CommandText = exclusive ? "SELECT mood.retirement_account($1)" : "SELECT mood.session_account($1)";
            Bind(query, verifier);
            var account = await query.ExecuteScalarAsync() as Guid?;
            return expected is null || expected == account ? account : null;
        }, id => id.HasValue && verifier is not null
            ? operation(id.Value, verifier) : Task.FromResult(Results.Unauthorized()));
    }
}
