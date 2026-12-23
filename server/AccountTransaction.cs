using System.Data.Common;
using System.Security.Claims;

internal static class AccountTransaction
{
    public static async Task<T> RunAsync<T>(
        DbConnection connection, ClaimsPrincipal principal, Func<Task<T>> operation)
    {
        await using var transaction = await connection.BeginTransactionAsync();
        var accountId = principal.Identity is ClaimsIdentity { IsAuthenticated: true } identity &&
            Guid.TryParse(identity.FindFirst(ClaimTypes.NameIdentifier)?.Value, out var account)
            ? account.ToString() : "";
        // Mask any session default even when the caller has no authenticated account.
        await using (var scope = connection.CreateCommand())
        {
            scope.Transaction = transaction;
            scope.CommandText = "SELECT set_config('app.account_id', $1, true)";
            var parameter = scope.CreateParameter();
            parameter.Value = accountId;
            scope.Parameters.Add(parameter);
            await scope.ExecuteNonQueryAsync();
        }

        var result = await operation();
        await transaction.CommitAsync();
        return result;
    }
}
