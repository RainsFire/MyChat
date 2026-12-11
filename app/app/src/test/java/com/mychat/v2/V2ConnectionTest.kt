package com.mychat.v2

import com.mychat.v2.crypto.FrameCipher
import com.mychat.v2.crypto.HandshakeInitiator
import com.mychat.v2.crypto.P256
import com.mychat.v2.crypto.PairingQr
import com.mychat.v2.crypto.SoftwareSigner
import com.mychat.v2.crypto.Wire
import com.mychat.v2.net.Cancellable
import com.mychat.v2.net.ConnState
import com.mychat.v2.net.ConnectionListener
import com.mychat.v2.net.EventStore
import com.mychat.v2.net.InMemoryOutboxStore
import com.mychat.v2.net.InMemoryPairingStore
import com.mychat.v2.net.OutState
import com.mychat.v2.net.PairedMac
import com.mychat.v2.net.Scheduler
import com.mychat.v2.net.V2Connection
import com.mychat.v2.net.WsFactory
import com.mychat.v2.net.WsListener
import com.mychat.v2.net.WsSocket
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.nio.ByteBuffer
import java.util.PriorityQueue
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec
import kotlin.random.Random

/**
 * App 连接状态机（11.1）、可靠送达（5.3）、发件箱（11.8）的单元测试。
 * 假时钟 + 假 WebSocket；握手用测试向量（固定临时密钥），Mac 一侧的帧在测试里用流量密钥直接加解密。
 */
class V2ConnectionTest {

    // ---------------- 假时钟 ----------------
    class FakeScheduler : Scheduler {
        private class Task(val at: Long, val order: Long, val fn: () -> Unit, var cancelled: Boolean = false)
        private val q = PriorityQueue<Task>(compareBy<Task>({ it.at }, { it.order }))
        private var t = 0L
        private var n = 0L
        override fun now() = t
        override fun post(task: () -> Unit) {
            q.add(Task(t, n++, task))
        }
        override fun schedule(delayMs: Long, task: () -> Unit): Cancellable {
            val k = Task(t + delayMs, n++, task)
            q.add(k)
            return Cancellable { k.cancelled = true }
        }
        /** 执行到期的任务 */
        fun run() {
            while (true) {
                val k = q.peek() ?: return
                if (k.at > t) return
                q.poll()
                if (!k.cancelled) k.fn()
            }
        }
        fun advance(ms: Long) {
            val end = t + ms
            while (true) {
                val k = q.peek()
                if (k == null || k.at > end) break
                t = maxOf(t, k.at)
                run()
            }
            t = end
            run()
        }
    }

    // ---------------- 假 WebSocket ----------------
    inner class FakeSocket(val listener: WsListener) : WsSocket {
        val sent = mutableListOf<JSONObject>()
        var closed = false
        override fun send(text: String): Boolean {
            if (closed) return false
            sent.add(JSONObject(text))
            return true
        }
        override fun close() {
            closed = true
        }
        fun open() { listener.onOpen(); sched.run() }
        fun deliver(o: JSONObject) { listener.onMessage(o.toString()); sched.run() }
        fun drop(code: Int = 1006) { closed = true; listener.onClosed(code); sched.run() }
        fun take(type: String): JSONObject {
            val i = sent.indexOfFirst { it.optString("type") == type }
            assertTrue("没有发出 $type，已发出：${sent.map { it.optString("type") }}", i >= 0)
            return sent.removeAt(i)
        }
        fun types() = sent.map { it.optString("type") }
    }

    // ---------------- 测试向量 ----------------
    private val v = run {
        var dir: File? = File("").absoluteFile
        while (dir != null && !File(dir, "test/vectors/handshake-v2.json").exists()) dir = dir.parentFile
        JSONObject(File(dir!!, "test/vectors/handshake-v2.json").readText())
    }
    private val keys = v.getJSONObject("keys")
    private val hs = v.getJSONObject("handshake")
    private fun kp(name: String) = keys.getJSONObject(name).let { P256.keyPairFromScalar(it.getString("scalar"), Wire.unb64(it.getString("publicRaw"))) }
    private val app = SoftwareSigner(kp("appIdentity"))
    private val macPub = Wire.unb64(keys.getJSONObject("macIdentity").getString("publicRaw"))
    private val a2m = Wire.unb64(hs.getString("trafficA2M"))
    private val m2a = Wire.unb64(hs.getString("trafficM2A"))
    private val connId = Wire.unb64(hs.getString("connId"))

    /** Mac 一侧的加密帧 */
    inner class FakeMac {
        var sendCtr = 0L
        var recvCtr = 0L
        fun frame(o: JSONObject): JSONObject {
            val nonce = ByteBuffer.allocate(12).put(FrameCipher.DIR_M2A).putLong(sendCtr++).array()
            val c = Cipher.getInstance("AES/GCM/NoPadding")
            c.init(Cipher.ENCRYPT_MODE, SecretKeySpec(m2a, "AES"), GCMParameterSpec(128, nonce))
            c.updateAAD(FrameCipher.DIR_M2A + connId)
            return JSONObject().put("type", "encrypted").put("payload", Wire.b64(nonce + c.doFinal(o.put("v", 2).toString().toByteArray())))
        }
        fun open(outer: JSONObject): JSONObject {
            val buf = Wire.unb64(outer.getString("payload"))
            assertEquals(recvCtr++, ByteBuffer.wrap(buf, 4, 8).long)
            val c = Cipher.getInstance("AES/GCM/NoPadding")
            c.init(Cipher.DECRYPT_MODE, SecretKeySpec(a2m, "AES"), GCMParameterSpec(128, buf.copyOf(12)))
            c.updateAAD(FrameCipher.DIR_A2M + connId)
            return JSONObject(String(c.doFinal(buf, 12, buf.size - 12)))
        }
    }

    // ---------------- 被测对象 ----------------
    val sched = FakeScheduler()
    val sockets = mutableListOf<FakeSocket>()
    val states = mutableListOf<Pair<ConnState, String?>>()
    val transients = mutableListOf<JSONObject>()
    val committed = mutableListOf<JSONObject>()
    val pairing = InMemoryPairingStore(PairedMac(macPub, "ws://relay.test:9091"))
    val outbox = InMemoryOutboxStore()
    inner class TestStore : EventStore {
        override var lastSeq = 0L
        override var epoch: String? = null
        var resets = 0
        override fun commit(event: JSONObject, seq: Long) {
            committed.add(event)
            lastSeq = seq
        }
        override fun reset(epoch: String) {
            resets++
            lastSeq = 0
            this.epoch = epoch
        }
    }
    val store = TestStore()
    val conn by lazy {
        V2Connection(
            app, pairing, store, outbox, sched,
            WsFactory { _, l -> FakeSocket(l).also { sockets.add(it) } },
            object : ConnectionListener {
                override fun onState(state: ConnState, detail: String?) { states.add(state to detail) }
                override fun onTransient(event: JSONObject) { transients.add(event) }
            },
            Random(42),
            newInitiator = { id, pub -> HandshakeInitiator(id, pub, eph = kp("appEphemeral"), nA = Wire.unb64(hs.getJSONObject("hello").getString("nA"))) },
        ).also { it.setCredentials("u", "p", "Pixel") }
    }
    private val sock get() = sockets.last()

    /** 连接到 HANDSHAKING（已发出 hello） */
    private fun toHandshaking(): FakeSocket {
        conn.connect(); sched.run()
        val s = sock
        s.open()
        assertEquals("auth", s.take("auth").getString("type"))
        s.deliver(JSONObject().put("type", "auth_ok"))
        assertEquals(ConnState.HANDSHAKING, conn.state)
        return s
    }

    /** 完整连接到 CONNECTED，返回 Mac 一侧 */
    private fun toConnected(reset: Boolean = true): FakeMac {
        val s = toHandshaking()
        s.take("hello")
        s.deliver(hs.getJSONObject("helloAck"))
        s.take("hello_fin")
        val mac = FakeMac()
        val resume = mac.open(s.take("encrypted"))
        assertEquals("resume", resume.getString("type"))
        assertEquals(ConnState.RESUMING, conn.state)
        s.deliver(mac.frame(JSONObject().put("type", "resume_done").put("headSeq", 0).put("epoch", "EP").put("reset", reset)))
        assertEquals(ConnState.CONNECTED, conn.state)
        return mac
    }

    private fun inner(s: FakeSocket, mac: FakeMac) = s.sent.filter { it.optString("type") == "encrypted" }.map { mac.open(it) }.also { s.sent.clear() }

    // ---------------- 用例 ----------------

    @Test
    fun initialState_unpairedWithoutPairing() {
        val c = V2Connection(app, InMemoryPairingStore(), store, outbox, sched, WsFactory { _, l -> FakeSocket(l) }, object : ConnectionListener {})
        conn.state
        sched.run() // 初始化在连接线程上
        assertEquals(ConnState.UNPAIRED, c.state)
        assertEquals(ConnState.DISCONNECTED, conn.state)
    }

    @Test
    fun auth_sendsCredentials_authFailStopsUntilCredentialsChange() {
        conn.connect(); sched.run()
        sock.open()
        val auth = sock.take("auth")
        assertEquals("u", auth.getString("username"))
        assertEquals("mobile", auth.getString("device"))
        sock.deliver(JSONObject().put("type", "auth_fail").put("reason", "用户名或密码错误"))
        assertEquals(ConnState.AUTH_FAILED to "用户名或密码错误", states.last())
        sched.advance(600_000)
        assertEquals(1, sockets.size) // 不自动重连
        conn.setCredentials("u", "p2", "Pixel"); sched.run()
        assertEquals(ConnState.DISCONNECTED, conn.state)
    }

    @Test
    fun backoff_1_2_4_8_16_30_withJitter() {
        conn.connect(); sched.run()
        val opens = mutableListOf<Long>()
        var last = sched.now()
        repeat(8) {
            sock.drop() // WS 连接失败
            assertEquals(ConnState.BACKOFF, conn.state)
            val before = sockets.size
            while (sockets.size == before) sched.advance(10)
            opens.add(sched.now() - last)
            last = sched.now()
        }
        val expected = listOf(1000L, 2000, 4000, 8000, 16000, 30000, 30000, 30000)
        for (i in opens.indices) {
            assertTrue("第 ${i + 1} 次退避 ${opens[i]}ms，期望 ${expected[i]} ±20%", opens[i] >= expected[i] * 0.8 - 10 && opens[i] <= expected[i] * 1.2 + 10)
        }
    }

    @Test
    fun authTimeout10s_and_handshakeTimeout15s_goToBackoff() {
        conn.connect(); sched.run()
        sock.open()
        sched.advance(9_999)
        assertEquals(ConnState.AUTHENTICATING, conn.state)
        sched.advance(1)
        assertEquals(ConnState.BACKOFF to "timeout", states.last())
        sched.advance(2_000)
        sock.open()
        sock.deliver(JSONObject().put("type", "auth_ok"))
        assertEquals(ConnState.HANDSHAKING, conn.state)
        sched.advance(15_000)
        assertEquals(ConnState.BACKOFF to "timeout", states.last())
    }

    @Test
    fun networkAvailable_reconnectsImmediatelyFromBackoff() {
        conn.connect(); sched.run()
        sock.drop()
        assertEquals(ConnState.BACKOFF, conn.state)
        conn.onNetworkAvailable(); sched.run()
        assertEquals(ConnState.CONNECTING, conn.state)
        assertEquals(2, sockets.size)
    }

    @Test
    fun handshake_resumeCarriesLastSeqAndEpoch_resetClearsStore() {
        store.lastSeq = 41
        store.epoch = "OLD"
        val s = toHandshaking()
        assertEquals(hs.getJSONObject("hello").getString("eA"), s.take("hello").getString("eA"))
        s.deliver(hs.getJSONObject("helloAck"))
        assertEquals(hs.getJSONObject("helloFin").length(), s.take("hello_fin").length())
        val mac = FakeMac()
        val resume = mac.open(s.take("encrypted"))
        assertEquals(41, resume.getLong("lastSeq"))
        assertEquals("OLD", resume.getString("epoch"))
        s.deliver(mac.frame(JSONObject().put("type", "resume_done").put("headSeq", 3).put("epoch", "NEW").put("reset", true)))
        assertEquals(ConnState.CONNECTED, conn.state)
        assertEquals(1, store.resets)
        assertEquals("NEW", store.epoch)
        assertEquals(0, store.lastSeq)
        assertTrue(transients.any { it.optString("type") == "resume_done" && it.optBoolean("reset") })
    }

    @Test
    fun resumeTimeout_resetsOnEveryEvent() {
        val s = toHandshaking()
        s.deliver(hs.getJSONObject("helloAck"))
        val mac = FakeMac()
        for (i in 1..5) {
            sched.advance(14_000)
            s.deliver(mac.frame(JSONObject().put("type", "x").put("seq", i)))
            assertEquals(ConnState.RESUMING, conn.state)
        }
        sched.advance(15_000)
        assertEquals(ConnState.BACKOFF to "timeout", states.last())
    }

    @Test
    fun events_committedInOrder_duplicatesDropped_ackBatched500ms() {
        val mac = toConnected()
        val s = sock
        s.sent.clear()
        for (i in 1..3) s.deliver(mac.frame(JSONObject().put("type", "turn_start").put("seq", i)))
        s.deliver(mac.frame(JSONObject().put("type", "turn_start").put("seq", 2))) // 重放
        assertEquals(listOf(1L, 2L, 3L), committed.map { it.getLong("seq") })
        assertTrue(inner(s, mac).none { it.optString("type") == "ack" })
        sched.advance(500)
        assertEquals(listOf(3L), inner(s, mac).filter { it.optString("type") == "ack" }.map { it.getLong("upTo") })
        // 50 条立即 ack
        for (i in 4..53) s.deliver(mac.frame(JSONObject().put("type", "assistant_delta").put("seq", i)))
        assertEquals(53, inner(s, mac).first { it.optString("type") == "ack" }.getLong("upTo"))
        // status 不带 seq：不提交，交给 onTransient
        s.deliver(mac.frame(JSONObject().put("type", "status").put("sid", "s1").put("state", "IDLE")))
        assertEquals(53, committed.size)
        assertEquals("status", transients.last().getString("type"))
    }

    @Test
    fun outbox_queuedWhileDisconnected_sentOnConnect_receivedDelivers() {
        val cid = conn.send(JSONObject().put("type", "user_message").put("sid", "s1").put("text", "hi")); sched.run()
        assertEquals(OutState.QUEUED, outbox.rows[cid]!!.state)
        val mac = toConnected()
        val sent = inner(sock, mac).filter { it.optString("type") == "user_message" }
        assertEquals(cid, sent.single().getString("cid"))
        assertEquals(2, sent.single().getInt("v"))
        assertEquals(OutState.SENDING, outbox.rows[cid]!!.state)
        sock.deliver(mac.frame(JSONObject().put("type", "received").put("cid", cid).put("seq", 1)))
        assertEquals(OutState.DELIVERED, outbox.rows[cid]!!.state)
        sched.advance(30_000)
        assertTrue(inner(sock, mac).none { it.optString("type") == "user_message" })
    }

    @Test
    fun outbox_noReceivedIn10s_retries_failsAfter20_userRetry() {
        val mac = toConnected()
        val cid = conn.send(JSONObject().put("type", "user_message").put("text", "x")); sched.run()
        assertEquals(1, inner(sock, mac).count { it.optString("type") == "user_message" })
        var resent = 0
        for (i in 1..20) {
            sched.advance(10_000)
            resent += inner(sock, mac).count { it.optString("type") == "user_message" }
            sock.deliver(mac.frame(JSONObject().put("type", "pong"))) // 保持连接活跃（避免空闲超时）
        }
        assertEquals(20, resent)
        assertEquals(20, outbox.rows[cid]!!.attempts)
        sched.advance(10_000)
        assertEquals(OutState.FAILED, outbox.rows[cid]!!.state)
        conn.retry(cid); sched.run()
        assertEquals(0, outbox.rows[cid]!!.attempts)
        assertEquals(1, inner(sock, mac).count { it.optString("type") == "user_message" })
    }

    @Test
    fun outbox_disconnectWhileSending_backToQueuedWithoutAttempt_withdraw() {
        val mac = toConnected()
        val cid = conn.send(JSONObject().put("type", "user_message").put("text", "x")); sched.run()
        assertEquals(OutState.SENDING, outbox.rows[cid]!!.state)
        sock.drop()
        assertEquals(OutState.QUEUED, outbox.rows[cid]!!.state)
        assertEquals(0, outbox.rows[cid]!!.attempts)
        conn.withdraw(cid); sched.run()
        assertEquals(OutState.WITHDRAWN, outbox.rows[cid]!!.state)
        assertTrue(mac.recvCtr >= 1)
    }

    @Test
    fun errorWithCid_stopsRetrying() {
        val mac = toConnected()
        val cid = conn.send(JSONObject().put("type", "session_open").put("sid", "nope")); sched.run()
        sock.deliver(mac.frame(JSONObject().put("type", "error").put("code", "invalid_request").put("cid", cid).put("seq", 1)))
        assertEquals(OutState.DELIVERED, outbox.rows[cid]!!.state)
    }

    @Test
    fun heartbeat25s_idle60sWithoutFramesGoesToBackoff_pingAnswered() {
        val mac = toConnected()
        sock.sent.clear()
        sched.advance(25_000)
        assertEquals("ping", inner(sock, mac).single().getString("type"))
        sock.deliver(mac.frame(JSONObject().put("type", "ping").put("t", 9)))
        assertEquals(9, inner(sock, mac).single { it.optString("type") == "pong" }.getInt("t"))
        sched.advance(59_000)
        assertEquals(ConnState.CONNECTED, conn.state)
        sched.advance(1_000)
        assertEquals(ConnState.BACKOFF to "idle_timeout", states.last())
    }

    @Test
    fun frameError_tamperedOrReplayed_goesToBackoff() {
        val mac = toConnected()
        val f = mac.frame(JSONObject().put("type", "x").put("seq", 1))
        sock.deliver(f)
        sock.deliver(f) // 同一连接内重放：计数器错误
        assertEquals(ConnState.BACKOFF to "frame_counter", states.last())
    }

    @Test
    fun replacedBy4000_threeTimesStopsAutoReconnect() {
        toConnected()
        sock.drop(4000)
        assertEquals(ConnState.BACKOFF to "replaced", states.last())
        sched.advance(2_000)
        toConnectedAgain()
        sock.drop(4000)
        assertEquals(ConnState.BACKOFF to "replaced", states.last())
        sched.advance(3_000)
        toConnectedAgain()
        sock.drop(4000)
        assertEquals(ConnState.DISCONNECTED to "replaced", states.last())
        sched.advance(600_000)
        assertEquals(ConnState.DISCONNECTED, conn.state)
    }

    private fun toConnectedAgain() {
        val s = sock
        s.open()
        s.deliver(JSONObject().put("type", "auth_ok"))
        s.deliver(hs.getJSONObject("helloAck"))
        val mac = FakeMac()
        s.deliver(mac.frame(JSONObject().put("type", "resume_done").put("reset", false).put("epoch", "EP")))
        assertEquals(ConnState.CONNECTED, conn.state)
    }

    @Test
    fun helloReject_unsignedBacksOff_signedUnpairedClearsPairing() {
        var s = toHandshaking()
        val rej = hs.getJSONObject("helloReject")
        s.deliver(JSONObject(rej.toString()).put("sig", Wire.b64(ByteArray(64))))
        assertEquals(ConnState.BACKOFF to "unauthenticated_reject", states.last())
        assertTrue(pairing.load() != null)
        sched.advance(2_000)
        s = sock
        s.open()
        s.deliver(JSONObject().put("type", "auth_ok"))
        s.deliver(rej)
        assertEquals(ConnState.UNPAIRED to "unpaired_by_mac", states.last())
        assertNull(pairing.load())
    }

    @Test
    fun helloAck_badSignature3Times_mitmWarningAndLongBackoff() {
        val bad = JSONObject(hs.getJSONObject("helloAck").toString())
        val box = Wire.unb64(bad.getString("box")).also { it[3] = (it[3].toInt() xor 1).toByte() }
        bad.put("box", Wire.b64(box))
        toHandshaking().deliver(bad)
        repeat(2) {
            while (conn.state == ConnState.BACKOFF) sched.advance(100)
            sock.open()
            sock.deliver(JSONObject().put("type", "auth_ok"))
            sock.deliver(bad)
        }
        assertEquals(ConnState.BACKOFF to "handshake_failed:bad_sig", states.last())
        // 第 4 次连接后再失败：detail 带 mitm_warning，退避上限提高
        while (conn.state == ConnState.BACKOFF) sched.advance(100)
        sock.drop()
        assertEquals(ConnState.BACKOFF to "mitm_warning", states.last())
    }

    @Test
    fun helloAck_ignoredOutsideHandshaking() {
        toConnected()
        val before = states.size
        sock.deliver(hs.getJSONObject("helloAck"))
        sock.deliver(hs.getJSONObject("helloReject"))
        assertEquals(before, states.size)
        assertEquals(ConnState.CONNECTED, conn.state)
    }

    @Test
    fun waitingDesktop_retryEvery30s_andOnOnline() {
        val s = toHandshaking()
        s.take("hello")
        s.deliver(JSONObject().put("type", "device_status").put("device", "desktop").put("online", false))
        assertEquals(ConnState.WAITING_DESKTOP, conn.state)
        sched.advance(30_000)
        s.take("hello")
        s.deliver(JSONObject().put("type", "device_status").put("device", "desktop").put("online", false))
        s.deliver(JSONObject().put("type", "device_status").put("device", "desktop").put("online", true))
        s.take("hello")
        assertEquals(ConnState.HANDSHAKING, conn.state)
    }

    @Test
    fun pairing_validResultSavesMacAndConnects_invalidIgnored_timeout60s() {
        val p = v.getJSONObject("pairing")
        val qr = PairingQr.parse(p.getJSONObject("qr").toString())
        pairing.clear()
        val c = conn
        sched.run()
        // 第一次：伪造的结果被忽略，60s 超时
        c.pair(qr); sched.run()
        assertEquals(ConnState.PAIRING, c.state)
        sock.open()
        sock.deliver(JSONObject().put("type", "auth_ok"))
        assertEquals("Pixel", sock.take("pair_request").getString("deviceName"))
        sock.deliver(JSONObject(p.getJSONObject("resultOk").toString()).put("macPub", Wire.b64(app.publicRaw)))
        assertEquals(ConnState.PAIRING, c.state)
        sched.advance(60_000)
        assertEquals(ConnState.UNPAIRED to "pair_failed:timeout", states.last())
        // 第二次：有效结果
        c.pair(qr); sched.run()
        sock.open()
        sock.deliver(JSONObject().put("type", "auth_ok"))
        sock.deliver(p.getJSONObject("resultOk"))
        assertTrue(macPub.contentEquals(pairing.load()!!.macPub))
        assertEquals("ws://relay.test:9091", pairing.load()!!.relayUrl)
        assertTrue(states.contains(ConnState.DISCONNECTED to "paired"))
        assertEquals(ConnState.CONNECTING, c.state)
    }

    @Test
    fun pairing_refusedByMac() {
        pairing.clear()
        conn.pair(PairingQr.parse(v.getJSONObject("pairing").getJSONObject("qr").toString())); sched.run()
        sock.open()
        sock.deliver(JSONObject().put("type", "auth_ok"))
        sock.deliver(v.getJSONObject("pairing").getJSONObject("resultRejected"))
        assertEquals(ConnState.UNPAIRED to "pair_failed:rejected", states.last())
    }

    @Test
    fun unpair_notifiesMacAndClears() {
        val mac = toConnected()
        sock.sent.clear()
        conn.unpair(); sched.run()
        val s = sockets.last()
        assertEquals("unpair", s.sent.map { mac.open(it) }.single().getString("type"))
        assertEquals(ConnState.UNPAIRED, conn.state)
        assertNull(pairing.load())
    }
}
