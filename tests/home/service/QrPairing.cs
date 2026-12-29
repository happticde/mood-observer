using System.Data.Common;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Mvc;
using static EnrollmentKey;

// The phone can submit one signed request and collect its own approved
// configuration. It never receives an account session or history copies.
internal sealed class QrPairing(Guid instance)
{
    [JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
    internal sealed record Request(string? Kind, string? Code, string[]? Fields, string? Challenge, string? Proof,
        string? Phone);

    private sealed record Slot(Guid Account, byte[] Verifier, string[] Enrollment, DateTime Deadline)
    {
        internal byte[]? Phone { get; set; }
        internal bool Closed { get; set; }
        internal string[]? Applicant { get; set; }
        internal string[]? Offer { get; set; }
        internal string[]? Answer { get; set; }
        internal string? Challenge { get; set; }
        internal DateTime ChallengeUntil { get; set; }
    }

    // This disposable host has one pooled connection. Serialize changes to
    // the in-memory exchange through commit and retain only bounded replay
    // markers after cancellation, replacement or expiry.
    private readonly SemaphoreSlim gate = new(1);
    private readonly Dictionary<string, Slot> slots = new();
    private readonly HashSet<string> issued = new();
    private readonly HashSet<(Guid Account, string Target)> submitted = new();
    private static readonly TimeSpan DeliveryGrace = TimeSpan.FromMinutes(2);

    private static IResult Ok(object value) => Results.Ok(new { value });

    private void Remove(string key)
    {
        if (slots.Remove(key, out var slot)) CryptographicOperations.ZeroMemory(slot.Verifier);
    }

    // Drop the verifier even if nobody calls the fixture again. Issued
    // code digests cannot be reused, so this cannot remove a newer slot.
    private async Task Expire(string key, DateTime deadline)
    {
        var delay = deadline + DeliveryGrace - DateTime.UtcNow;
        if (delay > TimeSpan.Zero) await Task.Delay(delay);
        await gate.WaitAsync();
        try { Remove(key); }
        finally { gate.Release(); }
    }

    private static bool ValidShape(Request request)
    {
        var (kind, _, fields, challenge, proof, _) = request;
        if (fields?.Any(string.IsNullOrEmpty) == true) return false;
        bool Message(string type, int length) =>
            fields is ["mood-observer", "1", ..] && fields.Length == length && fields[2] == type;
        return kind switch
        {
            "open" => Message("first-full", 18) && challenge is null && Hex(proof, 128),
            "scan" => fields is [var digest] && Hex(digest, 64) && challenge is null && proof is null,
            "offer" => Message("pair-offer", 14) && challenge is null && proof is null,
            "respond" => Message("pair-answer", 14) && challenge is null && proof is null,
            "submit" or "replace" => Message("pair-request", 18) && Hex(challenge, 64) && Hex(proof, 128),
            "finish" => Message("pair-read", 9) && Hex(challenge, 64) && Hex(proof, 128),
            "leave" or "poll" or "compare" or "answer" or "challenge" or "ready" or "cancel" =>
                fields is null && challenge is null && proof is null,
            _ => false
        };
    }

    [RequestSizeLimit(4096)]
    public async Task<IResult> Exchange(Request request, HttpRequest http, DbDataSource database,
        CancellationToken cancellation)
    {
        if (!Hex(request.Code, 64) || !ValidShape(request)) return Results.BadRequest();
        var desktop = request.Kind is "open" or "poll" or "offer" or "answer" or "cancel";
        var authorization = http.Headers.Authorization.ToString();
        var presented = Session.Verifier(authorization);
        if (desktop && presented is null) return Results.Unauthorized();
        if (desktop ? request.Phone is not null : !Hex(request.Phone, 64) || http.Headers.ContainsKey("Authorization"))
            return Results.BadRequest();

        var key = Convert.ToHexString(SHA256.HashData(Encoding.ASCII.GetBytes(request.Code)));
        await gate.WaitAsync(cancellation);
        try
        {
            await using var connection = await database.OpenConnectionAsync(cancellation);
            if (request.Kind == "open")
                return await Open(connection, authorization, key, request, cancellation);
            if (!slots.TryGetValue(key, out var slot)) return Results.BadRequest();
            if (presented is not null && !CryptographicOperations.FixedTimeEquals(presented, slot.Verifier))
                return Results.Unauthorized();

            var next = slot with { };
            if (request.Phone is { } phone)
            {
                var fingerprint = SHA256.HashData(Encoding.ASCII.GetBytes(phone));
                if (slot.Phone is null ? request.Kind != "scan" :
                    !CryptographicOperations.FixedTimeEquals(fingerprint, slot.Phone)) return Results.BadRequest();
            }
            var result = await Session.RunAsync(connection, slot.Account, slot.Verifier,
                (_, _) => Apply(connection, next, request, cancellation));
            if (request.Kind == "cancel" && result is IStatusCodeHttpResult { StatusCode: 200 })
                Remove(key);
            else
            {
                if (slot.Applicant is null && next.Applicant is { } applicant)
                {
                    submitted.Add((next.Account, applicant[8]));
                    var signedDeadline = DateTimeOffset.FromUnixTimeMilliseconds(long.Parse(applicant[9])).UtcDateTime;
                    if (signedDeadline < next.Deadline)
                    {
                        next = next with { Deadline = signedDeadline };
                        _ = Expire(key, signedDeadline);
                    }
                }
                slots[key] = next;
            }
            return result;
        }
        finally
        {
            gate.Release();
        }
    }

    private async Task<IResult> Open(DbConnection connection, string authorization, string key, Request request,
        CancellationToken cancellation)
    {
        Slot? created = null;
        var result = await Session.RunAsync(connection, authorization, async (account, verifier) =>
        {
            var fields = request.Fields!;
            if (fields[3] != instance.ToString() || fields[4] != account.ToString() ||
                !await Comparison.Current(connection, account, verifier, fields, cancellation, exclusive: true) ||
                !DeviceAccess.Signed(fields[8],
                    ["mood-observer", "1", "qr-invite", PairingProof.Digest(fields[..15]), request.Code!],
                    request.Proof!)) return Results.BadRequest();

            if (slots.TryGetValue(key, out var current))
                return !current.Closed && current.Applicant is null && current.Deadline > DateTime.UtcNow &&
                    current.Account == account && current.Enrollment.SequenceEqual(fields) &&
                    CryptographicOperations.FixedTimeEquals(current.Verifier, verifier)
                    ? Ok(true) : Results.BadRequest();
            if (issued.Count >= 1024 || issued.Contains(key)) return Results.BadRequest();
            var previous = slots.Values.SingleOrDefault(slot => slot.Account == account);
            if (previous?.Applicant is { } applicant &&
                !await Retire(connection, account, applicant, cancellation) &&
                await Pairing.Load(connection, account, verifier, applicant[8], cancellation)
                    is { Approval: not null, Configuration: null, Abandoned: false })
                return Results.BadRequest();
            created = new Slot(account, verifier, fields, DateTime.UtcNow.AddMinutes(10));
            return Ok(true);
        });
        if (created is not null)
        {
            foreach (var old in slots.Where(item => item.Value.Account == created.Account).ToArray())
                Remove(old.Key);
            slots.Add(key, created);
            issued.Add(key);
            _ = Expire(key, created.Deadline);
        }
        return result;
    }

    private static async Task<bool> Retire(DbConnection connection, Guid account, string[] applicant,
        CancellationToken cancellation)
    {
        await using var retire = connection.CreateCommand();
        retire.CommandText = """
            UPDATE mood.pairings SET expires_at = clock_timestamp()
            WHERE account_id = $1 AND device_id = $2 AND request = $3
                AND NOT abandoned AND approval IS NULL
            """;
        Session.Bind(retire, account, applicant[8], PairingProof.Encode(applicant));
        return await retire.ExecuteNonQueryAsync(cancellation) == 1;
    }

    private static bool Approved(Slot slot, Pairing.State? state) =>
        state?.Approval is { } approval && slot.Answer is { } answer &&
        approval.AsSpan(9, 3).SequenceEqual(answer.AsSpan(9, 3)) &&
        approval[12] == answer[13] && approval[13] == answer[12];

    private async Task<IResult> Apply(DbConnection connection, Slot slot, Request request,
        CancellationToken cancellation)
    {
        var (account, verifier, enrollment, deadline) = slot;
        var write = request.Kind is not ("poll" or "compare" or "answer" or "ready");
        if (!await Comparison.Current(connection, account, verifier, enrollment, cancellation, write))
            return Results.BadRequest();

        if (slot.Closed)
        {
            if (deadline <= DateTime.UtcNow) return Results.BadRequest();
            return request.Kind switch
            {
                "poll" or "answer" => Ok(new[] { "declined" }),
                "cancel" or "leave" => Ok(true),
                _ => Results.BadRequest()
            };
        }

        Pairing.State? state = null;
        if (slot.Applicant is { } applicant)
        {
            state = await Pairing.Load(connection, account, verifier, applicant[8], cancellation);
            if (state is not { Abandoned: false } || !state.Request.SequenceEqual(applicant) ||
                (await DeviceAccess.Check(connection, account, applicant[8], cancellation)).Unavailable)
                return Results.BadRequest();
        }

        // A late reply can deliver a grant committed before expiry. It
        // cannot extend the window for claiming or approving an invitation.
        if (deadline <= DateTime.UtcNow || state?.Expired == true)
        {
            if (request.Kind is not ("ready" or "challenge" or "finish") ||
                deadline + DeliveryGrace <= DateTime.UtcNow || !Approved(slot, state))
                return Results.BadRequest();
        }

        // ValidShape requires the correct array and proof for each operation.
        var fields = request.Fields!;
        if (request.Kind is "submit" or "replace" or "finish")
        {
            if (request.Challenge != slot.Challenge || slot.ChallengeUntil <= DateTime.UtcNow)
                return Results.BadRequest();
            slot.Challenge = null;
            // A replacement proves possession of the old request on an
            // unclaimed invitation. Validate all signatures even after expiry.
            if (request.Kind == "replace" && state is not null) return Results.BadRequest();
            try
            {
                if (!PairingProof.Valid(enrollment[..15], fields, request.Challenge!, request.Proof!, state,
                    writerBlocked: false)) return Results.BadRequest();
            }
            catch (CryptographicException)
            {
                return Results.BadRequest();
            }
        }

        switch (request.Kind)
        {
            case "scan":
                if (state is not null || fields[0] != PairingProof.Digest(enrollment[..15])) return Results.BadRequest();
                slot.Phone ??= SHA256.HashData(Encoding.ASCII.GetBytes(request.Phone!));
                return Ok(enrollment);
            case "poll":
                return Ok(slot.Applicant ?? (slot.Phone is null ? Array.Empty<string>() : new[] { "scanned" }));
            case "challenge":
                slot.Challenge = Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(32));
                slot.ChallengeUntil = DateTime.UtcNow.AddMinutes(1);
                return Ok(slot.Challenge);
            case "replace":
                if ((await DeviceAccess.Check(connection, account, fields[8], cancellation)).Unavailable)
                    return Results.BadRequest();
                var previous = await Pairing.Load(connection, account, verifier, fields[8], cancellation);
                if (previous is null || previous is { Expired: true, Approval: null, Abandoned: false } &&
                    previous.Request.SequenceEqual(fields)) return Ok(true);
                return Results.BadRequest();
            case "submit":
                if (state is not null) return Ok(true); // Valid checked the exact signed request.
                var target = fields[8];
                if (submitted.Contains((account, target)) ||
                    (await DeviceAccess.Check(connection, account, target, cancellation)).Unavailable ||
                    await Pairing.Load(connection, account, verifier, target, cancellation) is not null ||
                    !await Pairing.Begin(connection, account, fields, cancellation, deadline))
                    return Results.BadRequest();
                slot.Applicant = fields;
                return Ok(true);
            case "offer":
            case "respond":
                if (state is null || fields[8] != state.Request[8] ||
                    !await Comparison.Current(connection, account, verifier, fields, cancellation))
                    return Results.BadRequest();
                if (request.Kind == "offer")
                {
                    if (slot.Offer is not null && !slot.Offer.SequenceEqual(fields)) return Results.BadRequest();
                    slot.Offer = fields;
                }
                else
                {
                    if (slot.Offer is null || fields[10] != PairingProof.Digest(slot.Offer) ||
                        fields[12] != slot.Offer[10] || slot.Answer is not null && !slot.Answer.SequenceEqual(fields))
                        return Results.BadRequest();
                    slot.Answer = fields;
                }
                return Ok(true);
            case "compare":
                return Ok(slot.Offer ?? Array.Empty<string>());
            case "answer":
                return Ok(slot.Answer ?? Array.Empty<string>());
            case "ready":
                return Ok(state?.Configuration is not null && Approved(slot, state));
            case "finish":
                if (state is not { Approval: { } approval, Configuration: { } config } ||
                    !Approved(slot, state)) return Results.BadRequest();
                var rows = new[] { state.Request, approval, config };
                return Ok(new { rows, state = await Revocations.Read(connection, account, cancellation) });
            case "leave":
            case "cancel":
                if (state is not null && !await Retire(connection, account, state.Request, cancellation))
                    return Results.BadRequest();
                if (request.Kind == "leave")
                {
                    // The desktop may still be waiting for either the request
                    // or its answer. Keep a receipt without pairing messages.
                    slot.Closed = true;
                    slot.Applicant = slot.Offer = slot.Answer = null;
                    slot.Challenge = null;
                    slot.ChallengeUntil = default;
                }
                return Ok(true);
            default:
                return Results.BadRequest();
        }
    }
}
