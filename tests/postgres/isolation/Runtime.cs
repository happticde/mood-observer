using System.Security.Claims;
using Npgsql;

sealed class Runtime(NpgsqlDataSource pool)
{
    private int? backend;

    public Task<T> RunAsync<T>(ClaimsPrincipal principal, Func<NpgsqlConnection, Task<T>> operation) =>
        LeaseAsync(db => AccountTransaction.RunAsync(db, principal, () => operation(db)));

    public async Task<T> LeaseAsync<T>(Func<NpgsqlConnection, Task<T>> operation)
    {
        await using var db = await pool.OpenConnectionAsync();
        if (backend is null)
        {
            await CheckRole(db);
            backend = db.ProcessID;
        }
        if (backend != db.ProcessID) throw new InvalidOperationException("Physical connection changed");
        try
        {
            return await operation(db);
        }
        finally
        {
            // Check before returning the lease. A pool reset could otherwise hide a leak.
            await using var check = new NpgsqlCommand(
                "SELECT NULLIF(current_setting('app.account_id', true), '') IS NULL", db);
            if (await check.ExecuteScalarAsync() is not true)
                throw new InvalidOperationException("Account outlived its transaction");
        }
    }

    private static async Task CheckRole(NpgsqlConnection db)
    {
        await using var check = new NpgsqlCommand("""
            SELECT session_user = 'mood_runtime' AND current_user = session_user
                AND NOT (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb)
                AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member = r.oid)
                AND pg_get_userbyid(t.relowner) = 'mood_migration'
                AND row_security_active(t.oid)
                AND NOT has_schema_privilege('mood', 'CREATE')
                AND NOT has_table_privilege(t.oid, 'TRUNCATE, REFERENCES, TRIGGER, MAINTAIN')
                AND has_table_privilege(t.oid, 'SELECT')
                AND has_table_privilege(t.oid, 'INSERT')
                AND has_table_privilege(t.oid, 'UPDATE')
                AND has_table_privilege(t.oid, 'DELETE')
            FROM pg_roles r, pg_class t
            WHERE r.rolname = current_user AND t.oid = 'mood.account_operations'::regclass
            """, db);
        if (await check.ExecuteScalarAsync() is not true)
            throw new InvalidOperationException("Unexpected runtime privileges or inactive row security");
    }
}

static class Operations
{
    public static async Task<Operation[]> ReadAll(NpgsqlConnection db)
    {
        await using var command = new NpgsqlCommand("SELECT account_id, operation_id FROM mood.account_operations", db);
        await using var reader = await command.ExecuteReaderAsync();
        var rows = new List<Operation>();
        while (await reader.ReadAsync()) rows.Add(new(reader.GetGuid(0), reader.GetGuid(1)));
        return rows.ToArray();
    }

    public static Task<int> Insert(NpgsqlConnection db, Operation row) =>
        Write(db, "INSERT INTO mood.account_operations (account_id, operation_id) VALUES ($1, $2)",
            row.AccountId, row.OperationId);

    public static async Task<int> Write(NpgsqlConnection db, string sql, params Guid[] values)
    {
        await using var command = new NpgsqlCommand(sql, db);
        foreach (var value in values) command.Parameters.AddWithValue(value);
        return await command.ExecuteNonQueryAsync();
    }
}

record Operation(Guid AccountId, Guid OperationId);

sealed class RetryWorker(Func<int, Task> run, Func<Task> afterRollback) : BackgroundService
{
    public sealed class Interrupted : Exception;

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        try { await run(1); }
        catch (Interrupted)
        {
            await afterRollback();
            await run(2);
            return;
        }
        throw new InvalidOperationException("Expected the first attempt to roll back");
    }
}
