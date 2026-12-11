package com.mychat.v2.crypto

import java.math.BigInteger
import java.security.KeyFactory
import java.security.KeyPair
import java.security.KeyPairGenerator
import java.security.MessageDigest
import java.security.PrivateKey
import java.security.PublicKey
import java.security.Signature
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec
import java.security.spec.ECParameterSpec
import java.security.spec.ECPoint
import java.security.spec.ECPrivateKeySpec
import java.security.spec.ECPublicKeySpec
import javax.crypto.KeyAgreement
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

/**
 * P-256 / SHA-256 / HMAC / HKDF 工具（与 agent/v2/identity.js 一致）
 *
 * - 公钥：65 字节未压缩点（0x04 ‖ X ‖ Y）
 * - 签名：64 字节 r ‖ s（IEEE P1363），不是 DER
 * - 收到的公钥一律校验是否在曲线上（JCA 的 KeyFactory 不检查，无效曲线攻击）
 */
object P256 {
    const val PUB_LEN = 65
    const val SIG_LEN = 64

    private val P = BigInteger("ffffffff00000001000000000000000000000000ffffffffffffffffffffffff", 16)
    private val A = P.subtract(BigInteger.valueOf(3))
    private val B = BigInteger("5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604b", 16)
    private val N = BigInteger("ffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551", 16)

    val params: ECParameterSpec by lazy {
        val g = KeyPairGenerator.getInstance("EC")
        g.initialize(ECGenParameterSpec("secp256r1"))
        (g.generateKeyPair().public as ECPublicKey).params
    }

    fun generate(): KeyPair {
        val g = KeyPairGenerator.getInstance("EC")
        g.initialize(ECGenParameterSpec("secp256r1"))
        return g.generateKeyPair()
    }

    private fun fixed32(v: BigInteger): ByteArray {
        val b = v.toByteArray()
        return when {
            b.size == 32 -> b
            b.size > 32 -> b.copyOfRange(b.size - 32, b.size)
            else -> ByteArray(32 - b.size) + b
        }
    }

    fun rawOf(pub: PublicKey): ByteArray {
        val w = (pub as ECPublicKey).w
        return byteArrayOf(4) + fixed32(w.affineX) + fixed32(w.affineY)
    }

    /** 解析并校验 65 字节公钥。不在曲线上抛 [IllegalArgumentException] */
    fun publicFromRaw(raw: ByteArray): PublicKey {
        require(raw.size == PUB_LEN && raw[0] == 4.toByte()) { "bad public key" }
        val x = BigInteger(1, raw.copyOfRange(1, 33))
        val y = BigInteger(1, raw.copyOfRange(33, 65))
        require(x < P && y < P) { "bad public key" }
        val lhs = y.multiply(y).mod(P)
        val rhs = x.modPow(BigInteger.valueOf(3), P).add(A.multiply(x)).add(B).mod(P)
        require(lhs == rhs) { "point not on curve" }
        return KeyFactory.getInstance("EC").generatePublic(ECPublicKeySpec(ECPoint(x, y), params))
    }

    /** 仅测试向量使用：由私钥标量和已知公钥构造密钥对 */
    fun keyPairFromScalar(scalarHex: String, publicRaw: ByteArray): KeyPair {
        val priv = KeyFactory.getInstance("EC").generatePrivate(ECPrivateKeySpec(BigInteger(scalarHex, 16), params))
        return KeyPair(publicFromRaw(publicRaw), priv)
    }

    fun ecdh(priv: PrivateKey, peerRaw: ByteArray): ByteArray {
        val ka = KeyAgreement.getInstance("ECDH")
        ka.init(priv)
        ka.doPhase(publicFromRaw(peerRaw), true)
        return ka.generateSecret()
    }

    fun sha256(vararg parts: ByteArray): ByteArray {
        val md = MessageDigest.getInstance("SHA-256")
        parts.forEach { md.update(it) }
        return md.digest()
    }

    fun hmac(key: ByteArray, data: ByteArray): ByteArray {
        val m = Mac.getInstance("HmacSHA256")
        m.init(SecretKeySpec(key, "HmacSHA256"))
        return m.doFinal(data)
    }

    /** RFC 5869 HKDF-SHA256（Android 的 JCA 没有内置） */
    fun hkdf(ikm: ByteArray, salt: ByteArray, info: ByteArray, length: Int): ByteArray {
        val prk = hmac(if (salt.isEmpty()) ByteArray(32) else salt, ikm)
        val out = java.io.ByteArrayOutputStream()
        var t = ByteArray(0)
        var i = 1
        while (out.size() < length) {
            t = hmac(prk, t + info + byteArrayOf(i.toByte()))
            out.write(t)
            i++
        }
        return out.toByteArray().copyOf(length)
    }

    /** 软件私钥签名（临时用途与测试）；App 身份私钥用 [KeystoreSigner] */
    fun sign(priv: PrivateKey, data: ByteArray): ByteArray {
        val s = Signature.getInstance("SHA256withECDSA")
        s.initSign(priv)
        s.update(data)
        return derToP1363(s.sign())
    }

    fun verify(pubRaw: ByteArray, data: ByteArray, sig: ByteArray): Boolean = try {
        if (sig.size != SIG_LEN) {
            false
        } else {
            val r = BigInteger(1, sig.copyOfRange(0, 32))
            val s = BigInteger(1, sig.copyOfRange(32, 64))
            if (r.signum() == 0 || s.signum() == 0 || r >= N || s >= N) {
                false
            } else {
                val v = Signature.getInstance("SHA256withECDSA")
                v.initVerify(publicFromRaw(pubRaw))
                v.update(data)
                v.verify(p1363ToDer(sig))
            }
        }
    } catch (e: Exception) {
        false
    }

    // ---- DER <-> r‖s ----

    fun derToP1363(der: ByteArray): ByteArray {
        var i = 0
        require(der[i++] == 0x30.toByte()) { "bad DER" }
        var len = der[i++].toInt() and 0xff
        if (len and 0x80 != 0) i += len and 0x7f // 长格式（P-256 不会出现，仅防御）
        require(der[i++] == 0x02.toByte()) { "bad DER" }
        len = der[i++].toInt() and 0xff
        val r = BigInteger(1, der.copyOfRange(i, i + len)); i += len
        require(der[i++] == 0x02.toByte()) { "bad DER" }
        len = der[i++].toInt() and 0xff
        val s = BigInteger(1, der.copyOfRange(i, i + len))
        return fixed32(r) + fixed32(s)
    }

    fun p1363ToDer(sig: ByteArray): ByteArray {
        fun int(b: ByteArray): ByteArray {
            val v = BigInteger(1, b).toByteArray() // 自动带上前导 0（最高位为 1 时）
            return byteArrayOf(0x02, v.size.toByte()) + v
        }
        val body = int(sig.copyOfRange(0, 32)) + int(sig.copyOfRange(32, 64))
        return byteArrayOf(0x30, body.size.toByte()) + body
    }
}

/** App 身份：公钥 + 签名能力（私钥可以在 Android Keystore 里，不可导出） */
interface Signer {
    val publicRaw: ByteArray
    /** 返回 64 字节 r‖s */
    fun sign(data: ByteArray): ByteArray
}

class SoftwareSigner(private val keyPair: KeyPair) : Signer {
    override val publicRaw: ByteArray = P256.rawOf(keyPair.public)
    override fun sign(data: ByteArray): ByteArray = P256.sign(keyPair.private, data)
}
