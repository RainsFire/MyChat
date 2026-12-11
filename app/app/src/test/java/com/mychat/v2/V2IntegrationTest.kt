package com.mychat.v2

import com.mychat.v2.crypto.P256
import com.mychat.v2.crypto.PairingQr
import com.mychat.v2.crypto.SoftwareSigner
import com.mychat.v2.net.ConnState
import com.mychat.v2.net.ConnectionListener
import com.mychat.v2.net.EventStore
import com.mychat.v2.net.ExecutorScheduler
import com.mychat.v2.net.InMemoryOutboxStore
import com.mychat.v2.net.InMemoryPairingStore
import com.mychat.v2.net.OkHttpWsFactory
import com.mychat.v2.net.OutState
import com.mychat.v2.net.V2Connection
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test
import java.io.BufferedReader
import java.io.File
import java.io.Writer
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit

/**
 * 跨语言集成测试：Kotlin V2Connection（OkHttp）↔ 真实 relay ↔ 真实 Node v2 Agent（假 SDK，零费用）
 *
 * 由 relay/test/v2-harness.js 启动 relay 和 Agent。没有 node 或依赖时跳过（不算失败）。
 */
class V2IntegrationTest {
    private lateinit var proc: Process
    private lateinit var toHarness: Writer
    private val fromHarness = LinkedBlockingQueue<JSONObject>()
    private lateinit var ready: JSONObject

    private val sched = ExecutorScheduler()
    private val states = CopyOnWriteArrayList<ConnState>()
    private val committed = CopyOnWriteArrayList<JSONObject>()
    private val transients = CopyOnWriteArrayList<JSONObject>()
    private val outbox = InMemoryOutboxStore()
    private val store = object : EventStore {
        @Volatile override var lastSeq = 0L
        @Volatile override var epoch: String? = null
        override fun commit(event: JSONObject, seq: Long) {
            committed.add(event)
            lastSeq = seq
        }
        override fun reset(epoch: String) {
            lastSeq = 0
            this.epoch = epoch
        }
    }
    private lateinit var conn: V2Connection

    private fun repoRoot(): File {
        var dir: File? = File("").absoluteFile
        while (dir != null && !File(dir, "relay/test/v2-harness.js").exists()) dir = dir.parentFile
        return dir ?: error("找不到仓库根目录")
    }

    private fun node(): String? = listOf("node", "/opt/homebrew/bin/node", "/usr/local/bin/node").firstOrNull {
        try {
            ProcessBuilder(it, "--version").start().waitFor(5, TimeUnit.SECONDS)
        } catch (e: Exception) {
            false
        }
    }

    @Before
    fun setUp() {
        val node = node()
        assumeTrue("没有 node，跳过集成测试", node != null)
        val root = repoRoot()
        assumeTrue("agent 依赖未安装", File(root, "agent/node_modules/ws").exists())
        val pb = ProcessBuilder(node, "relay/test/v2-harness.js").directory(root).redirectError(ProcessBuilder.Redirect.INHERIT)
        pb.environment()["HARNESS_PORT"] = (19100 + java.util.Random().nextInt(800)).toString()
        pb.environment().remove("ANTHROPIC_API_KEY")
        proc = pb.start()
        toHarness = proc.outputStream.bufferedWriter()
        Thread {
            val r: BufferedReader = proc.inputStream.bufferedReader()
            while (true) {
                val line = r.readLine() ?: break
                try {
                    fromHarness.put(JSONObject(line))
                } catch (e: Exception) { /* 日志行 */ }
            }
        }.apply { isDaemon = true }.start()
        ready = next("ready", 30)

        conn = V2Connection(
            SoftwareSigner(P256.generate()), InMemoryPairingStore(), store, outbox, sched, OkHttpWsFactory(),
            object : ConnectionListener {
                override fun onState(state: ConnState, detail: String?) { states.add(state) }
                override fun onTransient(event: JSONObject) { transients.add(event) }
            },
        )
        conn.setCredentials(ready.getString("username"), ready.getString("password"), "Kotlin-Test")
    }

    @After
    fun tearDown() {
        if (::conn.isInitialized) conn.disconnect()
        if (::proc.isInitialized) {
            toHarness.close()
            if (!proc.waitFor(10, TimeUnit.SECONDS)) proc.destroyForcibly()
        }
        sched.shutdown()
    }

    private fun cmd(o: JSONObject) {
        toHarness.write(o.toString() + "\n")
        toHarness.flush()
    }

    private fun next(event: String, sec: Long = 10): JSONObject {
        val end = System.currentTimeMillis() + sec * 1000
        while (true) {
            val left = end - System.currentTimeMillis()
            check(left > 0) { "等待 harness 事件 $event 超时" }
            val m = fromHarness.poll(left, TimeUnit.MILLISECONDS) ?: continue
            if (m.optString("event") == event) return m
        }
    }

    private fun waitUntil(what: String, sec: Long = 10, pred: () -> Boolean) {
        val end = System.currentTimeMillis() + sec * 1000
        while (!pred()) {
            check(System.currentTimeMillis() < end) { "等待超时：$what（状态 ${conn.state}，历史 $states）" }
            Thread.sleep(20)
        }
    }

    private fun committedOf(type: String) = committed.filter { it.optString("type") == type }

    private fun pairAndConnect() {
        cmd(JSONObject().put("cmd", "pair").put("answer", true))
        val qr = next("qr").getJSONObject("qr")
        conn.pair(PairingQr.parse(qr.toString()))
        assertEquals("PAIRED", next("paired", 15).getString("state"))
        waitUntil("CONNECTED", 15) { conn.state == ConnState.CONNECTED }
    }

    @Test
    fun pair_handshake_resume_chat_reconnectReplay() {
        // 1. 扫码配对 → 自动连接 → 握手 → resume（首次 reset=true）
        pairAndConnect()
        assertTrue(states.containsAll(listOf(ConnState.PAIRING, ConnState.CONNECTING, ConnState.AUTHENTICATING, ConnState.HANDSHAKING, ConnState.RESUMING, ConnState.CONNECTED)))
        assertTrue(transients.any { it.optString("type") == "resume_done" && it.optBoolean("reset") })
        assertTrue(store.epoch!!.isNotEmpty())

        // 2. 新建会话 + 发消息（假 SDK）：received → turn_complete
        val cwd = File(ready.getString("home"), "proj").path
        val createCid = conn.send(JSONObject().put("type", "session_create").put("cwd", cwd))
        waitUntil("session_created") { committedOf("session_created").isNotEmpty() }
        val sid = committedOf("session_created").single().getString("sid")
        assertEquals(createCid, committedOf("session_created").single().getString("cid"))
        val msgCid = conn.send(JSONObject().put("type", "user_message").put("sid", sid).put("text", "你好"))
        waitUntil("turn_complete", 15) { committedOf("turn_complete").any { it.getJSONArray("cids").toString().contains(msgCid) } }
        assertEquals(OutState.DELIVERED, outbox.rows[msgCid]!!.state)
        assertEquals("completed", committedOf("turn_complete").last().getString("outcome"))
        assertTrue(committedOf("assistant_block").isNotEmpty() || committed.any { it.optString("type") == "assistant_delta" })

        // 3. 断开期间 Agent 产生的事件，重连后通过 resume 补齐（reset=false），没有重复
        val seqBefore = store.lastSeq
        conn.disconnect()
        waitUntil("DISCONNECTED") { conn.state == ConnState.DISCONNECTED }
        Thread.sleep(300) // 等 Agent 发现对端离线
        cmd(JSONObject().put("cmd", "emit").put("msg", JSONObject().put("type", "agent_notice").put("sid", JSONObject.NULL).put("text", "离线期间的事件")))
        next("emitted")
        conn.connect()
        waitUntil("重连 CONNECTED", 15) { conn.state == ConnState.CONNECTED }
        waitUntil("补齐离线事件") { committedOf("agent_notice").isNotEmpty() }
        assertEquals(1, committedOf("agent_notice").size)
        assertTrue(store.lastSeq > seqBefore)
        assertTrue(transients.last { it.optString("type") == "resume_done" }.optBoolean("reset").not())
        val seqs = committed.map { it.getLong("seq") }
        assertEquals("seq 严格递增、无重复", seqs.sorted().distinct(), seqs)

        // 4. 加密通道上的 ping/pong 与 dir_list
        conn.send(JSONObject().put("type", "dir_list").put("path", "~"))
        waitUntil("dir_list_result") { committedOf("dir_list_result").isNotEmpty() }
        assertTrue(committedOf("dir_list_result").single().getJSONArray("entries").toString().contains("proj"))
    }

    @Test
    fun pairRejectedAtTerminal_staysUnpaired() {
        cmd(JSONObject().put("cmd", "pair").put("answer", false))
        conn.pair(PairingQr.parse(next("qr").getJSONObject("qr").toString()))
        assertEquals("REJECTED", next("paired", 15).getString("state"))
        waitUntil("UNPAIRED") { conn.state == ConnState.UNPAIRED && states.size > 1 }
    }
}
