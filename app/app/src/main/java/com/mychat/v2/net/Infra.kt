package com.mychat.v2.net

import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit

/**
 * 连接层的外部依赖：定时器、WebSocket、持久化。全部是接口，单元测试用假实现（假时钟），
 * 生产用 [ExecutorScheduler] + [OkHttpWsFactory] + Room。
 */

fun interface Cancellable {
    fun cancel()
}

/** 连接层所有状态都只在这一个线程上读写 */
interface Scheduler {
    fun now(): Long
    fun post(task: () -> Unit)
    fun schedule(delayMs: Long, task: () -> Unit): Cancellable
}

class ExecutorScheduler(
    private val exec: ScheduledExecutorService = Executors.newSingleThreadScheduledExecutor { r -> Thread(r, "mychat-v2-conn").apply { isDaemon = true } },
) : Scheduler {
    override fun now() = System.currentTimeMillis()
    override fun post(task: () -> Unit) {
        exec.execute(task)
    }
    override fun schedule(delayMs: Long, task: () -> Unit): Cancellable {
        val f = exec.schedule(task, delayMs, TimeUnit.MILLISECONDS)
        return Cancellable { f.cancel(false) }
    }
    fun shutdown() = exec.shutdownNow()
}

interface WsListener {
    fun onOpen()
    fun onMessage(text: String)
    /** 连接关闭或失败；失败时 code = -1 */
    fun onClosed(code: Int)
}

interface WsSocket {
    fun send(text: String): Boolean
    fun close()
}

fun interface WsFactory {
    fun open(url: String, listener: WsListener): WsSocket
}

class OkHttpWsFactory(private val client: OkHttpClient = OkHttpClient.Builder().pingInterval(0, TimeUnit.SECONDS).build()) : WsFactory {
    override fun open(url: String, listener: WsListener): WsSocket {
        val ws = client.newWebSocket(
            Request.Builder().url(url).build(),
            object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) = listener.onOpen()
                override fun onMessage(webSocket: WebSocket, text: String) = listener.onMessage(text)
                override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                    webSocket.close(1000, null)
                    listener.onClosed(code)
                }
                override fun onClosed(webSocket: WebSocket, code: Int, reason: String) = listener.onClosed(code)
                override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) = listener.onClosed(-1)
            },
        )
        return object : WsSocket {
            override fun send(text: String) = ws.send(text)
            override fun close() {
                ws.close(1000, null)
            }
        }
    }
}

/** 配对结果：握手时用 macPub 验证 Mac */
data class PairedMac(val macPub: ByteArray, val relayUrl: String)

interface PairingStore {
    fun load(): PairedMac?
    fun save(p: PairedMac)
    fun clear()
}

/**
 * Agent → App 的持久事件。实现方必须把"应用事件"和"更新 lastSeq"放在同一个数据库事务里（5.3）。
 */
interface EventStore {
    val lastSeq: Long
    val epoch: String?
    /** 应用一条带 seq 的事件，并把 lastSeq 设为 seq */
    fun commit(event: org.json.JSONObject, seq: Long)
    /** epoch 变了：lastSeq 清零、保存新 epoch、清空 answered_requests；之后对所有会话重新 session_open */
    fun reset(epoch: String)
}

enum class OutState { QUEUED, SENDING, DELIVERED, FAILED, WITHDRAWN }

/** App → Agent 发件箱里的一条消息（11.8 的连接层部分；PROCESSING 之后由聊天层根据 turn 事件维护） */
data class OutMsg(val cid: String, val json: String, var state: OutState = OutState.QUEUED, var attempts: Int = 0, val createdAt: Long = 0)

interface OutboxStore {
    fun load(): List<OutMsg>
    fun save(m: OutMsg)
}

class InMemoryPairingStore(private var p: PairedMac? = null) : PairingStore {
    override fun load() = p
    override fun save(p: PairedMac) {
        this.p = p
    }
    override fun clear() {
        p = null
    }
}

class InMemoryOutboxStore : OutboxStore {
    val rows = LinkedHashMap<String, OutMsg>()
    override fun load() = rows.values.map { it.copy() }
    override fun save(m: OutMsg) {
        rows[m.cid] = m.copy()
    }
}
