using System.Data.Common;
using Microsoft.AspNetCore.Identity;

internal sealed class LocalAccount : IdentityUser<Guid>
{
    public byte[]? InvitationHash { get; init; }
    public byte[]? Commitment { get; init; }
    public byte[]? RecoveryVerifier { get; init; }
}

// Identity validates and normalizes the name and hashes the password. Only the
// database can commit a creation, including when two validations race.
internal sealed class RegistrationStore(DbDataSource database) : IUserPasswordStore<LocalAccount>
{
    private static async Task<object?> ScalarAsync(DbDataSource source, string sql,
        CancellationToken cancellation, params object[] values)
    {
        await using var command = source.CreateCommand(sql);
        foreach (var value in values)
        {
            var parameter = command.CreateParameter();
            parameter.Value = value;
            command.Parameters.Add(parameter);
        }
        return await command.ExecuteScalarAsync(cancellation);
    }

    public static async Task<(Guid InstanceId, Guid AccountId)?> ScopeAsync(
        DbDataSource source, byte[] digest, CancellationToken cancellation)
    {
        await using var query = source.CreateCommand("SELECT * FROM mood.invitation_scope($1)");
        var parameter = query.CreateParameter();
        parameter.Value = digest;
        query.Parameters.Add(parameter);
        await using var row = await query.ExecuteReaderAsync(cancellation);
        return await row.ReadAsync(cancellation) ? (row.GetGuid(0), row.GetGuid(1)) : null;
    }

    public async Task<IdentityResult> CreateAsync(LocalAccount user, CancellationToken cancellation)
    {
        if (user.InvitationHash is not null && user.UserName is not null &&
            user.NormalizedUserName is not null && user.PasswordHash is not null &&
            user.Commitment is not null && user.RecoveryVerifier is not null &&
            await ScalarAsync(database, "SELECT mood.register_local($1, $2, $3, $4, $5, $6, $7)", cancellation,
                user.InvitationHash, user.Id, user.UserName, user.NormalizedUserName, user.PasswordHash,
                user.Commitment, user.RecoveryVerifier) is true)
            return IdentityResult.Success;
        return IdentityResult.Failed();
    }

    // The username validator only needs the ID of an existing owner.
    public async Task<LocalAccount?> FindByNameAsync(string normalized, CancellationToken cancellation) =>
        await ScalarAsync(database, "SELECT mood.local_account_id($1)", cancellation, normalized) is Guid id
            ? new LocalAccount { Id = id, NormalizedUserName = normalized } : null;

    public Task<string> GetUserIdAsync(LocalAccount user, CancellationToken token) =>
        Task.FromResult(user.Id.ToString());
    public Task<string?> GetUserNameAsync(LocalAccount user, CancellationToken token) =>
        Task.FromResult(user.UserName);
    public Task<string?> GetNormalizedUserNameAsync(LocalAccount user, CancellationToken token) =>
        Task.FromResult(user.NormalizedUserName);
    public Task<string?> GetPasswordHashAsync(LocalAccount user, CancellationToken token) =>
        Task.FromResult(user.PasswordHash);
    public Task<bool> HasPasswordAsync(LocalAccount user, CancellationToken token) =>
        Task.FromResult(user.PasswordHash is not null);

    public Task SetUserNameAsync(LocalAccount user, string? name, CancellationToken token)
    {
        user.UserName = name;
        return Task.CompletedTask;
    }

    public Task SetNormalizedUserNameAsync(LocalAccount user, string? normalized, CancellationToken token)
    {
        user.NormalizedUserName = normalized;
        return Task.CompletedTask;
    }

    public Task SetPasswordHashAsync(LocalAccount user, string? hash, CancellationToken token)
    {
        user.PasswordHash = hash;
        return Task.CompletedTask;
    }

    public Task<LocalAccount?> FindByIdAsync(string id, CancellationToken token) => throw new NotSupportedException();
    public Task<IdentityResult> UpdateAsync(LocalAccount user, CancellationToken token) => throw new NotSupportedException();
    public Task<IdentityResult> DeleteAsync(LocalAccount user, CancellationToken token) => throw new NotSupportedException();
    public void Dispose() { }
}
