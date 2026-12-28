// Only the fixture reads the migrated database. This process receives its public instance ID.
if (args is not [var origin, var id] || !Guid.TryParseExact(id, "D", out var instance) ||
    !Uri.TryCreate(origin, UriKind.Absolute, out var client) || client.Host != "127.0.0.1" ||
    client.Scheme is not ("https" or "http") || origin != $"{client.Scheme}://127.0.0.1:{client.Port}")
    throw new ArgumentException("Expected a loopback test client and an instance ID");

var builder = WebApplication.CreateSlimBuilder();
builder.Logging.ClearProviders();
builder.Services.AddCors();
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
    if (request.QueryString.HasValue || request.Headers.ContainsKey("Authorization") ||
        request.Headers.ContainsKey("Cookie") || request.Headers.ContainsKey("X-Account-Id"))
    {
        context.Response.StatusCode = StatusCodes.Status400BadRequest;
        return;
    }
    await next();
});
app.UseCors(policy => policy.WithOrigins(origin).WithMethods("GET"));
app.MapGet("/instance", () => Results.Text(instance.ToString("D")));
await app.RunAsync("http://0.0.0.0:8080");
