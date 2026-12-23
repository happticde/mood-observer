using System.Data.Common;
using Microsoft.AspNetCore.Identity;
using Npgsql;

const string Database = "Host=127.0.0.1;Database=first;";
if (args is ["verify"])
{
    // Independent inspector process. The web service cannot read the credential table.
    await using var inspector = NpgsqlDataSource.Create(Database + "Username=mood_migration");
    await using var query = inspector.CreateCommand(
        "SELECT password_hash FROM mood.local_accounts WHERE normalized_name = 'FIRST'");
    var hash = (string)(await query.ExecuteScalarAsync())!;
    var password = Console.ReadLine()!;
    var hasher = new PasswordHasher<LocalAccount>();
    var user = new LocalAccount();
    if (hasher.VerifyHashedPassword(user, hash, password) != PasswordVerificationResult.Success ||
        hasher.VerifyHashedPassword(user, hash, password + "x") != PasswordVerificationResult.Failed)
        throw new InvalidOperationException("Unexpected Identity credential");
    return;
}

var builder = WebApplication.CreateSlimBuilder();
// Request diagnostics include query strings, even for rejected requests.
builder.Logging.AddFilter("Microsoft.AspNetCore.Hosting.Diagnostics", LogLevel.Warning);
builder.Services.AddSingleton<DbDataSource>(_ => NpgsqlDataSource.Create(Database + "Username=mood_runtime"));
builder.Services.AddRegistration();
var app = builder.Build();
app.MapRegistration();
// Same-origin test fixture only. Browser sign-in from a separate origin belongs to A3.
app.MapGet("/", () => Results.Content("<script>window.fixture=true</script>", "text/html"));
await app.RunAsync("http://0.0.0.0:8080");
