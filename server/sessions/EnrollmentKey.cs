using System.Diagnostics.CodeAnalysis;
using System.Security.Cryptography;

internal static class EnrollmentKey
{
    internal static bool Hex([NotNullWhen(true)] string? value, int length) =>
        value?.Length == length && value.All(char.IsAsciiHexDigitLower);

    // Callers check the fixed 65-byte uncompressed encoding before import.
    internal static ECDsa PublicKey(string hex)
    {
        var point = Convert.FromHexString(hex);
        return ECDsa.Create(new ECParameters
        {
            Curve = ECCurve.NamedCurves.nistP256,
            Q = new ECPoint { X = point[1..33], Y = point[33..] }
        });
    }

    internal static bool Verify(ECDsa key, byte[] body, byte[] signature) =>
        key.VerifyData(body, signature, HashAlgorithmName.SHA256,
            DSASignatureFormat.IeeeP1363FixedFieldConcatenation);
}
