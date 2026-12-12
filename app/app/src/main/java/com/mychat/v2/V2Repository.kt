package com.mychat.v2

import com.mychat.v2.crypto.PairingQr
import com.mychat.v2.crypto.Signer
import com.mychat.v2.data.RequestEntity
import com.mychat.v2.data.V2Store
import com.mychat.v2.net.ConnState
import com.mychat.v2.net.ConnectionListener
import com.mychat.v2.net.OutMsg
import com.mychat.v2.net.Scheduler
import com.mychat.v2.net.V2Connection
import com.mychat.v2.net.WsFactory
import com.mychat.v2.notify.NoopNotifier
import com.mychat.v2.notify.Notifier
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.withTimeout
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

/**
 * v2 仓库：界面只和这一层打交道。
 *
 * - 连接状态、会话实时状态（status）用 StateFlow 暴露；聊天内容、审批、设置确认从 Room 的 Flow 读。
 * - 请求类消息（dir_list、model_list、settings_info …）用 [request] 挂起等待同 cid 的结果。
 * - epoch 变化（reset）或 outbox 溢出（gap）时自动重新加载受影响会话的历史（5.3）。
 */
class V2Repository(
    identity: Signer,
    val store: V2Store,
    private val sched: Scheduler,
    ws: WsFactory,
) : ConnectionListener {

    data class Conn(val state: ConnState, val detail: String? = null)

    private val _conn = MutableStateFlow(Conn(ConnState.DISCONNECTED))
    val connection: StateFlow<Conn> = _conn

    /** sid → 最新的 status 事件（11.4 会话状态、mode、model、busy、queued、pendingApprovals） */
    private val _status = MutableStateFlow<Map<String, JSONObject>>(emptyMap())
    val status: StateFlow<Map<String, JSONObject>> = _status

    private val _pong = MutableSharedFlow<JSONObject>(extraBufferCapacity = 16)
    val transients: SharedFlow<JSONObject> = _pong

    private val waiters = ConcurrentHashMap<String, CompletableDeferred<JSONObject>>()

    val conn = V2Connection(identity, store.pairing, store, store.outbox, sched, ws, this)

    init {
        store.onCommitted = ::onCommitted
    }

    // ---------------- 通知（NT-01 / NT-02） ----------------

    @Volatile
    var notifier: Notifier = NoopNotifier

    /** 应用内更新；由 V2Module 装配（需要 Context） */
    var updater: com.mychat.v2.update.AppUpdater? = null
    private val bg = kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.SupervisorJob() + kotlinx.coroutines.Dispatchers.IO)

    /** 连上后检查一次更新（失败不提示，下次连上再查） */
    fun checkUpdate() {
        val u = updater ?: return
        bg.launch { runCatching { u.check() } }
    }

    /** 给 AppUpdater 用的传输层：走现有的加密通道 */
    val updateTransport = object : com.mychat.v2.update.AppUpdater.Transport {
        override suspend fun check() = request(JSONObject().put("type", "update_check"))
        override suspend fun chunk(sha256: String, offset: Long, length: Int) =
            request(JSONObject().put("type", "update_chunk").put("sha256", sha256).put("offset", offset).put("length", length), timeoutMs = 30_000)
    }

    /** App 界面是否在前台；前台时不弹通知（FT-19），由 ProcessLifecycleOwner 更新 */
    @Volatile
    var appVisible = false
        private set

    /** 正在看的会话：回到前台时清掉它的回复通知 */
    @Volatile
    private var viewingSid: String? = null

    fun setVisible(visible: Boolean) {
        appVisible = visible
        if (visible) viewingSid?.let { notifier.cancelReply(it) }
    }

    fun setViewing(sid: String?) {
        viewingSid = sid
        if (appVisible && sid != null) notifier.cancelReply(sid)
    }

    private fun sessionTitle(sid: String?): String {
        val s = sid?.let { store.db().dao().session(it) } ?: return "MyChat"
        return s.title?.takeIf { it.isNotBlank() } ?: s.cwd?.substringAfterLast('/')?.takeIf { it.isNotBlank() } ?: "会话"
    }

    /** 在连接线程上调用（commit 之后） */
    private fun notifyFor(e: JSONObject) {
        val sid = e.optString("sid").takeIf { it.isNotEmpty() && it != "null" }
        when (e.optString("type")) {
            "turn_complete" -> if (!appVisible && sid != null && e.optString("outcome") == "completed") {
                notifier.reply(sid, sessionTitle(sid), com.mychat.v2.notify.NotifyText.preview(store.db().dao().lastText(sid)?.text))
            }
            "permission_request", "question_request" -> if (!appVisible) {
                store.db().dao().request(e.optString("reqId"))?.takeIf { it.state == "pending" }?.let { notifier.request(it, sessionTitle(it.sid)) }
            }
            "request_cancelled" -> notifier.cancelRequest(e.optString("reqId"))
            "update_available" -> updater?.onInfo(e.optJSONObject("update"))?.let { if (!appVisible) notifier.update(it.versionName) }
        }
    }

    // ---------------- ConnectionListener ----------------

    override fun onState(state: ConnState, detail: String?) {
        _conn.value = Conn(state, detail)
    }

    override fun onTransient(event: JSONObject) {
        when (event.optString("type")) {
            "status" -> {
                val sid = event.optString("sid")
                if (sid.isNotEmpty()) _status.value = _status.value + (sid to event)
            }
            "resume_done" -> {
                // 首次连接或 epoch 变化：拉会话列表，再逐个重新加载历史
                if (event.optBoolean("reset")) reloadAll()
                checkUpdate()
            }
        }
        // 临时消息的应答（例如更新包分块）也按 cid 交给等待者
        event.optString("cid").takeIf { it.isNotEmpty() }?.let { waiters.remove(it)?.complete(event) }
        _pong.tryEmit(event)
    }

    override fun onOutbox(msg: OutMsg) {}

    private fun onCommitted(e: JSONObject) {
        try {
            notifyFor(e)
        } catch (t: Exception) {
            // 通知失败不能影响消息处理
        }
        when (e.optString("type")) {
            "gap" -> e.optJSONArray("sids")?.let { a -> for (i in 0 until a.length()) openSession(a.getString(i)) }
            "session_list_result" -> if (e.optString("cid") in reloadCids) {
                reloadCids.remove(e.optString("cid"))
                e.optJSONArray("sessions")?.let { a -> for (i in 0 until a.length()) openSession(a.getJSONObject(i).getString("sid")) }
            }
        }
        val cid = e.optString("cid")
        if (cid.isNotEmpty() && e.optString("type") != "received") waiters.remove(cid)?.complete(e)
    }

    private val reloadCids = ConcurrentHashMap.newKeySet<String>()

    private fun reloadAll() {
        reloadCids.add(conn.send(JSONObject().put("type", "session_list")))
    }

    // ---------------- 连接 ----------------

    fun setCredentials(username: String, password: String, deviceName: String) = conn.setCredentials(username, password, deviceName)
    fun pair(qr: PairingQr) = conn.pair(qr)
    fun connect() = conn.connect()
    fun disconnect() = conn.disconnect()
    fun unpair() = conn.unpair()
    fun onNetworkAvailable() = conn.onNetworkAvailable()

    // ---------------- 请求 / 应答 ----------------

    /** 发送请求并等待同 cid 的结果（*_result、session_created、session_history 或 error） */
    suspend fun request(msg: JSONObject, timeoutMs: Long = 30_000): JSONObject {
        val cid = UUID.randomUUID().toString()
        val d = CompletableDeferred<JSONObject>()
        waiters[cid] = d
        conn.send(msg.put("cid", cid))
        return try {
            withTimeout(timeoutMs) { d.await() }
        } finally {
            waiters.remove(cid)
        }
    }

    suspend fun listDir(path: String) = request(JSONObject().put("type", "dir_list").put("path", path))
    suspend fun createDir(parent: String, name: String) = request(JSONObject().put("type", "dir_create").put("path", parent).put("name", name))
    suspend fun modelList() = request(JSONObject().put("type", "model_list"))
    suspend fun settingsInfo() = request(JSONObject().put("type", "settings_info"))
    suspend fun createSession(cwd: String, model: String? = null, mode: String? = null, title: String? = null): String {
        val r = request(JSONObject().put("type", "session_create").put("cwd", cwd).putOpt("model", model).putOpt("mode", mode).putOpt("title", title))
        if (r.optString("type") == "error") throw V2Error(r.optString("code"), r.optString("message"))
        return r.getString("sid")
    }

    /** 删除会话：Mac 端关闭并删除索引，收到 session_deleted 后本地数据随之删除；只读的 v1 历史只删本地 */
    suspend fun deleteSession(sid: String, localOnly: Boolean = false) {
        if (localOnly) {
            val done = CompletableDeferred<Unit>()
            sched.post { store.db().dao().deleteSession(sid); done.complete(Unit) }
            done.await()
            return
        }
        val r = request(JSONObject().put("type", "session_delete").put("sid", sid))
        if (r.optString("type") == "error") {
            // Mac 上已经没有这个会话了：本地照样删掉
            if (r.optString("code") == "session_not_found") return deleteSession(sid, localOnly = true)
            throw V2Error(r.optString("code"), r.optString("message"))
        }
    }

    // ---------------- 会话与消息 ----------------

    fun openSession(sid: String, before: String? = null) =
        conn.send(JSONObject().put("type", "session_open").put("sid", sid).put("limit", 50).putOpt("before", before))

    /** 发送消息：先在本地显示（QUEUED），再进发件箱 */
    /** images：(mime, base64)；thumbs：本机显示用的缩略图 base64，只存本地，不发出去 */
    fun sendMessage(sid: String, text: String, images: List<Pair<String, String>> = emptyList(), thumbs: List<String> = emptyList()): String {
        val cid = UUID.randomUUID().toString()
        val atts = JSONArray(images.map { (mime, b64) -> JSONObject().put("kind", "image").put("mime", mime).put("data", b64) })
        // 数据库操作都在连接线程上（Room 不允许主线程访问）；先显示再入发件箱，顺序由单线程保证
        val local = if (images.isEmpty()) null else JSONObject().put("images", images.size).put("thumbs", JSONArray(thumbs)).toString()
        sched.post { store.addLocalUserMessage(sid, cid, text, local) }
        conn.send(JSONObject().put("type", "user_message").put("cid", cid).put("sid", sid).put("text", text).put("attachments", atts))
        return cid
    }

    /** 撤回：还没发出就直接撤下；已送达则发 cancel_message（11.8） */
    fun cancelMessage(sid: String, targetCid: String) = sched.post {
        when (store.db().dao().itemByCid(targetCid)?.sendState) {
            "QUEUED", "FAILED" -> conn.withdraw(targetCid)
            "DELIVERED" -> {
                store.markCancelling(targetCid)
                conn.send(JSONObject().put("type", "cancel_message").put("sid", sid).put("targetCid", targetCid))
            }
        }
    }

    fun retry(cid: String) = conn.retry(cid)

    fun interrupt(sid: String, clearQueue: Boolean = false) =
        conn.send(JSONObject().put("type", "interrupt").put("sid", sid).put("clearQueue", clearQueue))

    fun setMode(sid: String, mode: String, approvePending: Boolean = false) =
        conn.send(JSONObject().put("type", "set_mode").put("sid", sid).put("mode", mode).put("approvePending", approvePending))

    fun setModel(sid: String, model: String) = conn.send(JSONObject().put("type", "set_model").put("sid", sid).put("model", model))

    // ---------------- 审批 / 提问 / 设置确认 ----------------

    /** decision：allow | allow_always | deny。inputHash 原样带回，保证批准的就是看到的（3.11） */
    /** confirmBroad：只写工具名的"总是允许"规则（整个工具免审批），用户已二次确认（4.2 / PM-21） */
    fun answerPermission(req: RequestEntity, decision: String, suggestionIndex: Int? = null, message: String? = null, confirmBroad: Boolean = false) {
        val r = JSONObject(req.json)
        val msg = JSONObject().put("type", "permission_response").put("reqId", req.reqId).put("inputHash", r.optString("inputHash"))
            .put("decision", decision).putOpt("suggestionIndex", suggestionIndex).putOpt("message", message)
        if (confirmBroad) msg.put("confirmBroad", true)
        sched.post { store.markAnswered(req.reqId, msg) }
        notifier.cancelRequest(req.reqId)
        conn.send(JSONObject(msg.toString()).put("sid", req.sid ?: JSONObject.NULL))
    }

    /**
     * 通知栏上的"允许 / 拒绝"：按 reqId 找回请求，只处理仍在等待的；
     * 允许只在通知里能完整看清内容时才提供（[com.mychat.v2.notify.NotifyText.permission]），这里再校验一次。
     */
    fun answerFromNotification(reqId: String, allow: Boolean, onDone: (Boolean) -> Unit = {}) = sched.post {
        val req = store.db().dao().request(reqId)
        val ok = req != null && req.state == "pending" && req.kind == "permission" && req.expiresAt > sched.now() &&
            (!allow || com.mychat.v2.notify.NotifyText.permission(req.json).allowInNotification)
        if (ok) answerPermission(req!!, if (allow) "allow" else "deny", message = if (allow) null else "用户在通知栏拒绝")
        else notifier.cancelRequest(reqId)
        onDone(ok)
    }

    fun answerQuestion(req: RequestEntity, answers: JSONObject, response: String? = null) {
        val msg = JSONObject().put("type", "question_response").put("reqId", req.reqId).put("answers", answers).putOpt("response", response)
        sched.post { store.markAnswered(req.reqId, msg) }
        notifier.cancelRequest(req.reqId)
        conn.send(JSONObject(msg.toString()).put("sid", req.sid ?: JSONObject.NULL))
    }

    /** decisions：[{path, sha256, accept}] */
    fun decideSettings(reviewId: String, decisions: JSONArray) {
        sched.post { store.markReviewDecided(reviewId) }
        conn.send(JSONObject().put("type", "settings_decision").put("reviewId", reviewId).put("decisions", decisions))
    }
}

class V2Error(val code: String, message: String) : Exception("$code: $message")
