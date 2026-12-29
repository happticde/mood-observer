using System.Data.Common;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Mvc;
using static EnrollmentKey;

// The two test browsers exchange only public pairing messages. The short
// code locates an invitation. Each browser computes its own fingerprint.
internal sealed class Comparison(Guid instance)
{
    [JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
    internal sealed record Request(string? Kind, string? Code, string[]? Fields);

    private sealed record Entry(string[] Fields, long Expires);
    private readonly Dictionary<(Guid Account, string Kind, string Code), Entry> entries = new();

    [RequestSizeLimit(4096)]
    public async Task<IResult> Exchange(Request request, HttpRequest http, DbDataSource database,
        CancellationToken cancellation)
    {
        await using var connection = await database.OpenConnectionAsync(cancellation);
        return await Session.RunAsync(connection, http.Headers.Authorization.ToString(), async (account, session) =>
        {
            var (kind, code, submitted) = request;
            // A phone can cancel while the desktop is closed. Match the
            // entire saved request before retiring an offer on restart.
            if (kind == "retired" && Hex(code, 32) && submitted is { Length: 18 } &&
                submitted[2] == "pair-request" && submitted[3] == instance.ToString() &&
                submitted[4] == account.ToString() && submitted[8] == code)
            {
                var retired = await Current(connection, account, session, submitted, cancellation, retired: true);
                return Results.Ok(new { retired });
            }
            if (kind is not ("first-full" or "pair-request" or "pair-offer" or "pair-answer") ||
                !Hex(code, kind is "first-full" or "pair-request" ? 8 : 32)) return Results.BadRequest();

            var key = (account, kind, code);
            string[]? fields;
            lock (entries)
            {
                var now = Environment.TickCount64;
                foreach (var item in entries.Where(item => item.Value.Expires <= now).ToArray())
                    entries.Remove(item.Key);
                fields = submitted ?? entries.GetValueOrDefault(key)?.Fields;
            }
            if (fields is not ["mood-observer", "1", ..] ||
                fields.Length != (code.Length == 8 ? 18 : 14) || fields[2] != kind ||
                fields[3] != instance.ToString() || fields[4] != account.ToString() ||
                code.Length == 32 && fields[8] != code ||
                !await Current(connection, account, session, fields, cancellation)) return Results.BadRequest();

            lock (entries)
            {
                var now = Environment.TickCount64;
                if (entries.TryGetValue(key, out var saved))
                {
                    if (saved.Expires <= now || !saved.Fields.SequenceEqual(fields)) return Results.BadRequest();
                }
                else
                {
                    if (submitted is null || entries.Count >= 128 ||
                        entries.Keys.Count(k => k.Account == account) >= 16) return Results.BadRequest();
                    entries.Add(key, new Entry(fields, now + 600_000));
                }
            }
            return Results.Ok(new { fields });
        });
    }

    // Match the current enrollment and submitted request inside the same
    // account transaction on every read and retry, including after a block.
    internal static async Task<bool> Current(DbConnection connection, Guid account, byte[] session, string[] fields,
        CancellationToken cancellation, bool exclusive = false, bool retired = false)
    {
        if (!await DeviceAccess.Lock(connection, account, exclusive, cancellation)) return false;
        await using var read = connection.CreateCommand();
        read.CommandText = """
            SELECT root, receipt FROM mood.first_enrollments
            WHERE account_id = $1 AND mood.session_account($2) = account_id
            """;
        Session.Bind(read, account, session);
        await using var row = await read.ExecuteReaderAsync(cancellation);
        if (!await row.ReadAsync(cancellation)) return false;
        var root = JsonSerializer.Deserialize<string[]>((byte[])row[0]);
        var receipt = (byte[])row[1];
        await row.CloseAsync();
        if (!FirstEnrollment.ValidRoot(root, account) ||
            (await DeviceAccess.Check(connection, account, root[7], cancellation)).Unavailable) return false;
        if (fields[2] == "first-full")
        {
            if (!fields[..15].SequenceEqual(root) || !Hex(fields[15], 128) || !Hex(fields[16], 184) ||
                !Hex(fields[17], 128)) return false;
            byte[] body = [.. PairingProof.Encode(root), .. Convert.FromHexString(fields[15]),
                .. Convert.FromHexString(fields[16]), .. Convert.FromHexString(fields[17])];
            return SHA256.HashData(body).SequenceEqual(receipt);
        }

        if (!Hex(fields[8], 32) || (await DeviceAccess.Check(connection, account, fields[8], cancellation)).Unavailable ||
            await Pairing.Load(connection, account, session, fields[8], cancellation)
                is not { Abandoned: false } pairing) return false;
        if (retired) return pairing.Expired && pairing.Approval is null && fields.SequenceEqual(pairing.Request);
        if (pairing.Expired) return false;
        if (fields[2] == "pair-request") return fields.SequenceEqual(pairing.Request);
        var offer = fields[2] == "pair-offer";
        return fields.AsSpan(3, 6).SequenceEqual(pairing.Request.AsSpan(3, 6)) &&
            fields[9] == PairingProof.Digest(pairing.Request) && Hex(fields[10], 64) &&
            Hex(fields[11], offer ? 130 : 64) && Hex(fields[12], offer ? 96 : 64) &&
            DeviceAccess.Signed(offer ? root[9] : pairing.Request[10], fields[..^1], fields[^1]);
    }
}
