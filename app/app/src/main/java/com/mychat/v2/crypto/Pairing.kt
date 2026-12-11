package com.mychat.v2.crypto

import org.json.JSONObject
import java.security.MessageDigest

/**
 * 手机端配对（设计文档 3.3，与 agent/v2/pairing.js 的 buildRequest / verifyResult 一致）
 *
 * 二维码：{ v: 2, pairId, k, macFp, relay }
 *   pair_request 用 K 做 HMAC，并用 App 身份私钥签名；
 *   pair_result 必须同时通过 K 的 HMAC 和 Mac 身份签名，且 SHA-256(macPub) == macFp。
 */
data class PairingQr(val pairId: ByteArray, val k: ByteArray, val macFp: ByteArray, val relay: String) {
    companion object {
        /** 解析扫码得到的 JSON；格式不合法抛 [IllegalArgumentException] */
        fun parse(text: String): PairingQr {
            val o = try {
                JSONObject(text)
            } catch (e: Exception) {
                throw IllegalArgumentException("not a MyChat QR code")
            }
            require(o.optInt("v", -1) == 2) { "unsupported QR version" }
            val relay = o.optString("relay")
            require(relay.startsWith("ws://") || relay.startsWith("wss://")) { "bad relay" }
            return PairingQr(
                Wire.unb64(o.optString("pairId"), 16),
                Wire.unb64(o.optString("k"), 32),
                Wire.unb64(o.optString("macFp"), 32),
                relay,
            )
        }
    }
}

sealed class PairOutcome {
    /** 配对成功：保存 macPub，之后握手用它验证 Mac */
    class Paired(val macPub: ByteArray) : PairOutcome()
    /** Mac 签名有效的拒绝（rejected / expired / locked …） */
    class Refused(val reason: String) : PairOutcome()
    /** 校验失败：可能是伪造或被篡改，按失败处理 */
    object Invalid : PairOutcome()
}

object Pairing {
    const val MAX_DEVICE_NAME = 64

    fun requestContent(pairId: ByteArray, macFp: ByteArray, appPub: ByteArray, deviceName: String) =
        Wire.encode("mychat-pair-v2", pairId, macFp, appPub, deviceName)

    fun resultContent(pairId: ByteArray, appPub: ByteArray, ok: Boolean, reason: String, macPub: ByteArray) =
        Wire.encode("mychat-pair-result", pairId, P256.sha256(appPub), byteArrayOf(if (ok) 1 else 0), reason, macPub)

    fun buildRequest(qr: PairingQr, app: Signer, deviceName: String): JSONObject {
        val name = deviceName.filter { it >= ' ' && it != '\u007f' }.take(MAX_DEVICE_NAME).ifEmpty { "Android" }
        val content = requestContent(qr.pairId, qr.macFp, app.publicRaw, name)
        return JSONObject()
            .put("type", "pair_request")
            .put("pairId", Wire.b64(qr.pairId))
            .put("appPub", Wire.b64(app.publicRaw))
            .put("deviceName", name)
            .put("mac", Wire.b64(P256.hmac(qr.k, content)))
            .put("sig", Wire.b64(app.sign(content)))
    }

    fun verifyResult(qr: PairingQr, appPub: ByteArray, msg: JSONObject): PairOutcome = try {
        check(msg.optString("type") == "pair_result")
        check(Wire.unb64(msg.optString("pairId"), 16).contentEquals(qr.pairId))
        val macPub = Wire.unb64(msg.optString("macPub"), P256.PUB_LEN)
        check(MessageDigest.isEqual(P256.sha256(macPub), qr.macFp))
        val ok = msg.opt("ok") == true
        val reason = msg.opt("reason") as? String ?: ""
        val content = resultContent(qr.pairId, appPub, ok, reason, macPub)
        check(MessageDigest.isEqual(Wire.unb64(msg.optString("mac"), 32), P256.hmac(qr.k, content)))
        check(P256.verify(macPub, content, Wire.unb64(msg.optString("sig"), P256.SIG_LEN)))
        if (ok) PairOutcome.Paired(macPub) else PairOutcome.Refused(reason)
    } catch (e: Exception) {
        PairOutcome.Invalid
    }
}
