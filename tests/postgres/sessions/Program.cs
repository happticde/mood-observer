using System.Data.Common;
using Npgsql;

if (args is not ["first" or "second", var origin]) throw new ArgumentException();
var port = args[0] == "first" ? 8080 : 8081;
var settings = new NpgsqlConnectionStringBuilder
{
    Host = "127.0.0.1", Database = args[0], Username = "mood_runtime", MaxPoolSize = 1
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
