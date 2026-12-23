using System.Data.Common;
using System.Diagnostics.CodeAnalysis;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Identity;

internal static class Registration
{
    public static void AddRegistration(this IServiceCollection services)
    {
        services.ConfigureHttpJsonOptions(options =>
        {
            options.SerializerOptions.PropertyNameCaseInsensitive = false;
            options.SerializerOptions.AllowDuplicateProperties = false;
        });
        services.AddIdentityCore<LocalAccount>().AddUserStore<RegistrationStore>();
    }

    // Keep this the only account creation route. Mapping Identity's default
    // registration endpoint would expose a second contract without an invitation.
    public static void MapRegistration(this IEndpointRouteBuilder endpoints)
    {
        endpoints.MapPost("/registration-scope", Scope);
        endpoints.MapPost("/register", Register);
    }

    [JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
    private sealed record Invitation(string? Code);

    private static bool IsHex([NotNullWhen(true)] string? text) =>
        text is { Length: 64 } && text.All(char.IsAsciiHexDigitLower);

    private static async Task<IResult> Scope(Invitation invitation, DbDataSource database, CancellationToken cancellation)
    {
        if (!IsHex(invitation.Code)) return Results.BadRequest();
        var digest = SHA256.HashData(Encoding.UTF8.GetBytes(invitation.Code));
        if (await RegistrationStore.ScopeAsync(database, digest, cancellation) is not { } scope)
            return Results.BadRequest();
        return Results.Ok(new { scope.InstanceId, scope.AccountId });
    }

    [JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
    private sealed class Request
    {
        public string? Username { get; init; }
        public string? Password { get; init; }
        public string? Code { get; init; }
        public string? Commitment { get; init; }
        public string? Verifier { get; init; }
    }

    private static async Task<IResult> Register(Request request, UserManager<LocalAccount> users,
        DbDataSource database, CancellationToken cancellation)
    {
        if (!IsHex(request.Code) || !IsHex(request.Commitment) || !IsHex(request.Verifier) ||
            request.Username is not { Length: > 0 and <= 256 } || request.Username.Contains('\0') ||
            request.Username.Contains(request.Code, StringComparison.OrdinalIgnoreCase) ||
            request.Password is not { Length: > 0 and <= 1024 })
            return Results.BadRequest();

        var digest = SHA256.HashData(Encoding.UTF8.GetBytes(request.Code));
        if (await RegistrationStore.ScopeAsync(database, digest, cancellation) is not { } scope)
            return Results.BadRequest();

        var user = new LocalAccount
        {
            Id = scope.AccountId, UserName = request.Username, InvitationHash = digest,
            Commitment = Convert.FromHexString(request.Commitment),
            RecoveryVerifier = Convert.FromHexString(request.Verifier)
        };
        var result = await users.CreateAsync(user, request.Password);
        return result.Succeeded ? Results.StatusCode(StatusCodes.Status201Created) : Results.BadRequest();
    }
}
