using System.Data.Common;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Identity;

internal static class Registration
{
    public static void AddRegistration(this IServiceCollection services) =>
        services.AddIdentityCore<LocalAccount>().AddUserStore<RegistrationStore>();

    // Keep this the only account creation route. Mapping Identity's default
    // registration endpoint would expose a second contract without an invitation.
    public static void MapRegistration(this IEndpointRouteBuilder endpoints) =>
        endpoints.MapPost("/register", Register);

    [JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
    private sealed class Request
    {
        public string? Username { get; init; }
        public string? Password { get; init; }
        public string? Code { get; init; }
    }

    private static async Task<IResult> Register(Request request, UserManager<LocalAccount> users,
        DbDataSource database, CancellationToken cancellation)
    {
        if (request.Code is not { Length: 64 } || !request.Code.All(char.IsAsciiHexDigit) ||
            request.Username is not { Length: > 0 and <= 256 } ||
            request.Username.Contains(request.Code, StringComparison.OrdinalIgnoreCase) ||
            request.Password is not { Length: > 0 and <= 1024 })
            return Results.BadRequest();

        var digest = SHA256.HashData(Encoding.UTF8.GetBytes(request.Code));
        if (!await RegistrationStore.PendingAsync(database, digest, cancellation))
            return Results.BadRequest();

        var user = new LocalAccount { Id = Guid.NewGuid(), UserName = request.Username, InvitationHash = digest };
        var result = await users.CreateAsync(user, request.Password);
        return result.Succeeded ? Results.StatusCode(StatusCodes.Status201Created) : Results.BadRequest();
    }
}
