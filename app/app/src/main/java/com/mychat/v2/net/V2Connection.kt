package com.mychat.v2.net

import com.mychat.v2.crypto.FrameCipher
import com.mychat.v2.crypto.FrameException
import com.mychat.v2.crypto.HandshakeException
import com.mychat.v2.crypto.HandshakeInitiator
import com.mychat.v2.crypto.PairOutcome
import com.mychat.v2.crypto.Pairing
import com.mychat.v2.crypto.PairingQr
import com.mychat.v2.crypto.Signer
import org.json.JSONObject
import java.util.UUID
import kotlin.random.Random

/**
 * App 端 v2 连接（设计文档 11.1 连接状态机、5.3 可靠送达、11.8 发件箱的连接层部分）
 *
 * 所有状态只在 [Scheduler] 的单线程上读写；公开方法都只是把操作投递到那个线程。
 */
enum class ConnState {
    UNPAIRED, PAIRING, DISCONNECTED, CONNECTING, AUTHENTICATING, HANDSHAKING, WAITING_DESKTOP,
    RESUMING, CONNECTED, BACKOFF, AUTH_FAILED, VERSION_MISMATCH,
}

interface ConnectionListener {
    /** detail：auth_fail 原因、"replaced"、"mitm_warning"、pair 结果等，给界面显示 */
    fun onState(state: ConnState, detail: String?) {}
    /** 不带 seq 的事件：status、resume_done（reset=true 时要对所有会话重新 session_open）、pong 等 */
    fun onTransient(event: JSONObject) {}
    /** 发件箱状态变化（界面气泡） */
    fun onOutbox(msg: OutMsg) {}
}

class V2Connection(
    private val identity: Signer,
    private val pairing: PairingStore,
    private val events: EventStore,
    private val outbox: OutboxStore,
    private val sched: Scheduler,
    private val ws: WsFactory,
    private val listener: ConnectionListener,
    private val random: Random = Random.Default,
    /** 仅测试使用：用固定的临时密钥和随机数（测试向量）构造握手 */
    private val newInitiator: (Signer, ByteArray) -> HandshakeInitiator = { id, macPub -> HandshakeInitiator(id, macPub) },
) {
    companion object {
        const val AUTH_TIMEOUT = 10_000L
        const val PAIR_TIMEOUT = 60_000L
        const val HANDSHAKE_TIMEOUT = 15_000L
        const val RESUME_TIMEOUT = 15_000L
        const val DESKTOP_RETRY = 30_000L
        const val HEARTBEAT = 25_000L
        const val IDLE_TIMEOUT = 60_000L
        const val ACK_DELAY = 500L
        const val ACK_BATCH = 50
        const val RECEIVED_TIMEOUT = 10_000L
        const val MAX_ATTEMPTS = 20
        const val REPLACED_LIMIT = 3
        const val VERIFY_FAIL_LIMIT = 3
        const val REPLACED_CLOSE_CODE = 4000
        val BACKOFF_STEPS = longArrayOf(1_000, 2_000, 4_000, 8_000, 16_000, 30_000)
        const val BACKOFF_MITM_CAP = 300_000L
    }

    /** 初始化（读配对、发件箱）在连接线程上完成，之前先显示 DISCONNECTED */
    @Volatile
    var state: ConnState = ConnState.DISCONNECTED
        private set

    private var username = ""
    private var password = ""
    private var deviceName = "Android"

    private var socket: WsSocket? = null
    private var gen = 0 // 每个 socket 一个编号，旧 socket 的回调一律忽略
    private var timer: Cancellable? = null // 当前状态的超时计时器
    private var heartbeat: Cancellable? = null
    private var idle: Cancellable? = null
    private var ackTimer: Cancellable? = null
    private val receivedTimers = HashMap<String, Cancellable>()

    private var pairingQr: PairingQr? = null
    private var initiator: HandshakeInitiator? = null
    private var cipher: FrameCipher? = null
    private var pingT = 0L

    private var backoffAttempt = 0
    private var verifyFailures = 0
    private var replacedCount = 0
    private var stableTimer: Cancellable? = null
    private var unackedCount = 0
    private var ackedUpTo = 0L

    private val queue = LinkedHashMap<String, OutMsg>()

    init {
        // 数据库不能在主线程访问：放到连接线程上，并且排在所有公开操作之前
        sched.post {
            outbox.load().forEach { queue[it.cid] = it }
            // 进程重启：上次 SENDING 的消息回到 QUEUED（不计入重试次数）
            queue.values.filter { it.state == OutState.SENDING }.forEach {
                it.state = OutState.QUEUED
                outbox.save(it)
            }
            if (pairing.load() == null) to(ConnState.UNPAIRED) else listener.onState(state, null)
        }
    }

    // ---------------- 公开接口（都投递到连接线程） ----------------

    fun setCredentials(username: String, password: String, deviceName: String) = sched.post {
        this.username = username
        this.password = password
        this.deviceName = deviceName
        if (state == ConnState.AUTH_FAILED) to(ConnState.DISCONNECTED)
    }

    /** 扫码后开始配对 */
    fun pair(qr: PairingQr) = sched.post {
        if (state != ConnState.UNPAIRED) return@post
        pairingQr = qr
        to(ConnState.PAIRING)
        openSocket(qr.relay)
        armTimer(PAIR_TIMEOUT) { pairFailed("timeout") }
    }

    /** 自动或手动连接 */
    fun connect() = sched.post {
        if (state == ConnState.DISCONNECTED || state == ConnState.BACKOFF) {
            replacedCount = 0
            startConnecting()
        }
    }

    /** 网络恢复：退避中立即重连 */
    fun onNetworkAvailable() = sched.post {
        if (state == ConnState.BACKOFF) startConnecting()
    }

    /** 用户退出登录 */
    fun disconnect() = sched.post {
        teardown()
        if (state != ConnState.UNPAIRED) to(ConnState.DISCONNECTED)
    }

    /** 用户在 App 里解除配对：通知 Mac（尽力而为），清除本地配对 */
    fun unpair() = sched.post {
        if (state == ConnState.CONNECTED) sendInner(JSONObject().put("v", 2).put("type", "unpair").put("cid", UUID.randomUUID().toString()))
        teardown()
        pairing.clear()
        to(ConnState.UNPAIRED)
    }

    /**
     * 发送业务消息：补上 v、cid 后写入发件箱；CONNECTED 时立即发出
     * @return cid
     */
    fun send(msg: JSONObject): String {
        val cid = msg.optString("cid").ifEmpty { UUID.randomUUID().toString() }
        msg.put("v", 2).put("cid", cid)
        if (!msg.has("sid")) msg.put("sid", JSONObject.NULL)
        val json = msg.toString()
        sched.post {
            if (queue.containsKey(cid)) return@post
            val m = OutMsg(cid, json, createdAt = sched.now())
            queue[cid] = m
            persist(m)
            flush()
        }
        return cid
    }

    /** 撤回尚未发出的消息（已发出的要用 cancel_message，由聊天层处理） */
    fun withdraw(cid: String) = sched.post {
        val m = queue[cid] ?: return@post
        if (m.state == OutState.QUEUED || m.state == OutState.FAILED) {
            m.state = OutState.WITHDRAWN
            persist(m)
            queue.remove(cid)
        }
    }

    /** 失败的消息：用户点"重试" */
    fun retry(cid: String) = sched.post {
        val m = queue[cid] ?: return@post
        if (m.state == OutState.FAILED) {
            m.state = OutState.QUEUED
            m.attempts = 0
            persist(m)
            flush()
        }
    }

    // ---------------- 状态与计时器 ----------------

    private fun to(s: ConnState, detail: String? = null) {
        state = s
        listener.onState(s, detail)
    }

    private fun armTimer(ms: Long, fn: () -> Unit) {
        timer?.cancel()
        val g = gen
        timer = sched.schedule(ms) { if (g == gen) fn() }
    }

    private fun teardown() {
        gen++
        timer?.cancel(); timer = null
        heartbeat?.cancel(); heartbeat = null
        idle?.cancel(); idle = null
        stableTimer?.cancel(); stableTimer = null
        flushAck()
        ackTimer?.cancel(); ackTimer = null
        receivedTimers.values.forEach { it.cancel() }
        receivedTimers.clear()
        socket?.close()
        socket = null
        initiator = null
        cipher = null
        // 断线：发送中的消息回到 QUEUED，不计入重试次数
        queue.values.filter { it.state == OutState.SENDING }.forEach {
            it.state = OutState.QUEUED
            persist(it)
        }
    }

    private fun startConnecting() {
        val p = pairing.load()
        if (p == null) {
            teardown()
            to(ConnState.UNPAIRED)
            return
        }
        teardown()
        to(ConnState.CONNECTING)
        openSocket(p.relayUrl)
    }

    private fun backoff(detail: String? = null) {
        teardown()
        val cap = if (verifyFailures >= VERIFY_FAIL_LIMIT) BACKOFF_MITM_CAP else BACKOFF_STEPS.last()
        val base = if (backoffAttempt < BACKOFF_STEPS.size) BACKOFF_STEPS[backoffAttempt] else cap
        val delay = (minOf(base, cap) * (0.8 + 0.4 * random.nextDouble())).toLong()
        backoffAttempt++
        to(ConnState.BACKOFF, detail ?: if (verifyFailures >= VERIFY_FAIL_LIMIT) "mitm_warning" else null)
        val g = gen
        timer = sched.schedule(delay) { if (g == gen && state == ConnState.BACKOFF) startConnecting() }
    }

    // ---------------- WebSocket ----------------

    private fun openSocket(url: String) {
        val g = ++gen
        socket = ws.open(
            url,
            object : WsListener {
                override fun onOpen() {
                    sched.post { if (g == gen) this@V2Connection.handleOpen() }
                }
                override fun onMessage(text: String) {
                    sched.post { if (g == gen) this@V2Connection.onRaw(text) }
                }
                override fun onClosed(code: Int) {
                    sched.post { if (g == gen) this@V2Connection.handleClosed(code) }
                }
            },
        )
        if (state == ConnState.CONNECTING) armTimer(AUTH_TIMEOUT) { backoff("timeout") }
    }

    private fun sendRaw(o: JSONObject) {
        socket?.send(o.toString())
    }

    private fun handleOpen() {
        if (state == ConnState.CONNECTING) to(ConnState.AUTHENTICATING)
        if (state == ConnState.AUTHENTICATING) armTimer(AUTH_TIMEOUT) { backoff("timeout") }
        sendRaw(JSONObject().put("type", "auth").put("username", username).put("password", password).put("device", "mobile"))
    }

    private fun handleClosed(code: Int) {
        when (state) {
            ConnState.PAIRING -> pairFailed("disconnected")
            ConnState.CONNECTING, ConnState.AUTHENTICATING, ConnState.HANDSHAKING, ConnState.WAITING_DESKTOP,
            ConnState.RESUMING, ConnState.CONNECTED,
            -> {
                if (code == REPLACED_CLOSE_CODE) {
                    replacedCount++
                    if (replacedCount >= REPLACED_LIMIT) {
                        teardown()
                        to(ConnState.DISCONNECTED, "replaced")
                    } else {
                        backoff("replaced")
                    }
                } else {
                    backoff()
                }
            }
            else -> {}
        }
    }

    private fun onRaw(text: String) {
        val msg = try {
            JSONObject(text)
        } catch (e: Exception) {
            return
        }
        when (msg.optString("type")) {
            "auth_ok" -> onAuthOk()
            "auth_fail" -> {
                teardown()
                to(ConnState.AUTH_FAILED, msg.optString("reason"))
            }
            "pair_result" -> onPairResult(msg)
            "device_status" -> onDeviceStatus(msg)
            "hello_ack" -> onHelloAck(msg)
            "hello_reject" -> onHelloReject(msg)
            "encrypted" -> onEncrypted(msg)
            else -> {} // relay 的 pong 等
        }
    }

    // ---------------- 配对 ----------------

    private fun onAuthOk() {
        when (state) {
            ConnState.PAIRING -> {
                val qr = pairingQr ?: return
                sendRaw(Pairing.buildRequest(qr, identity, deviceName))
            }
            ConnState.AUTHENTICATING -> sendHello()
            else -> {}
        }
    }

    private fun onPairResult(msg: JSONObject) {
        if (state != ConnState.PAIRING) return
        val qr = pairingQr ?: return
        when (val r = Pairing.verifyResult(qr, identity.publicRaw, msg)) {
            is PairOutcome.Paired -> {
                pairing.save(PairedMac(r.macPub, qr.relay))
                pairingQr = null
                teardown()
                to(ConnState.DISCONNECTED, "paired")
                startConnecting()
            }
            is PairOutcome.Refused -> pairFailed(r.reason)
            PairOutcome.Invalid -> {} // 未经认证的结果不采信，继续等，直到超时
        }
    }

    private fun pairFailed(reason: String) {
        pairingQr = null
        teardown()
        to(ConnState.UNPAIRED, "pair_failed:$reason")
    }

    // ---------------- 握手 ----------------

    private fun sendHello() {
        val p = pairing.load() ?: return
        initiator = newInitiator(identity, p.macPub)
        to(ConnState.HANDSHAKING)
        sendRaw(initiator!!.hello())
        armTimer(HANDSHAKE_TIMEOUT) { backoff("timeout") }
    }

    private fun onDeviceStatus(msg: JSONObject) {
        if (msg.optString("device") != "desktop") return
        val online = msg.optBoolean("online", false)
        if (!online && state == ConnState.HANDSHAKING) {
            to(ConnState.WAITING_DESKTOP)
            armTimer(DESKTOP_RETRY) { if (state == ConnState.WAITING_DESKTOP) sendHello() }
        } else if (online && state == ConnState.WAITING_DESKTOP) {
            sendHello()
        }
    }

    private fun onHelloAck(msg: JSONObject) {
        // 非 HANDSHAKING 状态下一律忽略（可能是重放的旧 hello 引出的，HS-05）
        if (state != ConnState.HANDSHAKING && state != ConnState.WAITING_DESKTOP) return
        val init = initiator ?: return
        val (fin, keys) = try {
            init.onAck(msg)
        } catch (e: HandshakeException) {
            if (e.reason == "bad_sig") verifyFailures++
            backoff("handshake_failed:${e.reason}")
            return
        }
        verifyFailures = 0
        sendRaw(fin)
        cipher = FrameCipher(keys)
        initiator = null
        to(ConnState.RESUMING)
        sendInner(JSONObject().put("v", 2).put("type", "resume").put("lastSeq", events.lastSeq).put("epoch", events.epoch ?: JSONObject.NULL))
        armTimer(RESUME_TIMEOUT) { backoff("timeout") }
    }

    private fun onHelloReject(msg: JSONObject) {
        if (state != ConnState.HANDSHAKING && state != ConnState.WAITING_DESKTOP) return
        val init = initiator ?: return
        val (authentic, reason) = init.onReject(msg)
        if (!authentic) {
            backoff("unauthenticated_reject") // 未经认证的错误不进入终止状态（防 DoS）
            return
        }
        when (reason) {
            "unpaired" -> {
                teardown()
                pairing.clear()
                to(ConnState.UNPAIRED, "unpaired_by_mac")
            }
            "version" -> {
                teardown()
                to(ConnState.VERSION_MISMATCH)
            }
            else -> backoff("rejected:$reason")
        }
    }

    // ---------------- 加密通道 ----------------

    private fun sendInner(o: JSONObject): Boolean {
        val c = cipher ?: return false
        val payload = try {
            c.encrypt(o.toString())
        } catch (e: FrameException) {
            backoff("frame_${e.reason}")
            return false
        }
        return socket?.send(JSONObject().put("type", "encrypted").put("payload", payload).toString()) ?: false
    }

    private fun onEncrypted(msg: JSONObject) {
        if (state != ConnState.RESUMING && state != ConnState.CONNECTED) return
        val c = cipher ?: return
        val inner = try {
            JSONObject(c.decrypt(msg.optString("payload")))
        } catch (e: FrameException) {
            backoff("frame_${e.reason}")
            return
        } catch (e: Exception) {
            backoff("frame_format")
            return
        }
        if (state == ConnState.RESUMING) armTimer(RESUME_TIMEOUT) { backoff("timeout") } // 每收到一个事件就重置
        if (state == ConnState.CONNECTED) armIdle()
        onInner(inner)
    }

    private fun onInner(m: JSONObject) {
        when (m.optString("type")) {
            "ping" -> {
                sendInner(JSONObject().put("v", 2).put("type", "pong").put("t", m.opt("t")))
                return
            }
            "pong" -> {
                listener.onTransient(m)
                return
            }
            "resume_done" -> {
                if (m.optBoolean("reset", false)) {
                    events.reset(m.optString("epoch"))
                    ackedUpTo = 0
                }
                onConnected()
                listener.onTransient(m)
                return
            }
        }
        if (!m.has("seq")) {
            listener.onTransient(m) // status 等
            return
        }
        val seq = m.optLong("seq")
        if (seq <= events.lastSeq) return // 重复（重放、重连）
        events.commit(m, seq)
        if (m.optString("type") == "received") onReceived(m.optString("cid"))
        if (m.optString("type") == "error" && m.optString("cid").isNotEmpty()) onReceived(m.optString("cid")) // 被拒绝的消息同样不再重发
        scheduleAck()
    }

    private fun onConnected() {
        if (state != ConnState.RESUMING) return
        timer?.cancel()
        backoffAttempt = 0
        to(ConnState.CONNECTED)
        val g = gen
        heartbeat = sched.schedule(HEARTBEAT) { heartbeatTick(g) }
        armIdle()
        stableTimer = sched.schedule(IDLE_TIMEOUT) { if (g == gen) replacedCount = 0 } // 稳定连接 60s 后，"连续被替换"计数清零
        flush()
    }

    private fun heartbeatTick(g: Int) {
        if (g != gen || state != ConnState.CONNECTED) return
        sendInner(JSONObject().put("v", 2).put("type", "ping").put("t", ++pingT))
        heartbeat = sched.schedule(HEARTBEAT) { heartbeatTick(g) }
    }

    private fun armIdle() {
        idle?.cancel()
        val g = gen
        idle = sched.schedule(IDLE_TIMEOUT) { if (g == gen && state == ConnState.CONNECTED) backoff("idle_timeout") }
    }

    // ---------------- ack ----------------

    private fun scheduleAck() {
        unackedCount++
        if (unackedCount >= ACK_BATCH) {
            flushAck()
        } else if (ackTimer == null) {
            val g = gen
            ackTimer = sched.schedule(ACK_DELAY) {
                ackTimer = null
                if (g == gen) flushAck()
            }
        }
    }

    private fun flushAck() {
        ackTimer?.cancel()
        ackTimer = null
        unackedCount = 0
        val upTo = events.lastSeq
        if (upTo > ackedUpTo && cipher != null && sendInner(JSONObject().put("v", 2).put("type", "ack").put("upTo", upTo))) ackedUpTo = upTo
    }

    // ---------------- 发件箱 ----------------

    private fun persist(m: OutMsg) {
        outbox.save(m)
        listener.onOutbox(m.copy())
    }

    private fun flush() {
        if (state != ConnState.CONNECTED) return
        for (m in queue.values.toList()) {
            if (m.state != OutState.QUEUED) continue
            if (!sendInner(JSONObject(m.json))) return
            m.state = OutState.SENDING
            persist(m)
            val g = gen
            receivedTimers[m.cid] = sched.schedule(RECEIVED_TIMEOUT) { if (g == gen) receivedTimeout(m.cid) }
        }
    }

    private fun receivedTimeout(cid: String) {
        receivedTimers.remove(cid)
        val m = queue[cid] ?: return
        if (m.state != OutState.SENDING) return
        m.attempts++
        m.state = if (m.attempts > MAX_ATTEMPTS) OutState.FAILED else OutState.QUEUED
        persist(m)
        flush()
    }

    private fun onReceived(cid: String) {
        receivedTimers.remove(cid)?.cancel()
        val m = queue[cid] ?: return
        if (m.state == OutState.SENDING || m.state == OutState.QUEUED) {
            m.state = OutState.DELIVERED
            persist(m)
            queue.remove(cid)
        }
    }
}
