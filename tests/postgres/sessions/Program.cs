using System.Data.Common;
using Npgsql;

if (args is not ["first" or "second" or "concurrent", var origin]) throw new ArgumentException();
// Keep the one-connection pool for isolation checks. A second host can race it on the first database.
var port = args[0] switch { "first" => 8080, "second" => 8081, _ => 8082 };
var settings = new NpgsqlConnectionStringBuilder
{
    Host = "127.0.0.1", Database = args[0] == "concurrent" ? "first" : args[0],
    Username = "mood_runtime", MaxPoolSize = 1
};
await using var pool = NpgsqlDataSource.Create(settings.ConnectionString);
var builder = WebApplication.CreateSlimBuilder();
builder.Services.AddSingleton<DbDataSource>(pool);
builder.Services.AddRegistration();
builder.AddBrowserSessions();
var app = builder.Build();
app.UseBrowserSessions(origin);
app.MapRegistration();
app.MapIsolation(pool);
// Only this probe substitutes a session nonce for the future reset transaction.
app.MapPost("/probe/device-reset", async (DeviceAccess.Request request, HttpRequest http, CancellationToken token) =>
{
    await using var connection = await pool.OpenConnectionAsync(token);
    return await Session.RunAsync(connection, http.Headers.Authorization.ToString(), async (account, session) =>
    {
        if (request.Fields is null || request.Proof is null || !EnrollmentKey.Hex(request.Challenge, 64) ||
            !await DeviceAccess.Lock(connection, account, exclusive: false, token) ||
            await DeviceChallenge.Consume(connection, account, session, request.Challenge, token) is null ||
            !await DeviceAccess.VerifyResetProof(connection, account, request.Fields, request.Challenge, request.Proof, token))
            return Results.BadRequest();
        return Results.NoContent();
    });
});
await app.RunAsync($"http://0.0.0.0:{port}");
