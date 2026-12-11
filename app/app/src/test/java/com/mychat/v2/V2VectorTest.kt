package com.mychat.v2

import com.mychat.v2.crypto.FrameCipher
import com.mychat.v2.crypto.FrameException
import com.mychat.v2.crypto.HandshakeException
import com.mychat.v2.crypto.HandshakeInitiator
import com.mychat.v2.crypto.P256
import com.mychat.v2.crypto.PairOutcome
import com.mychat.v2.crypto.Pairing
import com.mychat.v2.crypto.PairingQr
import com.mychat.v2.crypto.SoftwareSigner
import com.mychat.v2.crypto.Wire
import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.io.File

/**
 * HS-10：Kotlin 与 Node 读同一份测试向量（test/vectors/handshake-v2.json，由 agent/test/gen-vectors.js 生成），
 * 配对、握手、密钥派生、加密帧必须完全一致。签名带随机性：验证对方签名，复算其余所有确定性的值。
 */
class V2VectorTest {
    private val v: JSONObject = run {
        var dir: File? = File("").absoluteFile
        while (dir != null && !File(dir, "test/vectors/handshake-v2.json").exists()) dir = dir.parentFile
        JSONObject(File(dir ?: error("找不到测试向量"), "test/vectors/handshake-v2.json").readText())
    }
    private val keys = v.getJSONObject("keys")
    private val hs = v.getJSONObject("handshake")

    private fun kp(name: String) = keys.getJSONObject(name).let {
        P256.keyPairFromScalar(it.getString("scalar"), Wire.unb64(it.getString("publicRaw")))
    }
    private fun b(o: JSONObject, k: String) = Wire.unb64(o.getString(k))

    private val app = SoftwareSigner(kp("appIdentity"))
    private val macPub = b(keys.getJSONObject("macIdentity"), "publicRaw")
    private val qr = PairingQr.parse(v.getJSONObject("pairing").getJSONObject("qr").toString())

    private fun initiator() = HandshakeInitiator(app, macPub, eph = kp("appEphemeral"), nA = b(hs.getJSONObject("hello"), "nA"))

    @Test
    fun keys_publicRawFingerprintDeviceId() {
        assertArrayEquals(b(keys.getJSONObject("appIdentity"), "publicRaw"), app.publicRaw)
        assertArrayEquals(b(keys.getJSONObject("macIdentity"), "fingerprint"), P256.sha256(macPub))
        assertArrayEquals(b(keys.getJSONObject("appIdentity"), "deviceId"), HandshakeInitiator.deviceIdOf(app.publicRaw))
    }

    @Test
    fun pairing_requestMacMatchesAndSignatureVerifies() {
        val expected = v.getJSONObject("pairing").getJSONObject("request")
        val req = Pairing.buildRequest(qr, app, "vector-device")
        for (k in listOf("type", "pairId", "appPub", "deviceName", "mac")) assertEquals(k, expected.getString(k), req.getString(k))
        val content = Pairing.requestContent(qr.pairId, qr.macFp, app.publicRaw, "vector-device")
        assertTrue("本端签名", P256.verify(app.publicRaw, content, b(req, "sig")))
        assertTrue("Node 生成的签名", P256.verify(app.publicRaw, content, b(expected, "sig")))
    }

    @Test
    fun pairing_verifyResult() {
        val p = v.getJSONObject("pairing")
        val ok = Pairing.verifyResult(qr, app.publicRaw, p.getJSONObject("resultOk"))
        assertTrue(ok is PairOutcome.Paired)
        assertArrayEquals(macPub, (ok as PairOutcome.Paired).macPub)
        val refused = Pairing.verifyResult(qr, app.publicRaw, p.getJSONObject("resultRejected"))
        assertEquals("rejected", (refused as PairOutcome.Refused).reason)
        // 篡改：把拒绝改成成功 → HMAC 和签名都对不上
        val forged = JSONObject(p.getJSONObject("resultRejected").toString()).put("ok", true).put("reason", "")
        assertTrue(Pairing.verifyResult(qr, app.publicRaw, forged) is PairOutcome.Invalid)
        // 别的 App 公钥
        assertTrue(Pairing.verifyResult(qr, macPub, p.getJSONObject("resultOk")) is PairOutcome.Invalid)
    }

    @Test
    fun qr_rejectsBadInput() {
        for (bad in listOf("hello", """{"v":1}""", """{"v":2,"pairId":"x","k":"","macFp":"","relay":"ws://a"}""")) {
            try {
                PairingQr.parse(bad)
                fail(bad)
            } catch (e: IllegalArgumentException) { /* ok */ }
        }
    }

    @Test
    fun handshake_helloMatchesVector() {
        val hello = initiator().hello()
        val expected = hs.getJSONObject("hello")
        for (k in listOf("type", "deviceId", "eA", "nA")) assertEquals(k, expected.getString(k), hello.getString(k))
        assertEquals(expected.getJSONArray("versions").toString(), hello.getJSONArray("versions").toString())
    }

    @Test
    fun handshake_ackDerivesSameKeysAndFinVerifies() {
        val init = initiator()
        init.hello()
        val (fin, k) = init.onAck(hs.getJSONObject("helloAck"))
        assertArrayEquals(b(hs, "th3"), k.th3)
        assertArrayEquals(b(hs, "connId"), k.connId)
        assertArrayEquals(b(hs, "trafficA2M"), k.a2m)
        assertArrayEquals(b(hs, "trafficM2A"), k.m2a)
        assertEquals(2, k.version)
        // hello_fin：用复算出的握手密钥打开，签名必须能用 App 公钥验证（Node 生成的 box 同样）
        val th2 = HandshakeInitiator.transcript2(intArrayOf(2), init.deviceId, b(hs.getJSONObject("hello"), "eA"), b(hs.getJSONObject("hello"), "nA"), 2,
            b(hs.getJSONObject("helloAck"), "eM"), b(hs.getJSONObject("helloAck"), "nM"))
        val ss = P256.ecdh(kp("macEphemeral").private, b(hs.getJSONObject("hello"), "eA"))
        val hsA2m = P256.hkdf(ss, b(hs.getJSONObject("hello"), "nA") + b(hs.getJSONObject("helloAck"), "nM"), "mychat hs".toByteArray() + th2, 64).copyOf(32)
        for (box in listOf(b(fin, "box"), b(hs.getJSONObject("helloFin"), "box"))) {
            val sig = HandshakeInitiator.open(hsA2m, k.th3, box)
            assertTrue(P256.verify(app.publicRaw, k.th3, sig))
        }
    }

    @Test
    fun handshake_tamperedAckRejected() {
        val ack = hs.getJSONObject("helloAck")
        // box 翻转一个比特
        val box = b(ack, "box").also { it[0] = (it[0].toInt() xor 1).toByte() }
        expectHs("bad_sig") { initiator().apply { hello() }.onAck(JSONObject(ack.toString()).put("box", Wire.b64(box))) }
        // 换成别的 Mac 公钥（冒充）
        expectHs("bad_sig") { HandshakeInitiator(app, app.publicRaw, eph = kp("appEphemeral"), nA = b(hs.getJSONObject("hello"), "nA")).apply { hello() }.onAck(ack) }
        // 不支持的版本
        expectHs("version") { initiator().apply { hello() }.onAck(JSONObject(ack.toString()).put("v", 3)) }
        // 不在曲线上的临时公钥（无效曲线攻击）
        val badPoint = b(ack, "eM").also { it[64] = (it[64].toInt() xor 1).toByte() }
        expectHs("malformed") { initiator().apply { hello() }.onAck(JSONObject(ack.toString()).put("eM", Wire.b64(badPoint))) }
        // 没有先发 hello
        expectHs("state") { initiator().onAck(ack) }
    }

    @Test
    fun handshake_rejectAuthenticated() {
        val init = initiator().apply { hello() }
        val rej = hs.getJSONObject("helloReject")
        assertEquals(true to "unpaired", init.onReject(rej))
        // 篡改原因
        assertEquals(false to "unauthenticated", init.onReject(JSONObject(rej.toString()).put("reason", "version")))
        // 别的 nA（重放旧的拒绝）
        val other = HandshakeInitiator(app, macPub, eph = kp("appEphemeral"), nA = ByteArray(32)).apply { hello() }
        assertFalse(other.onReject(rej).first)
    }

    @Test
    fun frames_decryptNodeFramesAndReencryptIdentically() {
        val init = initiator().apply { hello() }
        val (_, k) = init.onAck(hs.getJSONObject("helloAck"))
        val cipher = FrameCipher(k)
        val frames = v.getJSONArray("frames")
        // Mac → App：解密 Node 的帧，内容一致（含中文）
        for (i in 0 until frames.length()) {
            val f = frames.getJSONObject(i)
            if (f.getString("dir") != "M2A") continue
            val pt = JSONObject(cipher.decrypt(f.getString("payload")))
            assertEquals(f.getJSONObject("plaintext").toString(), pt.toString())
        }
        // App → Mac：同一个计数器、同样的字节 → 与 Node 产生完全相同的 payload
        val macSide = javax.crypto.Cipher.getInstance("AES/GCM/NoPadding")
        for (i in 0 until frames.length()) {
            val f = frames.getJSONObject(i)
            if (f.getString("dir") != "A2M") continue
            // 先用流量密钥解开 Node 的帧拿到 JSON.stringify 的原始字节，再用 Kotlin 加密比对
            val buf = Wire.unb64(f.getString("payload"))
            macSide.init(javax.crypto.Cipher.DECRYPT_MODE, javax.crypto.spec.SecretKeySpec(k.a2m, "AES"), javax.crypto.spec.GCMParameterSpec(128, buf.copyOf(12)))
            macSide.updateAAD(FrameCipher.DIR_A2M + k.connId)
            val json = String(macSide.doFinal(buf, 12, buf.size - 12), Charsets.UTF_8)
            assertEquals(f.getInt("counter").toLong(), cipher.sendCounter)
            assertEquals(f.getString("payload"), cipher.encrypt(json))
        }
    }

    @Test
    fun frames_rejectReplayWrongDirectionAndTamper() {
        val (_, k) = initiator().apply { hello() }.onAck(hs.getJSONObject("helloAck"))
        val m2a = (0 until v.getJSONArray("frames").length()).map { v.getJSONArray("frames").getJSONObject(it) }.first { it.getString("dir") == "M2A" }.getString("payload")
        val a2m = v.getJSONArray("frames").getJSONObject(0).getString("payload")
        expectFrame("direction") { FrameCipher(k).decrypt(a2m) }
        val tampered = Wire.unb64(m2a).also { it[20] = (it[20].toInt() xor 1).toByte() }
        expectFrame("auth") { FrameCipher(k).decrypt(Wire.b64(tampered)) }
        expectFrame("format") { FrameCipher(k).decrypt("!!") }
        val c = FrameCipher(k)
        c.decrypt(m2a)
        expectFrame("counter") { c.decrypt(m2a) } // 重放
    }

    @Test
    fun signatureEncodingRoundTrip() {
        val kp = P256.generate()
        repeat(50) {
            val sig = P256.sign(kp.private, "msg$it".toByteArray())
            assertEquals(64, sig.size)
            assertTrue(P256.verify(P256.rawOf(kp.public), "msg$it".toByteArray(), sig))
            assertArrayEquals(sig, P256.derToP1363(P256.p1363ToDer(sig)))
        }
        assertFalse(P256.verify(P256.rawOf(kp.public), "x".toByteArray(), ByteArray(64)))
    }

    private fun expectHs(reason: String, block: () -> Unit) {
        try {
            block()
            fail("expected $reason")
        } catch (e: HandshakeException) {
            assertEquals(reason, e.reason)
        }
    }

    private fun expectFrame(reason: String, block: () -> Unit) {
        try {
            block()
            fail("expected $reason")
        } catch (e: FrameException) {
            assertEquals(reason, e.reason)
        }
    }
}
