using System.Security.Claims;
using System.Text.Json;
using Npgsql;
using static Operations;

const string Database = "Host=127.0.0.1;Database=mood_isolation_test;";
var settings = new NpgsqlConnectionStringBuilder(Database) { Username = "mood_runtime", MaxPoolSize = 1 };
await using var pool = NpgsqlDataSource.Create(settings.ConnectionString);
await using var inspector = new NpgsqlConnection(Database + "Username=mood_migration;Pooling=false");
await inspector.OpenAsync();
var runtime = new Runtime(pool);

var sharedId = Guid.NewGuid();
var a = new Operation(Guid.NewGuid(), sharedId);
var b = new Operation(Guid.NewGuid(), sharedId);
var job = new Operation(b.AccountId, Guid.NewGuid());
var alice = Principal(a.AccountId);
var bob = Principal(b.AccountId);
var anonymous = new ClaimsPrincipal(new ClaimsIdentity());

// Drive the ASP.NET Core pipeline in process. Only the fixture supplies identities.
await using var app = WebApplication.CreateSlimBuilder().Build();
app.Run(async context =>
{
    var rows = await runtime.RunAsync(context.User, ReadAll);
    await context.Response.WriteAsJsonAsync(rows);
});
var request = ((IApplicationBuilder)app).Build();

await runtime.RunAsync(alice, db => Insert(db, a));
await runtime.RunAsync(bob, db => Insert(db, b));
await CheckSessionDefault();
await CheckIsolation("after migration", [a, b]);

using var worker = new RetryWorker(async attempt =>
{
    await runtime.RunAsync(bob, async db =>
    {
        ExpectRows("worker before write", await ReadAll(db), [b]);
        var inserted = await Insert(db, job);
        ExpectRows("worker after write", await ReadAll(db), [b, job]);
        if (attempt == 1) throw new RetryWorker.Interrupted();
        return inserted;
    });
}, () => CheckIsolation("after rollback", [a, b]));
await worker.StartAsync(CancellationToken.None);
await worker.ExecuteTask!;
await CheckIsolation("after worker retry", [a, b, job]);

static ClaimsPrincipal Principal(Guid account) => new(new ClaimsIdentity(
    [new Claim(ClaimTypes.NameIdentifier, account.ToString())], "synthetic"));

async Task CheckSessionDefault()
{
    await using var db = await pool.OpenConnectionAsync();
    await using var seed = new NpgsqlCommand("SELECT set_config('app.account_id', $1, false)", db);
    seed.Parameters.AddWithValue(a.AccountId.ToString());
    await seed.ExecuteNonQueryAsync();
    try
    {
        ExpectRows("session default", await ReadAll(db), [a]);
        var rows = await AccountTransaction.RunAsync(db, anonymous, () => ReadAll(db));
        ExpectRows("anonymous request with stale session", rows, []);
        ExpectRows("restored session default", await ReadAll(db), [a]);
    }
    finally
    {
        await using var reset = new NpgsqlCommand("RESET app.account_id", db);
        await reset.ExecuteNonQueryAsync();
    }
}

async Task CheckIsolation(string phase, Operation[] stored)
{
    ExpectRows("storage before requests", await ReadAll(inspector), stored);
    await CheckResponse(alice, [a]);
    await CheckResponse(bob, stored.Where(row => row.AccountId == b.AccountId));
    await CheckResponse(anonymous, []);
    await CheckResponse(alice, [a]);
    await CheckResponse(new ClaimsPrincipal(new ClaimsIdentity(alice.Claims)), []);

    await CheckDeniedWrites(alice, b.AccountId);
    await CheckDeniedWrites(bob, a.AccountId);
    await CheckDeniedWrites(anonymous, a.AccountId);
    await runtime.RunAsync(alice, async db =>
    {
        // The same role must be able to change its own row, even without an account filter.
        var temporary = Guid.NewGuid();
        var updated = await Write(db, "UPDATE mood.account_operations SET operation_id = $1", temporary);
        var deleted = await Write(db, "DELETE FROM mood.account_operations WHERE operation_id = $1", temporary);
        if (updated != 1 || deleted != 1) throw new InvalidOperationException("Expected one owned write");
        return await Insert(db, a);
    });
    ExpectRows("storage after requests", await ReadAll(inspector), stored);
    Console.WriteLine($"Account isolation passed {phase}");
}

async Task CheckResponse(ClaimsPrincipal principal, IEnumerable<Operation> expected)
{
    using var body = new MemoryStream();
    var context = new DefaultHttpContext { User = principal, RequestServices = app.Services };
    context.Response.Body = body;
    await request(context);
    body.Position = 0;
    var rows = await JsonSerializer.DeserializeAsync<Operation[]>(body, JsonSerializerOptions.Web);
    if (context.Response.StatusCode != 200 || rows is null)
        throw new InvalidOperationException("Missing response");
    ExpectRows("unfiltered HTTP response", rows, expected);
}

async Task CheckDeniedWrites(ClaimsPrincipal principal, Guid foreign)
{
    var target = new Operation(foreign, Guid.NewGuid());
    await ExpectDenied(() => runtime.RunAsync(principal, db => Insert(db, target)));
    if (principal.Identity!.IsAuthenticated)
    {
        // A fresh operation ID avoids a uniqueness error masking a bad policy.
        await ExpectDenied(() => runtime.RunAsync(principal, db => Write(db,
            "UPDATE mood.account_operations SET account_id = $1, operation_id = $2 WHERE operation_id = $3",
            foreign, target.OperationId, sharedId)));
    }

    await runtime.RunAsync(principal, async db =>
    {
        var updated = await Write(db,
            "UPDATE mood.account_operations SET operation_id = $1 WHERE account_id = $2 AND operation_id = $3",
            target.OperationId, foreign, sharedId);
        var deleted = await Write(db, "DELETE FROM mood.account_operations WHERE account_id = $1", foreign);
        if (updated != 0 || deleted != 0) throw new InvalidOperationException("Foreign write succeeded");
        return deleted;
    });
}

static async Task ExpectDenied(Func<Task<int>> write)
{
    try { await write(); }
    catch (PostgresException error) when (error.SqlState == PostgresErrorCodes.InsufficientPrivilege) { return; }
    throw new InvalidOperationException("Expected a row security violation");
}

static void ExpectRows(string step, IEnumerable<Operation> actual, IEnumerable<Operation> expected)
{
    static (Guid, Guid) Key(Operation row) => (row.AccountId, row.OperationId);
    if (!actual.OrderBy(Key).SequenceEqual(expected.OrderBy(Key)))
        throw new InvalidOperationException($"Unexpected rows in {step}");
}
