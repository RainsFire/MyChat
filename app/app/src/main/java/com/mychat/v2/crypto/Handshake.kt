package com.mychat.v2.crypto

import org.json.JSONArray
import org.json.JSONObject
import java.security.KeyPair
import java.security.SecureRandom
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * SIGMA-I 三步握手的发起方（设计文档 3.4，与 agent/v2/handshake.js 的 HandshakeInitiator 一致）
 *
 *   App → Mac  hello      { versions, deviceId, eA, nA }
 *   Mac → App  hello_ack  { v, eM, nM, box: Enc(k_hs_m2a, sigM(TH2)) }
 *   App → Mac  hello_fin  { box: Enc(k_hs_a2m, sigA(TH3)) }
 *
 *   TH2 = SHA-256("mychat-hs-v2" ‖ LP(versions) ‖ LP(deviceId) ‖ LP(eA) ‖ LP(nA) ‖ LP(v) ‖ LP(eM) ‖ LP(nM))
 *   TH3 = SHA-256(TH2 ‖ box2)
 *   握手密钥 = HKDF(ss, nA‖nM, "mychat hs" ‖ TH2)，流量密钥 = HKDF(ss, nA‖nM, "mychat traffic" ‖ TH3)
 */
class HandshakeException(val reason: String, message: String = reason) : Exception(message)

/** 握手结果：FrameCipher 的输入 */
class SessionKeys(
    val a2m: ByteArray,
    val m2a: ByteArray,
    val connId: ByteArray,
    val th3: ByteArray,
    val deviceId: ByteArray,
    val version: Int,
)

class HandshakeInitiator(
    private val app: Signer,
    private val macPub: ByteArray,
    private val versions: IntArray = SUPPORTED_VERSIONS,
    private val eph: KeyPair = P256.generate(),
    private val nA: ByteArray = ByteArray(NONCE_LEN).also { SecureRandom().nextBytes(it) },
) {
    companion object {
        val SUPPORTED_VERSIONS = intArrayOf(2)
        const val NONCE_LEN = 32
        const val BOX_LEN = P256.SIG_LEN + 16

        fun deviceIdOf(appPub: ByteArray): ByteArray = P256.sha256(appPub).copyOf(16)

        fun transcript2(versions: IntArray, deviceId: ByteArray, eA: ByteArray, nA: ByteArray, v: Int, eM: ByteArray, nM: ByteArray) =
            P256.sha256(
                Wire.encode(
                    "mychat-hs-v2",
                    ByteArray(versions.size) { versions[it].toByte() }, deviceId, eA, nA, byteArrayOf(v.toByte()), eM, nM,
                ),
            )

        fun rejectContent(reason: String, nA: ByteArray) = Wire.encode("mychat-reject", reason, nA)

        private fun gcm(mode: Int, key: ByteArray, aad: ByteArray, data: ByteArray): ByteArray {
            val c = Cipher.getInstance("AES/GCM/NoPadding")
            c.init(mode, SecretKeySpec(key, "AES"), GCMParameterSpec(128, ByteArray(12))) // 每个握手密钥只用一次，IV 全零
            c.updateAAD(aad)
            return c.doFinal(data)
        }

        fun seal(key: ByteArray, aad: ByteArray, pt: ByteArray) = gcm(Cipher.ENCRYPT_MODE, key, aad, pt)

        fun open(key: ByteArray, aad: ByteArray, box: ByteArray): ByteArray {
            if (box.size != BOX_LEN) throw HandshakeException("malformed", "bad box length")
            return try {
                gcm(Cipher.DECRYPT_MODE, key, aad, box)
            } catch (e: AEADBadTagException) {
                throw HandshakeException("bad_sig", "box authentication failed")
            }
        }

        private class Pair64(val a2m: ByteArray, val m2a: ByteArray)

        private fun hkdf64(ss: ByteArray, salt: ByteArray, label: String, th: ByteArray): Pair64 {
            val out = P256.hkdf(ss, salt, label.toByteArray() + th, 64)
            return Pair64(out.copyOfRange(0, 32), out.copyOfRange(32, 64))
        }
    }

    val deviceId: ByteArray = deviceIdOf(app.publicRaw)
    private val ephRaw = P256.rawOf(eph.public)
    var state = "INIT"
        private set

    fun hello(): JSONObject {
        state = "AWAIT_ACK"
        return JSONObject()
            .put("type", "hello")
            .put("versions", JSONArray().apply { versions.forEach { put(it) } })
            .put("deviceId", Wire.b64(deviceId))
            .put("eA", Wire.b64(ephRaw))
            .put("nA", Wire.b64(nA))
    }

    /** 返回 hello_fin 与会话密钥；任何校验失败抛 [HandshakeException] */
    fun onAck(msg: JSONObject): Pair<JSONObject, SessionKeys> {
        if (state != "AWAIT_ACK") throw HandshakeException("state", "unexpected hello_ack in $state")
        state = "FAILED"
        val eM: ByteArray
        val nM: ByteArray
        val box2: ByteArray
        val v = msg.opt("v") as? Int ?: throw HandshakeException("malformed", "bad hello_ack")
        try {
            eM = Wire.unb64(msg.optString("eM"), P256.PUB_LEN)
            nM = Wire.unb64(msg.optString("nM"), NONCE_LEN)
            box2 = Wire.unb64(msg.optString("box"), BOX_LEN)
            P256.publicFromRaw(eM)
        } catch (e: IllegalArgumentException) {
            throw HandshakeException("malformed", "bad hello_ack")
        }
        if (v !in versions) throw HandshakeException("version", "unsupported version $v")

        val ss = P256.ecdh(eph.private, eM)
        val th2 = transcript2(versions, deviceId, ephRaw, nA, v, eM, nM)
        val salt = nA + nM
        val hs = hkdf64(ss, salt, "mychat hs", th2)
        val sigM = open(hs.m2a, th2, box2)
        if (!P256.verify(macPub, th2, sigM)) throw HandshakeException("bad_sig", "mac signature invalid")

        val th3 = P256.sha256(th2, box2)
        val box3 = seal(hs.a2m, th3, app.sign(th3))
        val traffic = hkdf64(ss, salt, "mychat traffic", th3)
        ss.fill(0)
        state = "DONE"
        return JSONObject().put("type", "hello_fin").put("box", Wire.b64(box3)) to
            SessionKeys(traffic.a2m, traffic.m2a, th3.copyOf(16), th3, deviceId, v)
    }

    /** 校验 hello_reject：只有 Mac 签名有效、且 nA 是本次的，才相信其中的原因（如 unpaired → 提示重新配对） */
    fun onReject(msg: JSONObject): Pair<Boolean, String> = try {
        val n = Wire.unb64(msg.optString("nA"), NONCE_LEN)
        val reason = msg.optString("reason")
        val ok = n.contentEquals(nA) && P256.verify(macPub, rejectContent(reason, n), Wire.unb64(msg.optString("sig"), P256.SIG_LEN))
        if (ok) true to reason else false to "unauthenticated"
    } catch (e: Exception) {
        false to "unauthenticated"
    }
}
