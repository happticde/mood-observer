using System.Data.Common;
using System.Security.Cryptography;
using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.Mvc;
using static EnrollmentKey;

internal static class PasswordReset
{
    [JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
    internal sealed record Redemption(Guid AccountId, string? Code, string? Password);

    [JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
    internal sealed record Replacement(Guid AccountId, string? Password);

    [JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
    internal sealed record ChallengeRequest(Guid AccountId, string? Device);

    [JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
    internal sealed record DeviceRequest(string[]? Fields, string? Challenge, string? Password, string? Proof);

    // Apply the same Identity policy as registration, outside the database lock.
    private static async Task<string?> Credential(UserManager<LocalAccount> users, Guid account, string password)
    {
        var user = new LocalAccount { Id = account };
        foreach (var validator in users.PasswordValidators)
            if (!(await validator.ValidateAsync(users, user, password)).Succeeded) return null;
        return users.PasswordHasher.HashPassword(user, password);
    }

    private static IResult Issue(byte[] code) => Results.Ok(new { accountCode = Convert.ToHexStringLower(code) });

    [RequestSizeLimit(8192)]
    public static async Task<IResult> Redeem(Redemption request, DbDataSource database,
        UserManager<LocalAccount> users, CancellationToken cancellation)
    {
        if (!Hex(request.Code, 64) || request.Password is not { Length: > 0 and <= 1024 } ||
            request.Code == request.Password ||
            await Credential(users, request.AccountId, request.Password) is not { } credential)
            return Results.BadRequest();

        var code = RandomNumberGenerator.GetBytes(32);
        await using var redeem = database.CreateCommand("SELECT mood.reset_password($1, '', $2, $3, $4)");
        Session.Bind(redeem, request.AccountId, SHA256.HashData(Convert.FromHexString(request.Code)),
            credential, SHA256.HashData(code));
        return await redeem.ExecuteScalarAsync(cancellation) is true ? Issue(code) : Results.BadRequest();
    }

    // A lost response can be repaired with the new password. Never replay
    // the redemption or disclose the inaccessible replacement.
    [RequestSizeLimit(8192)]
    public static async Task<IResult> Replace(Replacement request, HttpRequest http, DbDataSource database,
        UserManager<LocalAccount> users, CancellationToken cancellation)
    {
        if (Session.Verifier(http.Headers.Authorization.ToString()) is not { } session) return Results.Unauthorized();
        if (request.Password is not { Length: > 0 and <= 1024 }) return Results.BadRequest();
        await using var connection = await database.OpenConnectionAsync(cancellation);
        await using var transaction = await connection.BeginTransactionAsync(cancellation);
        var user = new LocalAccount { Id = request.AccountId };
        await using (var read = connection.CreateCommand())
        {
            read.CommandText = "SELECT * FROM mood.replacement_credential($1)";
            Session.Bind(read, session);
            await using var row = await read.ExecuteReaderAsync(cancellation);
            if (!await row.ReadAsync(cancellation)) return Results.Unauthorized();
            if (row.GetGuid(0) != request.AccountId) return Results.BadRequest();
            user.PasswordHash = row.GetString(1);
        }
        if (users.PasswordHasher.VerifyHashedPassword(user, user.PasswordHash, request.Password)
            == PasswordVerificationResult.Failed) return Results.BadRequest();

        var code = RandomNumberGenerator.GetBytes(32);
        await using var change = connection.CreateCommand();
        change.CommandText = "SELECT mood.replace_code($1, $2, $3)";
        Session.Bind(change, user.Id, session, SHA256.HashData(code));
        if (await change.ExecuteScalarAsync(cancellation) is not true) return Results.BadRequest();
        await transaction.CommitAsync(cancellation);
        return Issue(code);
    }

    [RequestSizeLimit(1024)]
    public static async Task<IResult> Challenge(ChallengeRequest request, DbDataSource database,
        CancellationToken cancellation)
    {
        if (!Hex(request.Device, 32)) return Results.BadRequest();
        var nonce = RandomNumberGenerator.GetBytes(32);
        await using var issue = database.CreateCommand("SELECT mood.issue_reset($1, $2, $3)");
        Session.Bind(issue, request.AccountId, request.Device, SHA256.HashData(nonce));
        await issue.ExecuteNonQueryAsync(cancellation);
        // The public response does not disclose membership or block status.
        return Results.Ok(new { challenge = Convert.ToHexStringLower(nonce) });
    }

    [RequestSizeLimit(8192)]
    public static async Task<IResult> FromDevice(DeviceRequest request, DbDataSource database,
        UserManager<LocalAccount> users, CancellationToken cancellation)
    {
        if (request.Fields is not { Length: 9 } fields || fields[2] != "device-reset" ||
            !Guid.TryParseExact(fields[4], "D", out var account) || !Hex(fields[8], 32) ||
            !Hex(request.Challenge, 64) || !Hex(request.Proof, 128) ||
            request.Password is not { Length: > 0 and <= 1024 } ||
            await Credential(users, account, request.Password) is not { } credential)
            return Results.BadRequest();

        var digest = SHA256.HashData(Convert.FromHexString(request.Challenge));
        await using var connection = await database.OpenConnectionAsync(cancellation);
        return await AccountTransaction.RunAsync(connection, async transaction =>
        {
            await using var claim = connection.CreateCommand();
            claim.Transaction = transaction;
            claim.CommandText = "SELECT mood.lock_device_reset($1, $2, $3)";
            Session.Bind(claim, account, fields[8], digest);
            return await claim.ExecuteScalarAsync(cancellation) as Guid?;
        }, async owner =>
        {
            if (owner != account || !await DeviceAccess.Lock(connection, account, exclusive: false, cancellation))
                return Results.BadRequest();
            var approved = await DeviceAccess.VerifyResetProof(connection, account, fields, request.Challenge,
                request.Password, request.Proof, cancellation);
            await using var reset = connection.CreateCommand();
            reset.CommandText = "SELECT mood.reset_password($1, $2, $3, $4, NULL)";
            Session.Bind(reset, account, fields[8], digest, approved ? credential : "");
            if (await reset.ExecuteScalarAsync(cancellation) is not true) return Results.BadRequest();
            return Results.Ok(new { accountId = account });
        });
    }
}
