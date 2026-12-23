using System.Data.Common;
using System.Text.Json.Serialization;
using System.Threading.RateLimiting;
using Microsoft.AspNetCore.Identity;

internal static class BrowserSessions
{
    public static void AddBrowserSessions(this WebApplicationBuilder builder)
    {
        // Hosting diagnostics can include rejected query strings.
        builder.Logging.AddFilter("Microsoft.AspNetCore.Hosting.Diagnostics", LogLevel.Warning);
        builder.Services.AddCors();
        builder.Services.AddRateLimiter(options =>
        {
            options.RejectionStatusCode = StatusCodes.Status429TooManyRequests;
            foreach (var policy in new[] { "login", "recovery", "history", "batches" })
                options.AddPolicy(policy, context => RateLimitPartition.GetFixedWindowLimiter(
                    (policy, context.Connection.RemoteIpAddress), _ => new FixedWindowRateLimiterOptions
                    {
                        PermitLimit = policy == "batches" ? 60 : 30, Window = TimeSpan.FromMinutes(1)
                    }));
        });
    }

    public static void UseBrowserSessions(this WebApplication app, string origin)
    {
        if (!Uri.TryCreate(origin, UriKind.Absolute, out var uri) || uri.Scheme != Uri.UriSchemeHttps ||
            uri.UserInfo.Length != 0 || origin != uri.GetLeftPart(UriPartial.Authority))
            throw new ArgumentException("Expected a single HTTPS client origin");

        // CORS controls response visibility. Reject other origins before dispatch as well.
        app.Use(async (context, next) =>
        {
            context.Response.Headers.CacheControl = "no-store";
            if (context.Request.Headers.Origin != origin)
            {
                context.Response.StatusCode = StatusCodes.Status403Forbidden;
                return;
            }
            await next();
        });
        app.UseCors(policy => policy.WithOrigins(origin).WithMethods("GET", "POST")
            .WithHeaders("Content-Type", "Authorization"));
        app.UseRateLimiter();
        app.Use(async (context, next) =>
        {
            if (context.Request.QueryString.HasValue || context.Request.Headers.ContainsKey("X-Account-Id"))
            {
                context.Response.StatusCode = StatusCodes.Status400BadRequest;
                return;
            }
            await next();
        });
        app.MapPost("/login", Login).RequireRateLimiting("login");
        app.MapPost("/reset-code", PasswordReset.Redeem).RequireRateLimiting("recovery");
        app.MapPost("/recovery-code", PasswordReset.Replace).RequireRateLimiting("recovery");
        app.MapPost("/reset-challenge", PasswordReset.Challenge).RequireRateLimiting("recovery");
        app.MapPost("/reset-device", PasswordReset.FromDevice).RequireRateLimiting("recovery");
        app.MapPost("/enrollment", FirstEnrollment.Activate);
        app.MapPost("/revision-challenge", DeviceChallenge.Issue);
        app.MapPost("/revisions", Revisions.Commit);
        app.MapPost("/sync", Revisions.Sync);
        app.MapPost("/relay", Relay.Exchange);
        app.MapPost("/pairing-root", Pairing.Root);
        app.MapPost("/pairing", Pairing.Exchange);
        app.MapPost("/devices", DeviceAccess.List);
        app.MapPost("/device-access", DeviceAccess.Change);
        app.MapPost("/revocations", Revocations.Exchange);
        app.MapPost("/recovery-state", ContentRecovery.Inspect).RequireRateLimiting("history");
        app.MapPost("/recovery-read", ContentRecovery.Read).RequireRateLimiting("batches");
        app.MapPost("/recovery-commit", ContentRecovery.Commit).RequireRateLimiting("history");
        app.MapGet("/session", async (HttpRequest request, DbDataSource database) =>
        {
            await using var connection = await database.OpenConnectionAsync(request.HttpContext.RequestAborted);
            return await Session.RunAsync(connection, request.Headers.Authorization.ToString(),
                accountId => Task.FromResult(Results.Ok(new { accountId })));
        });
        app.MapPost("/logout", (HttpRequest request, DbDataSource database, CancellationToken cancellation) =>
            Session.LogoutAsync(database, request.Headers.Authorization.ToString(), cancellation));
    }

    [JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
    private sealed record Credentials(string? Username, string? Password);

    private static Task<IResult> Login(Credentials credentials, HttpRequest request,
        DbDataSource database, UserManager<LocalAccount> users, CancellationToken cancellation)
    {
        if (credentials.Username is not { Length: > 0 and <= 256 } || credentials.Username.Contains('\0') ||
            credentials.Password is not { Length: > 0 and <= 1024 })
            return Task.FromResult(Results.BadRequest());
        return Session.LoginAsync(database, users, credentials.Username, credentials.Password,
            request.Headers.Authorization.ToString(), cancellation);
    }
}
