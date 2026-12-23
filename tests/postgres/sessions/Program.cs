using System.Data.Common;
using Npgsql;

if (args is not ["first" or "second" or "concurrent" or "restored", var origin]) throw new ArgumentException();
// Keep the one-connection pool for isolation checks. A second host can race it on the first database.
var port = args[0] switch { "first" => 8080, "second" => 8081, "concurrent" => 8082, _ => 8083 };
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
await app.RunAsync($"http://0.0.0.0:{port}");
