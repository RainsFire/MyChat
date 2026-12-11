package com.mychat.v2.crypto

import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.util.Base64

/**
 * v2 协议的二进制编码（与 agent/v2/wire.js 完全一致）
 *
 * 所有需要签名或计算 MAC 的内容都用"长度前缀拼接"：4 字节大端长度 + 数据。
 * 不依赖 JSON 序列化细节，保证 Node 与 Kotlin 两端计算结果一致。
 */
object Wire {
    private val B64_RE = Regex("^[A-Za-z0-9+/]*={0,2}$")

    fun lp(data: ByteArray): ByteArray =
        ByteBuffer.allocate(4 + data.size).putInt(data.size).put(data).array()

    /** 域分隔串（不带长度前缀）+ 各字段的长度前缀拼接。String 字段按 UTF-8 编码 */
    fun encode(label: String, vararg fields: Any): ByteArray {
        val out = ByteArrayOutputStream()
        out.write(label.toByteArray(Charsets.UTF_8))
        for (f in fields) {
            val bytes = when (f) {
                is ByteArray -> f
                is String -> f.toByteArray(Charsets.UTF_8)
                else -> throw IllegalArgumentException("unsupported field ${f::class}")
            }
            out.write(lp(bytes))
        }
        return out.toByteArray()
    }

    fun b64(data: ByteArray): String = Base64.getEncoder().encodeToString(data)

    /** 严格解码：格式错误或长度不符时抛 [IllegalArgumentException] */
    fun unb64(s: String?, expectedLen: Int? = null): ByteArray {
        require(s != null && B64_RE.matches(s)) { "invalid base64" }
        val buf = Base64.getDecoder().decode(s)
        require(expectedLen == null || buf.size == expectedLen) { "invalid length: expected $expectedLen, got ${buf.size}" }
        return buf
    }
}
