using System.Security.Cryptography;
using System.Text.Json;
using static EnrollmentKey;

// Each digest covers the complete signed array. The operation determines the
// required service key, including on reads and exact retries.
internal static class PairingProof
{
    internal static byte[] Encode(string[] fields) => JsonSerializer.SerializeToUtf8Bytes(fields);
    internal static string Digest(string[] fields) => Convert.ToHexStringLower(SHA256.HashData(Encode(fields)));

    private static bool Signed(string point, string[] body, string signature)
    {
        if (!Hex(signature, 128)) return false;
        using var key = PublicKey(point);
        return Verify(key, Encode(body), Convert.FromHexString(signature));
    }

    private static bool FreshPoint(string point, string[] root, string[]? previous = null)
    {
        if (!Hex(point, 130) || !point.StartsWith("04", StringComparison.Ordinal) ||
            root.Contains(point) || previous?.Contains(point) == true) return false;
        using var key = PublicKey(point);
        return true;
    }

    private static bool ValidKeys(string[] fields, string[] root)
    {
        if (fields.Length != 18 || fields[9].Length != 13 || !fields[9].All(char.IsAsciiDigit) ||
            !Hex(fields[14], 64) || fields[10..14].Distinct().Count() != 4 ||
            !fields[10..14].All(point => FreshPoint(point, root))) return false;

        string[] roles = ["service", "record", "approval"];
        for (var i = 0; i < roles.Length; i++)
            if (!Signed(fields[10 + i], [.. fields[..15], roles[i]], fields[15 + i])) return false;
        return true;
    }

    internal static bool Valid(string[] root, string[] fields, string challenge, string proof,
        Pairing.State? state, bool writerBlocked)
    {
        if (fields.Length < 9 || fields[0] != "mood-observer" || fields[1] != "1" || fields.Any(f => f is null) ||
            !fields.AsSpan(3, 4).SequenceEqual(root.AsSpan(3, 4)) || fields[7] != Digest(root) ||
            !Hex(fields[8], 32) || fields[8] == root[7]) return false;

        string[] Prefix(string purpose) => ["mood-observer", "1", purpose, .. fields[3..9]];
        string[] authorization = [.. Prefix("pair-service"), challenge, Digest(fields)];
        // Recovery and recipient service keys remain independent of the first writer.
        bool Service(string point) => (!writerBlocked || point != root[8]) && Signed(point, authorization, proof);
        bool Signature(string point) => Signed(point, fields[..^1], fields[^1]);
        var action = fields[2];
        if (action == "pair-request")
        {
            if (state is null) return ValidKeys(fields, root) && Service(fields[10]);
            return state.Request.SequenceEqual(fields) && state is not { Expired: true, Approval: null }
                && Service(state.Request[10]);
        }

        if (state is null || fields[8] != state.Request[8]) return false;
        var request = state.Request;
        if (action == "pair-inspect") return fields.Length == 9 && Service(root[8]);
        if (action == "pair-read") return fields.Length == 9 && Service(request[10]);
        if (action == "pair-approve")
        {
            if (fields.Length != 15) return false;
            string[] answer = [.. Prefix("pair-answer"), .. fields[9..12], fields[13]];
            return fields[9] == Digest(request) && Hex(fields[10], 64) &&
                Hex(fields[11], 64) && Hex(fields[13], 64) && Signed(request[10], answer, fields[12]) &&
                Signature(root[10]) && Service(root[8]);
        }

        if (state.Approval is not { } approval) return false;
        var grant = Digest(approval);
        if (action == "pair-config")
            return fields.Length == 15 && fields[9] == grant && FreshPoint(fields[10], root, request) &&
                Hex(fields[11], 96) && Hex(fields[12], 24) && fields[13].Length is >= 34 and <= 32768 &&
                fields[13].Length % 2 == 0 && fields[13].All(char.IsAsciiHexDigitLower) &&
                Digest(fields[10..14]) == approval[13] && Signature(root[9]) && Service(root[8]);

        if (state.Configuration is null) return false;
        switch (action)
        {
            case "pair-source":
                return fields.Length == 10 && Hex(fields[9], 32) && Service(root[8]);
            case "pair-authored":
                return state.FullGrant is null && fields.Length == 10 &&
                    (fields[9] == "" || Hex(fields[9], 32)) && Service(request[10]);
            case "pair-receipt":
                return fields.Length == 10 && Hex(fields[9], 32) && Service(request[10]);
            case "pair-record":
                return fields.Length == 10 && Hex(fields[9], 64) && Service(request[10]);
            case "pair-copy":
                if (fields.Length != 15 || fields[9] != Digest(state.FullGrant ?? approval) ||
                    !Hex(fields[10], 64) || fields[11] != request[13] || !FreshPoint(fields[12], root, request) ||
                    !Hex(fields[13], 96)) return false;
                return Signature(root[9]) && Service(root[8]) ||
                    state.FullGrant?[2] == "pair-recover-full" && state.Reauthenticated &&
                    Signature(root[12]) && Service(root[12]);
            case "pair-full-request":
                return fields.Length == 12 && fields[9] == grant && Hex(fields[10], 64) &&
                    Signature(request[12]) && Service(request[10]);
            case "pair-peer-full":
            case "pair-recover-full":
                if (fields.Length != 12 || fields[9] != grant || state.FullRequest is null ||
                    fields[10] != Digest(state.FullRequest)) return false;
                return action == "pair-peer-full"
                    ? Signature(root[10]) && Service(root[8])
                    : state.Reauthenticated && Signature(root[12]) && Service(root[12]);
            default:
                return false;
        }
    }
}
