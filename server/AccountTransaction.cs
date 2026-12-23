using System.Data.Common;
using System.Security.Claims;

internal static class AccountTransaction
{
    public static Task<T> RunAsync<T>(
        DbConnection connection, ClaimsPrincipal principal, Func<Task<T>> operation)
    {
        Guid? accountId = principal.Identity is ClaimsIdentity { IsAuthenticated: true } identity &&
            Guid.TryParse(identity.FindFirst(ClaimTypes.NameIdentifier)?.Value, out var account)
            ? account : null;
        return RunAsync(connection, _ => Task.FromResult(accountId), _ => operation());
    }

    public static async Task<T> RunAsync<T>(DbConnection connection,
        Func<DbTransaction, Task<Guid?>> authenticate, Func<Guid?, Task<T>> operation)
    {
        await using var transaction = await connection.BeginTransactionAsync();
        var accountId = await authenticate(transaction);
        // Mask any session default even when the caller has no authenticated account.
        await using (var scope = connection.CreateCommand())
        {
            scope.Transaction = transaction;
            scope.CommandText = "SELECT set_config('app.account_id', $1, true)";
            var parameter = scope.CreateParameter();
            parameter.Value = accountId?.ToString() ?? "";
            scope.Parameters.Add(parameter);
            await scope.ExecuteNonQueryAsync();
        }

        var result = await operation(accountId);
        await transaction.CommitAsync();
        return result;
    }
}
