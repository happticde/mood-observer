using System.Security.Cryptography;
using System.Text.Json;
using static EnrollmentKey;

internal static class DeviceResolution
{
    private static string Digest<T>(T value) =>
        Convert.ToHexStringLower(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(value)));

    private static string[] Items(string list) => list == "" ? [] : list.Split(',');

    private static bool Canonical(string[] values, int length) =>
        values.All(value => Hex(value, length)) &&
        values.SequenceEqual(values.Distinct().Order(StringComparer.Ordinal));

    // The service has one serialized branch. Clients independently verify the
    // sibling signatures, ancestry and coverage of all locally observed tips.
    // The service must still preserve every exclusion it already committed.
    internal static bool Covers(string[] lists, Revocations.State state, string survivor,
        DeviceAccess.Membership? limited = null)
    {
        if (lists is not [not null, not null, not null]) return false;
        var tips = Items(lists[0]);
        var revoked = Items(lists[1]);
        var suspended = Items(lists[2]);
        if (tips.Length < 2 || !Canonical(tips, 64) || !Canonical(revoked, 32) || !Canonical(suspended, 32) ||
            revoked.Intersect(suspended).Any()) return false;
        var excluded = revoked.Concat(suspended).ToHashSet(StringComparer.Ordinal);
        if (excluded.Contains(survivor) ||
            limited?.Devices.Any(d => d.Full && !d.Revoked && excluded.Contains(d.Id)) == true) return false;
        for (var i = state.Changes.Length - 1; i >= 0; --i)
        {
            var change = state.Changes[i];
            if (change[2] == "resolve")
                return Items(change[12]).All(revoked.Contains) && Items(change[13]).All(excluded.Contains);
            if (!revoked.Contains(change[8])) return false;
        }
        return true;
    }

    internal static bool Authorized(string[] fields, string challenge, string proof,
        DeviceAccess.Membership membership, Revocations.State state)
    {
        var actor = membership.Devices.Find(d => d.Id == fields[9] && !d.Revoked && !d.Blocked);
        var parent = state.Changes.Length == 0 ? membership.Scope[4] : Digest(state.Changes[^1]);
        if (actor is null || fields is not ["mood-observer", "1", "resolve", ..] ||
            !fields.AsSpan(3, 5).SequenceEqual(membership.Scope) || fields[8] != Digest(state.Grants) ||
            fields[10] != parent || !Covers(fields[11..14], state, actor.Id, actor.Full ? null : membership) ||
            !DeviceAccess.Signed(actor.ApprovalKey, fields[..14], fields[14])) return false;
        string[] authorization = ["mood-observer", "1", "resolve-commit", Digest(fields), challenge];
        return DeviceAccess.Signed(actor.ApprovalKey, authorization, proof);
    }
}
