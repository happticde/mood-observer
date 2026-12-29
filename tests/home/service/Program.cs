using System.Data.Common;
using Npgsql;

if (args is not [var origin, var id, ..] || !Guid.TryParseExact(id, "D", out var instance) ||
    !Uri.TryCreate(origin, UriKind.Absolute, out var client) || client.Host != "127.0.0.1" ||
    origin != $"{client.Scheme}://127.0.0.1:{client.Port}" ||
    !(client.Scheme == "http" && args.Length == 2 ||
      client.Scheme == "https" && args is [_, _, "first" or "second"]))
    throw new ArgumentException("Expected a loopback test client and an instance ID");

// Plain HTTP device rehearsals retain just the public probe.
var enrollment = client.Scheme == "https";
var builder = WebApplication.CreateSlimBuilder();
builder.Logging.ClearProviders();
if (enrollment)
{
    builder.Services.AddSingleton<DbDataSource>(_ => NpgsqlDataSource.Create(new NpgsqlConnectionStringBuilder
    {
        Host = "127.0.0.1", Database = args[2], Username = "mood_runtime", MaxPoolSize = 1
    }.ConnectionString));
    builder.Services.AddRegistration();
    builder.AddBrowserSessions();
}
else builder.Services.AddCors();
var app = builder.Build();
app.Use(async (context, next) =>
{
    context.Response.Headers.CacheControl = "no-store";
    var request = context.Request;
    if (request.Headers.Origin != origin)
    {
        context.Response.StatusCode = StatusCodes.Status403Forbidden;
        return;
    }
    if (request.QueryString.HasValue || (request.Path == "/instance" && request.Headers.ContainsKey("Authorization")) ||
        request.Headers.ContainsKey("Cookie") || request.Headers.ContainsKey("X-Account-Id"))
    {
        context.Response.StatusCode = StatusCodes.Status400BadRequest;
        return;
    }
    if (request.Path != "/instance" && !(enrollment && EnrollmentRoute(request)))
    {
        context.Response.StatusCode = StatusCodes.Status404NotFound;
        return;
    }
    await next();
});
if (enrollment)
{
    app.UseBrowserSessions(origin);
    app.MapRegistration();
    app.MapPost("/comparison", new Comparison(instance).Exchange);
    app.MapPost("/qr", new QrPairing(instance).Exchange);
}
else app.UseCors(policy => policy.WithOrigins(origin).WithMethods("GET"));
app.MapGet("/instance", () => Results.Text(instance.ToString("D")));
await app.RunAsync("http://0.0.0.0:8080");

static bool EnrollmentRoute(HttpRequest request) => request.Path.Value switch
{
    "/session" => request.Method is "GET" or "OPTIONS",
    "/registration-scope" or "/register" or "/login" or "/enrollment" or "/comparison" or "/qr" or
    "/pairing-root" or "/pairing" or "/revision-challenge" or "/revocations" or
    "/relay" or "/sync" or "/revisions" or "/devices" =>
        request.Method is "POST" or "OPTIONS",
    _ => false
};
