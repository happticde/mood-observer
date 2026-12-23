/* Synthetic HPKE peer. Only public points and encrypted keys leave the process. */
#include <stdio.h>
#include <openssl/crypto.h>
#include <openssl/err.h>
#include <openssl/evp.h>
#include <openssl/hpke.h>

static const OSSL_HPKE_SUITE suite = {
    OSSL_HPKE_KEM_ID_P256, OSSL_HPKE_KDF_ID_HKDF_SHA256, OSSL_HPKE_AEAD_ID_AES_GCM_128
};
static const unsigned char info[] = "mood/1/copy";

static int decode(unsigned char *out, size_t length, const char *hex)
{
    size_t written;
    return OPENSSL_hexstr2buf_ex(out, length, &written, hex, 0) == 1 && written == length;
}

/* RFC 9180 A.3.1 and A.3.1.1. Use the published receiver seed only here. */
static int check_vector(void)
{
    static const unsigned char context[] = "Ode on a Grecian Urn";
    static const unsigned char expected[] = "Beauty is truth, truth beauty";
    unsigned char seed[32], point[65], enc[65], ciphertext[45], clear[sizeof(ciphertext)];
    size_t point_len = sizeof(point);
    EVP_PKEY *recipient = NULL;
    OSSL_HPKE_CTX *receiver = NULL;
    int ok = 0;

    if (!decode(seed, sizeof(seed), "668b37171f1072f3cf12ea8a236a45df23fc13b82af3609ad1e354f6ef817550")
        || !decode(enc, sizeof(enc),
            "04a92719c6195d5085104f469a8b9814d5838ff72b60501e2c4466e5e67b325ac9"
            "8536d7b61a1af4b78e5b7f951c0900be863c403ce65c9bfcb9382657222d18c4")
        || !decode(ciphertext, sizeof(ciphertext),
            "5ad590bb8baa577f8619db35a36311226a896e7342a6d836d8b7bcd2f20b6c7f9076ac232e3ab2523f39513434")
        || OSSL_HPKE_keygen(suite, point, &point_len, &recipient, seed, sizeof(seed), NULL, NULL) != 1)
        goto done;

    /* A fresh sequence-zero context must accept only the original associated data. */
    static const unsigned char bindings[][8] = { "Count-1", "Count-0" };
    for (int trial = 0; trial < 2; ++trial) {
        receiver = OSSL_HPKE_CTX_new(OSSL_HPKE_MODE_BASE, suite, OSSL_HPKE_ROLE_RECEIVER, NULL, NULL);
        if (!receiver || OSSL_HPKE_decap(receiver, enc, sizeof(enc), recipient, context, sizeof(context)-1) != 1)
            goto done;
        size_t length = sizeof(clear);
        int opened = OSSL_HPKE_open(receiver, clear, &length, bindings[trial], sizeof(bindings[trial])-1,
                                    ciphertext, sizeof(ciphertext));
        if (opened != trial || (opened && (length != sizeof(expected)-1 || CRYPTO_memcmp(clear, expected, length))))
            goto done;
        OSSL_HPKE_CTX_free(receiver);
        receiver = NULL;
        ERR_clear_error();
    }
    ok = 1;
done:
    OSSL_HPKE_CTX_free(receiver);
    EVP_PKEY_free(recipient);
    return ok;
}

static size_t read_hex(unsigned char *out, size_t capacity)
{
    size_t n = 0;
    int c;
    while ((c = getchar()) != '\n') {
        if (c == EOF || n == capacity)
            return 0;
        int high = OPENSSL_hexchar2int(c);
        int low = OPENSSL_hexchar2int(getchar());
        if (high < 0 || low < 0)
            return 0;
        out[n++] = (unsigned char)((high << 4) | low);
    }
    return n;
}

static int write_hex(const unsigned char *data, size_t length)
{
    for (size_t i = 0; i < length; ++i)
        if (printf("%02x", (unsigned)data[i]) < 0)
            return 0;
    return putchar('\n') != EOF && fflush(stdout) == 0;
}

static int exchange(EVP_PKEY *private_key)
{
    OSSL_HPKE_CTX *receiver = NULL, *sender = NULL;
    unsigned char point[65], enc[65], wrapped[48], key[32], aad[512];
    size_t point_len = sizeof(point), enc_len = sizeof(enc), wrapped_len = sizeof(wrapped);
    int status = 1;

    size_t aad_len = read_hex(aad, sizeof(aad));
    if (!aad_len || read_hex(enc, sizeof(enc)) != sizeof(enc) || enc[0] != 4
        || read_hex(wrapped, sizeof(wrapped)) != sizeof(wrapped)
        || read_hex(point, sizeof(point)) != sizeof(point) || point[0] != 4)
        goto done;

    /* Each trial starts at sequence zero. The first must reject a changed binding. */
    for (int trial = 0; trial < 2; ++trial) {
        receiver = OSSL_HPKE_CTX_new(OSSL_HPKE_MODE_BASE, suite, OSSL_HPKE_ROLE_RECEIVER, NULL, NULL);
        if (!receiver || OSSL_HPKE_decap(receiver, enc, enc_len, private_key, info, sizeof(info)-1) != 1)
            goto done;
        size_t key_len = sizeof(key);
        aad[0] ^= 1;
        int opened = OSSL_HPKE_open(receiver, key, &key_len, aad, aad_len, wrapped, wrapped_len);
        if (opened != trial || (opened && key_len != sizeof(key)))
            goto done;
        OSSL_HPKE_CTX_free(receiver);
        receiver = NULL;
        ERR_clear_error();
    }

    aad_len = read_hex(aad, sizeof(aad));
    sender = OSSL_HPKE_CTX_new(OSSL_HPKE_MODE_BASE, suite, OSSL_HPKE_ROLE_SENDER, NULL, NULL);
    if (!aad_len || !sender || OSSL_HPKE_encap(sender, enc, &enc_len, point, point_len, info, sizeof(info)-1) != 1
        || OSSL_HPKE_seal(sender, wrapped, &wrapped_len, aad, aad_len, key, sizeof(key)) != 1
        || enc_len != sizeof(enc) || wrapped_len != sizeof(wrapped)
        || !write_hex(enc, enc_len) || !write_hex(wrapped, wrapped_len))
        goto done;
    status = 0;

done:
    OPENSSL_cleanse(key, sizeof(key));
    OSSL_HPKE_CTX_free(receiver);
    OSSL_HPKE_CTX_free(sender);
    return status;
}

int main(void)
{
    if (!check_vector()) {
        fputs("RFC 9180 A.3.1 sequence zero failed\n", stderr);
        return 1;
    }
    EVP_PKEY *private_key = NULL;
    unsigned char point[65];
    size_t length = sizeof(point);
    int status = 1;
    if (OSSL_HPKE_keygen(suite, point, &length, &private_key, NULL, 0, NULL, NULL) == 1
        && length == sizeof(point) && write_hex(point, length)) {
        int c;
        while ((c = getchar()) != EOF) {
            if (ungetc(c, stdin) == EOF || exchange(private_key) != 0)
                goto done;
        }
        status = ferror(stdin) ? 1 : 0;
    }
done:
    EVP_PKEY_free(private_key);
    return status;
}
