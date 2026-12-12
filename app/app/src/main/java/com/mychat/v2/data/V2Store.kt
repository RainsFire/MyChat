package com.mychat.v2.data

import android.content.Context
import androidx.room.Database
import androidx.room.Room
import androidx.room.RoomDatabase
import com.mychat.v2.net.EventStore
import com.mychat.v2.net.OutMsg
import com.mychat.v2.net.OutState
import com.mychat.v2.net.OutboxStore
import com.mychat.v2.net.PairedMac
import com.mychat.v2.net.PairingStore
import org.json.JSONArray
import org.json.JSONObject

@Database(
    entities = [
        SyncStateEntity::class, PairingEntity::class, OutboxEntity::class, SessionEntity::class, ChatItemEntity::class,
        TurnEntity::class, RequestEntity::class, SettingsReviewEntity::class, KvEntity::class,
    ],
    version = 1,
    exportSchema = false,
)
abstract class V2Database : RoomDatabase() {
    abstract fun dao(): V2Dao

    companion object {
        const val NAME = "mychat-v2.db"

        fun open(context: Context): V2Database =
            Room.databaseBuilder(context.applicationContext, V2Database::class.java, NAME).build()
    }
}

/**
 * 把连接层需要的三种存储落到 Room（本类即 EventStore；[outbox]、[pairing] 两个属性），
 * 并把 Agent 的持久事件应用成界面数据（5.3：应用事件与更新 lastSeq 在同一事务）。
 *
 * 所有写操作都在连接线程上执行；界面通过 DAO 的 Flow 观察。
 */
class V2Store(
    private val db: V2Database,
    private val now: () -> Long = System::currentTimeMillis,
) : EventStore {
    companion object {
        const val V1_HISTORY_SID = "v1-history"

        /** 用户消息状态只能前进，不能被迟到的事件改回去（11.8） */
        private val RANK = mapOf(
            "QUEUED" to 0, "FAILED" to 0, "SENDING" to 1, "DELIVERED" to 2, "CANCELLING" to 3,
            "PROCESSING" to 4, "DONE" to 5, "REJECTED" to 5, "CANCELLED" to 5, "WITHDRAWN" to 5,
        )
    }

    private val dao = db.dao()

    fun db(): V2Database = db

    /** 提交事务之后回调：*_result 应答、需要重新 session_open 的会话（gap / reset）等交给仓库层 */
    var onCommitted: (JSONObject) -> Unit = {}

    // ---------------- EventStore ----------------

    /** 第一次用到时才读数据库（构造时可能在主线程上） */
    @Volatile
    private var cached: SyncStateEntity? = null
    private var sync: SyncStateEntity
        get() = cached ?: (dao.sync() ?: SyncStateEntity(lastSeq = 0, epoch = null)).also { cached = it }
        set(v) {
            cached = v
        }

    override val lastSeq: Long get() = sync.lastSeq
    override val epoch: String? get() = sync.epoch

    override fun commit(event: JSONObject, seq: Long) {
        db.runInTransaction {
            apply(event)
            val s = sync.copy(lastSeq = seq)
            dao.putSync(s)
            sync = s
        }
        onCommitted(event)
    }

    override fun reset(epoch: String) {
        db.runInTransaction {
            val s = SyncStateEntity(lastSeq = 0, epoch = epoch)
            dao.putSync(s)
            dao.clearRequests()
            sync = s
        }
    }

    // ---------------- OutboxStore ----------------

    val outbox: OutboxStore = object : OutboxStore {
        override fun load(): List<OutMsg> = dao.outboxPending().map { OutMsg(it.cid, it.json, OutState.valueOf(it.state), it.attempts, it.createdAt) }

        override fun save(m: OutMsg) {
            db.runInTransaction {
                if (m.state == OutState.DELIVERED || m.state == OutState.WITHDRAWN) {
                    dao.deleteOutbox(m.cid)
                } else {
                    dao.putOutbox(OutboxEntity(m.cid, m.json, m.state.name, m.attempts, m.createdAt))
                }
                advance(m.cid, m.state.name, if (m.state == OutState.FAILED) "attempts:${m.attempts}" else null)
            }
        }
    }

    // ---------------- PairingStore ----------------

    val pairing: PairingStore = object : PairingStore {
        override fun load(): PairedMac? = dao.pairing()?.let { PairedMac(it.macPub, it.relayUrl) }
        override fun save(p: PairedMac) = dao.putPairing(PairingEntity(macPub = p.macPub, relayUrl = p.relayUrl, pairedAt = now()))
        override fun clear() = dao.clearPairing()
    }

    // ---------------- 本地操作 ----------------

    /** 用户发出消息：先在聊天里显示（QUEUED），再交给连接层的发件箱 */
    fun addLocalUserMessage(sid: String, cid: String, text: String, imagesJson: String? = null) {
        db.runInTransaction {
            dao.insertItem(ChatItemEntity(sid = sid, kind = "user", ord = nextOrd(sid), text = text, cid = cid, json = imagesJson, sendState = "QUEUED", createdAt = now()))
            touchSession(sid)
        }
    }

    fun markCancelling(cid: String) = db.runInTransaction { advance(cid, "CANCELLING", null) }

    /** 回答审批或提问后记下答案（answered_requests），防止重复作答 */
    fun markAnswered(reqId: String, answer: JSONObject) = db.runInTransaction {
        dao.request(reqId)?.let { dao.putRequest(it.copy(state = "answered", answerJson = answer.toString())) }
    }

    fun markReviewDecided(reviewId: String) = db.runInTransaction {
        dao.review(reviewId)?.let { dao.putReview(it.copy(state = "decided")) }
    }

    /** 设计 7.1：v1 的消息归入一个只读会话。重复调用不会重复导入（cid = "v1-<id>"） */
    fun importV1(messages: List<Triple<String, String, Long>>, ids: List<Long>) = db.runInTransaction {
        if (dao.session(V1_HISTORY_SID) == null) dao.putSession(SessionEntity(V1_HISTORY_SID, title = "v1 历史", readOnly = true, lastActiveAt = messages.maxOfOrNull { it.third } ?: 0))
        messages.forEachIndexed { i, (role, content, at) ->
            dao.insertItem(
                ChatItemEntity(
                    sid = V1_HISTORY_SID, kind = if (role == "user") "user" else "text", ord = at.toDouble(), text = content,
                    cid = "v1-${ids[i]}", sendState = if (role == "user") "DONE" else null, isFinal = true, createdAt = at,
                ),
            )
        }
    }

    // ---------------- 应用事件 ----------------

    private fun nextOrd(sid: String) = (dao.maxOrd(sid) ?: 0.0) + 1

    private fun touchSession(sid: String) {
        val s = dao.session(sid) ?: SessionEntity(sid)
        dao.putSession(s.copy(lastActiveAt = now()))
    }

    /** 送达之前 QUEUED / SENDING / FAILED 之间可以来回切换；送达之后只能前进 */
    private fun advance(cid: String, state: String, note: String?) {
        val item = dao.itemByCid(cid) ?: return
        val pre = setOf("QUEUED", "SENDING", "FAILED")
        val cur = RANK[item.sendState] ?: -1
        val next = RANK[state] ?: return
        if ((item.sendState in pre && state in pre) || next > cur) dao.setSendState(cid, state, note)
    }

    private fun cidsOf(e: JSONObject): List<String> = e.optJSONArray("cids")?.let { a -> (0 until a.length()).map { a.getString(it) } } ?: emptyList()

    private fun apply(e: JSONObject) {
        val sid = e.optString("sid").takeIf { it.isNotEmpty() && it != "null" }
        when (e.optString("type")) {
            "received" -> advance(e.optString("cid"), "DELIVERED", null)

            "session_created" -> {
                val old = dao.session(e.getString("sid")) ?: SessionEntity(e.getString("sid"))
                // 新版 Agent 会带上会话信息（Mac 上新建的会话手机端也能直接显示目录、模式）
                val info = e.optJSONObject("session")
                dao.putSession(
                    if (info == null) old.copy(lastActiveAt = now())
                    else old.copy(title = info.str("title") ?: old.title, cwd = info.str("cwd") ?: old.cwd, model = info.str("model") ?: old.model, mode = info.str("mode") ?: old.mode, lastActiveAt = now()),
                )
            }

            // Mac 上发出的消息（例如由 Mac 上的 Claude 指挥会话）：手机没有这条，补一个已送达的用户消息
            "user_echo" -> {
                val cid = e.optString("cid")
                if (sid != null && cid.isNotEmpty() && dao.itemByCid(cid) == null) {
                    dao.insertItem(ChatItemEntity(sid = sid, kind = "user", ord = nextOrd(sid), text = e.optString("text"), cid = cid, sendState = "DELIVERED", createdAt = now()))
                    touchSession(sid)
                }
            }

            "session_deleted" -> sid?.let { dao.deleteSession(it) }

            "session_list_result" -> {
                val arr = e.optJSONArray("sessions") ?: JSONArray()
                // Mac 上已经没有的会话（在别处删掉了）本地也删掉；只读的 v1 历史只在本机，保留
                val alive = (0 until arr.length()).map { arr.getJSONObject(it).getString("sid") }.toSet()
                dao.sessions().filter { !it.readOnly && it.sid !in alive }.forEach { dao.deleteSession(it.sid) }
                for (i in 0 until arr.length()) {
                    val s = arr.getJSONObject(i)
                    val old = dao.session(s.getString("sid"))
                    dao.putSession(
                        SessionEntity(
                            sid = s.getString("sid"), title = s.str("title"), cwd = s.str("cwd"),
                            model = s.str("model"), mode = s.str("mode"),
                            lastActiveAt = s.optLong("lastActiveAt", old?.lastActiveAt ?: 0),
                        ),
                    )
                }
            }

            "session_history" -> applyHistory(e)

            "turn_start" -> {
                val turnId = e.getString("turnId")
                dao.putTurn(TurnEntity(turnId, sid ?: "", JSONArray(cidsOf(e)).toString(), startedAt = now()))
                cidsOf(e).forEach { advance(it, "PROCESSING", null) }
                if (sid != null) touchSession(sid)
            }

            "assistant_delta", "assistant_block" -> {
                if (sid == null) return
                val turnId = e.getString("turnId")
                val no = e.getInt("blockNo")
                val old = dao.block(sid, turnId, no)
                val isBlock = e.optString("type") == "assistant_block"
                if (old?.isFinal == true) return // 已完成的块不再被增量改动
                val text = if (isBlock) e.optString("text") else (old?.text ?: "") + e.optString("text")
                dao.putItem(
                    (old ?: ChatItemEntity(sid = sid, kind = "text", ord = nextOrd(sid), turnId = turnId, blockNo = no, createdAt = now()))
                        .copy(text = text, isFinal = isBlock && e.optBoolean("final", false)),
                )
            }

            "tool_start" -> {
                if (sid == null) return
                val id = e.getString("toolUseId")
                if (dao.tool(id) != null) return
                dao.insertItem(
                    ChatItemEntity(
                        sid = sid, kind = "tool", ord = nextOrd(sid), turnId = e.optString("turnId"), toolUseId = id, text = e.optString("name"),
                        json = JSONObject().put("name", e.optString("name")).put("input", e.opt("input")).toString(), createdAt = now(),
                    ),
                )
            }

            "tool_result" -> {
                val old = dao.tool(e.getString("toolUseId")) ?: return
                val j = JSONObject(old.json ?: "{}").put("isError", e.optBoolean("isError")).put("summary", e.optString("summary"))
                if (e.has("diff")) j.put("diff", e.get("diff"))
                dao.putItem(old.copy(json = j.toString(), isFinal = true))
            }

            "turn_complete" -> {
                val outcome = e.optString("outcome")
                val turnId = e.optString("turnId").takeIf { it.isNotEmpty() && it != "null" }
                if (turnId != null) dao.turn(turnId)?.let { dao.putTurn(it.copy(outcome = outcome)) }
                val state = when (outcome) {
                    "rejected" -> "REJECTED"
                    "cancelled" -> "CANCELLED"
                    else -> "DONE"
                }
                val note = when (outcome) {
                    "completed" -> null
                    "rejected" -> e.optString("reason").ifEmpty { "rejected" }
                    else -> outcome
                }
                cidsOf(e).forEach { advance(it, state, note) }
            }

            "permission_request", "question_request" -> {
                val reqId = e.getString("reqId")
                if (dao.request(reqId) != null) return // 重放：已有（可能已作答）
                dao.putRequest(
                    RequestEntity(
                        reqId = reqId, sid = sid, kind = if (e.optString("type") == "permission_request") "permission" else "question",
                        json = e.toString(), state = "pending", expiresAt = now() + e.optLong("expiresInSec", 1800) * 1000, createdAt = now(),
                    ),
                )
            }

            "request_cancelled" -> {
                val r = dao.request(e.getString("reqId")) ?: return
                if (r.state == "pending") dao.putRequest(r.copy(state = "cancelled", cancelReason = e.optString("reason")))
            }

            "settings_review" -> {
                val id = e.getString("reviewId")
                if (dao.review(id) == null) dao.putReview(SettingsReviewEntity(id, sid, e.toString(), "pending", now()))
            }


            "error" -> {
                val cid = e.optString("cid")
                if (cid.isNotEmpty()) advance(cid, "REJECTED", e.optString("code"))
                if (sid != null && cid.isEmpty()) {
                    dao.insertItem(ChatItemEntity(sid = sid, kind = "system", ord = nextOrd(sid), text = e.optString("message"), note = e.optString("code"), createdAt = now()))
                }
            }

            "agent_notice" -> if (sid != null) {
                dao.insertItem(ChatItemEntity(sid = sid, kind = "system", ord = nextOrd(sid), text = e.optString("text"), createdAt = now()))
            }

            else -> {} // gap / *_result 等：由 onCommitted 交给仓库层
        }
    }

    /**
     * session_history：没有 before 时整页替换已加载的内容（保留尚未送达的本地消息）；
     * 有 before 时是更早的一页，插到最前面。
     */
    private fun applyHistory(e: JSONObject) {
        val sid = e.getString("sid")
        val msgs = e.optJSONArray("messages") ?: JSONArray()
        val older = !e.isNull("before") && e.optString("before").isNotEmpty()
        var ord: Double
        if (older) {
            ord = (dao.minOrd(sid) ?: 0.0) - countParts(msgs) - 1
        } else {
            dao.clearLoaded(sid)
            ord = -countParts(msgs).toDouble() - 1 // 保留下来的本地消息在后面
        }
        if (dao.session(sid) == null) dao.putSession(SessionEntity(sid, lastActiveAt = now()))
        for (i in 0 until msgs.length()) {
            val m = msgs.getJSONObject(i)
            val uuid = m.getString("uuid")
            val user = m.optString("role") == "user"
            val blocks = m.optJSONArray("blocks") ?: JSONArray()
            for (j in 0 until blocks.length()) {
                val b = blocks.getJSONObject(j)
                ord += 1
                when (b.optString("type")) {
                    "text" -> dao.insertItem(
                        ChatItemEntity(sid = sid, kind = if (user) "user" else "text", ord = ord, text = b.optString("text"), uuid = uuid, part = j, isFinal = true, sendState = if (user) "DONE" else null),
                    )
                    "image" -> dao.insertItem(ChatItemEntity(sid = sid, kind = "image", ord = ord, uuid = uuid, part = j, json = JSONObject(b.toString()).put("user", user).toString(), isFinal = true))
                    "tool_use" -> dao.insertItem(
                        ChatItemEntity(
                            sid = sid, kind = "tool", ord = ord, uuid = uuid, part = j, toolUseId = b.optString("toolUseId"), text = b.optString("name"),
                            json = JSONObject().put("name", b.optString("name")).put("input", b.opt("input")).toString(),
                        ),
                    )
                    "tool_result" -> {
                        ord -= 1
                        val t = dao.tool(b.optString("toolUseId")) ?: continue
                        dao.putItem(t.copy(json = JSONObject(t.json ?: "{}").put("isError", b.optBoolean("isError")).put("summary", b.optString("summary")).toString(), isFinal = true))
                    }
                }
            }
        }
    }

    private fun countParts(msgs: JSONArray): Int = (0 until msgs.length()).sumOf { msgs.getJSONObject(it).optJSONArray("blocks")?.length() ?: 0 }
}

/** JSON 的 null / 缺失 / 空串都当作 null（optString 会把 null 变成字符串 "null"） */
private fun JSONObject.str(key: String): String? = if (isNull(key)) null else optString(key).ifEmpty { null }
