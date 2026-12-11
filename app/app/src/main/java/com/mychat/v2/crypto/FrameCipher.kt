package com.mychat.v2.crypto

import java.nio.ByteBuffer
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * 加密帧（设计文档 3.5，与 agent/v2/frame-cipher.js 一致），App 端
 *
 *   payload = base64(nonce ‖ ciphertext ‖ tag)
 *   nonce   = 方向标记(4 字节) ‖ 计数器(8 字节大端，从 0 开始)
 *   AAD     = 方向标记 ‖ connId
 *
 * 接收方要求计数器严格逐个递增；任何 [FrameException] 都必须断开连接、重新握手。
 */
class FrameException(val reason: String) : Exception("frame error: $reason")

class FrameCipher(keys: SessionKeys) {
    companion object {
        val DIR_A2M = byteArrayOf('A'.code.toByte(), '2'.code.toByte(), 'M'.code.toByte(), 0)
        val DIR_M2A = byteArrayOf('M'.code.toByte(), '2'.code.toByte(), 'A'.code.toByte(), 0)
        const val COUNTER_LIMIT = 1L shl 32
    }

    private val sendKey = SecretKeySpec(keys.a2m, "AES")
    private val recvKey = SecretKeySpec(keys.m2a, "AES")
    private val connId = keys.connId
    var sendCounter = 0L
        private set
    var recvCounter = 0L
        private set

    /** 加密内层消息的 JSON 文本 */
    @Synchronized
    fun encrypt(json: String): String {
        if (sendCounter >= COUNTER_LIMIT) throw FrameException("rekey")
        val nonce = ByteBuffer.allocate(12).put(DIR_A2M).putLong(sendCounter).array()
        sendCounter++
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(Cipher.ENCRYPT_MODE, sendKey, GCMParameterSpec(128, nonce))
        c.updateAAD(DIR_A2M + connId)
        return Wire.b64(nonce + c.doFinal(json.toByteArray(Charsets.UTF_8)))
    }

    /** 解密为 JSON 文本 */
    @Synchronized
    fun decrypt(payload: String?): String {
        val buf = try {
            Wire.unb64(payload)
        } catch (e: IllegalArgumentException) {
            throw FrameException("format")
        }
        if (buf.size < 12 + 16) throw FrameException("format")
        val nonce = buf.copyOfRange(0, 12)
        if (!nonce.copyOfRange(0, 4).contentEquals(DIR_M2A)) throw FrameException("direction")
        if (ByteBuffer.wrap(nonce, 4, 8).long != recvCounter) throw FrameException("counter")
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(Cipher.DECRYPT_MODE, recvKey, GCMParameterSpec(128, nonce))
        c.updateAAD(DIR_M2A + connId)
        val pt = try {
            c.doFinal(buf, 12, buf.size - 12)
        } catch (e: AEADBadTagException) {
            throw FrameException("auth")
        }
        recvCounter++
        return String(pt, Charsets.UTF_8)
    }
}
