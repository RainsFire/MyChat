package com.mychat.v2

import android.app.Application
import androidx.room.Room
import com.mychat.v2.data.V2Database
import com.mychat.v2.data.V2Store
import com.mychat.v2.net.OutMsg
import com.mychat.v2.net.OutState
import com.mychat.v2.net.PairedMac
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import com.mychat.v2.data.SessionEntity
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

/**
 * v2 本地数据层（7.1）：事件应用成界面数据、lastSeq 同一事务、发件箱与消息状态（11.8）、配对、v1 导入。
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class V2StoreTest {
    private lateinit var db: V2Database
    private lateinit var store: V2Store
    private var clock = 1_000L
    private var seq = 0L
    private val sid = "11111111-1111-4111-8111-111111111111"

    @Before
    fun setUp() {
        db = Room.inMemoryDatabaseBuilder(RuntimeEnvironment.getApplication(), V2Database::class.java).allowMainThreadQueries().build()
        store = V2Store(db) { clock }
    }

    @After
    fun tearDown() = db.close()

    private fun ev(type: String, vararg kv: Pair<String, Any?>): JSONObject {
        val o = JSONObject().put("v", 2).put("type", type).put("sid", sid)
        kv.forEach { (k, v) -> o.put(k, v ?: JSONObject.NULL) }
        return o
    }

    private fun commit(e: JSONObject) {
        e.put("seq", ++seq)
        store.commit(e, seq)
    }

    private fun items() = db.dao().items(sid)
    private fun stateOf(cid: String) = db.dao().itemByCid(cid)!!.sendState

    @Test
    fun lastSeqPersistedAndSurvivesReopen_resetClearsRequests() {
        commit(ev("session_created", "cid" to "c0"))
        commit(ev("permission_request", "reqId" to "r1", "toolName" to "Bash", "input" to JSONObject(), "expiresInSec" to 60))
        assertEquals(2, store.lastSeq)
        assertEquals(2, V2Store(db).lastSeq) // 重新打开
        store.reset("EP2")
        assertEquals(0, store.lastSeq)
        assertEquals("EP2", V2Store(db).epoch)
        assertNull(db.dao().request("r1"))
    }

    @Test
    fun sessionDeleted_removesLocalData_listPrunesSessionsGoneFromMac() {
        val other = "22222222-2222-4222-8222-222222222222"
        commit(ev("session_created", "cid" to "c0"))
        commit(ev("session_created", "cid" to "c00").put("sid", other))
        store.addLocalUserMessage(sid, "c1", "你好")
        commit(ev("permission_request", "reqId" to "r1", "toolName" to "Bash", "input" to JSONObject(), "expiresInSec" to 60))
        commit(ev("session_deleted", "cid" to "c2"))
        assertNull(db.dao().session(sid))
        assertTrue(items().isEmpty())
        assertNull(db.dao().request("r1"))
        assertTrue(db.dao().session(other) != null) // 别的会话不受影响
        // 会话列表里没有了的会话（在别处删除）本地也删掉；只读的 v1 历史保留
        db.dao().putSession(SessionEntity("v1", title = "v1 历史", readOnly = true))
        commit(ev("session_list_result", "cid" to "c3", "sessions" to JSONArray()))
        assertNull(db.dao().session(other))
        assertTrue(db.dao().session("v1") != null)
    }

    @Test
    fun macOriginatedSessionAndMessage_showOnPhone() {
        val info = JSONObject().put("sid", sid).put("title", "[Claude] 评测").put("cwd", "/Users/a/eval").put("mode", "bypassPermissions").put("model", "glm-5.3")
        commit(ev("session_created", "cid" to JSONObject.NULL, "session" to info))
        val s = db.dao().session(sid)!!
        assertEquals("[Claude] 评测", s.title)
        assertEquals("/Users/a/eval", s.cwd)
        assertEquals("bypassPermissions", s.mode)
        commit(ev("user_echo", "cid" to "m1", "text" to "[Claude] 任务 1", "origin" to "mac"))
        commit(ev("user_echo", "cid" to "m1", "text" to "[Claude] 任务 1", "origin" to "mac")) // 重放不重复
        val u = items().filter { it.kind == "user" }
        assertEquals(1, u.size)
        assertEquals("[Claude] 任务 1", u[0].text)
        assertEquals("DELIVERED", u[0].sendState)
        commit(ev("turn_start", "turnId" to "t1", "cids" to JSONArray().put("m1")))
        assertEquals("PROCESSING", items().first { it.kind == "user" }.sendState)
    }

    @Test
    fun commitIsAtomic_failingEventDoesNotAdvanceLastSeq() {
        commit(ev("session_created", "cid" to "c0"))
        try {
            store.commit(ev("turn_start", "seq" to 2), 2) // 缺 turnId → 抛异常
        } catch (e: Exception) { /* expected */ }
        assertEquals(1, store.lastSeq)
        assertEquals(1, V2Store(db).lastSeq)
    }

    @Test
    fun userMessage_fullLifecycle_QUEUED_SENDING_DELIVERED_PROCESSING_DONE() {
        store.addLocalUserMessage(sid, "c1", "你好")
        assertEquals("QUEUED", stateOf("c1"))
        store.outbox.save(OutMsg("c1", "{}", OutState.SENDING))
        assertEquals("SENDING", stateOf("c1"))
        commit(ev("received", "cid" to "c1"))
        store.outbox.save(OutMsg("c1", "{}", OutState.DELIVERED))
        assertEquals("DELIVERED", stateOf("c1"))
        assertTrue(store.outbox.load().isEmpty()) // 已送达的从发件箱删除
        commit(ev("turn_start", "turnId" to "t1", "cids" to JSONArray(listOf("c1"))))
        assertEquals("PROCESSING", stateOf("c1"))
        // 迟到的 SENDING（重连时）不能把状态改回去
        store.outbox.save(OutMsg("c1", "{}", OutState.SENDING))
        assertEquals("PROCESSING", stateOf("c1"))
        commit(ev("turn_complete", "turnId" to "t1", "cids" to JSONArray(listOf("c1")), "outcome" to "interrupted"))
        val item = db.dao().itemByCid("c1")!!
        assertEquals("DONE", item.sendState)
        assertEquals("interrupted", item.note)
    }

    @Test
    fun outbox_persistsAcrossRestart_failedAndRetry_rejectedAndCancelled() {
        store.addLocalUserMessage(sid, "c1", "a")
        store.outbox.save(OutMsg("c1", """{"type":"user_message"}""", OutState.QUEUED, createdAt = 5))
        store.outbox.save(OutMsg("c2", """{"type":"session_list"}""", OutState.SENDING, createdAt = 6))
        assertEquals(listOf("c1", "c2"), V2Store(db).outbox.load().map { it.cid })
        store.outbox.save(OutMsg("c1", "{}", OutState.FAILED, attempts = 21))
        assertEquals("FAILED", stateOf("c1"))
        assertEquals("attempts:21", db.dao().itemByCid("c1")!!.note)
        store.outbox.save(OutMsg("c1", "{}", OutState.QUEUED))
        assertEquals("QUEUED", stateOf("c1"))
        // 被拒绝（turn_complete rejected + error）
        store.addLocalUserMessage(sid, "c3", "b")
        commit(ev("turn_complete", "turnId" to null, "cids" to JSONArray(listOf("c3")), "outcome" to "rejected", "reason" to "too_many_active"))
        assertEquals("REJECTED", stateOf("c3"))
        assertEquals("too_many_active", db.dao().itemByCid("c3")!!.note)
        // 撤回
        store.addLocalUserMessage(sid, "c4", "c")
        store.markCancelling("c4")
        commit(ev("turn_complete", "turnId" to null, "cids" to JSONArray(listOf("c4")), "outcome" to "cancelled"))
        assertEquals("CANCELLED", stateOf("c4"))
    }

    @Test
    fun streaming_deltasAppend_blockSnapshotReplaces_finalNotOverwritten() {
        commit(ev("turn_start", "turnId" to "t1", "cids" to JSONArray()))
        commit(ev("assistant_delta", "turnId" to "t1", "blockNo" to 1, "text" to "你"))
        commit(ev("assistant_delta", "turnId" to "t1", "blockNo" to 1, "text" to "好"))
        assertEquals("你好", items().single().text)
        // 重连后的快照：整块替换（重复收到没有副作用）
        commit(ev("assistant_block", "turnId" to "t1", "blockNo" to 1, "text" to "你好，世", "final" to false))
        commit(ev("assistant_block", "turnId" to "t1", "blockNo" to 1, "text" to "你好，世", "final" to false))
        assertEquals("你好，世", items().single().text)
        commit(ev("assistant_delta", "turnId" to "t1", "blockNo" to 1, "text" to "界"))
        commit(ev("assistant_block", "turnId" to "t1", "blockNo" to 1, "text" to "你好，世界", "final" to true))
        commit(ev("assistant_delta", "turnId" to "t1", "blockNo" to 1, "text" to "（迟到）"))
        assertEquals("你好，世界", items().single().text)
        assertTrue(items().single().isFinal)
        // 工具调用 + 结果，第二个文本块排在后面
        commit(ev("tool_start", "turnId" to "t1", "toolUseId" to "tu1", "name" to "Bash", "input" to JSONObject().put("command", "ls")))
        commit(ev("tool_result", "turnId" to "t1", "toolUseId" to "tu1", "isError" to false, "summary" to "README.md"))
        commit(ev("assistant_delta", "turnId" to "t1", "blockNo" to 2, "text" to "有一个文件"))
        val list = items()
        assertEquals(listOf("text", "tool", "text"), list.map { it.kind })
        assertEquals("README.md", JSONObject(list[1].json!!).getString("summary"))
    }

    @Test
    fun requests_pendingAnsweredCancelled_replayDoesNotResurrect() {
        val req = ev("permission_request", "reqId" to "r1", "toolName" to "Bash", "input" to JSONObject(), "inputHash" to "h", "expiresInSec" to 60)
        commit(req)
        assertEquals(61_000L, db.dao().request("r1")!!.expiresAt)
        assertEquals(1, db.dao().pendingRequests().size)
        store.markAnswered("r1", JSONObject().put("decision", "allow"))
        commit(JSONObject(req.toString())) // 重放
        assertEquals(0, db.dao().pendingRequests().size)
        assertEquals("answered", db.dao().request("r1")!!.state)
        commit(ev("question_request", "reqId" to "r2", "questions" to JSONArray(), "expiresInSec" to 60))
        commit(ev("request_cancelled", "reqId" to "r2", "reason" to "timeout"))
        assertEquals("cancelled", db.dao().request("r2")!!.state)
        assertEquals("timeout", db.dao().request("r2")!!.cancelReason)
    }

    @Test
    fun history_fullPageReplaces_keepsUnsentLocal_olderPagePrepends() {
        commit(ev("assistant_delta", "turnId" to "t0", "blockNo" to 1, "text" to "旧的增量"))
        store.addLocalUserMessage(sid, "c9", "还没送达")
        fun msg(uuid: String, role: String, vararg blocks: JSONObject) = JSONObject().put("uuid", uuid).put("role", role).put("blocks", JSONArray(blocks.toList()))
        fun text(t: String) = JSONObject().put("type", "text").put("text", t)
        commit(
            ev(
                "session_history", "cid" to "h1", "before" to null, "hasMore" to true,
                "messages" to JSONArray(
                    listOf(
                        msg("u3", "user", text("问题")),
                        msg("u4", "assistant", text("回答"), JSONObject().put("type", "tool_use").put("toolUseId", "tu9").put("name", "Read").put("input", JSONObject())),
                        msg("u5", "user", JSONObject().put("type", "tool_result").put("toolUseId", "tu9").put("isError", false).put("summary", "ok")),
                    ),
                ),
            ),
        )
        assertEquals(listOf("问题", "回答", "Read", "还没送达"), items().map { it.text })
        assertEquals("ok", JSONObject(items()[2].json!!).getString("summary"))
        commit(ev("session_history", "cid" to "h2", "before" to "u3", "hasMore" to false, "messages" to JSONArray(listOf(msg("u1", "user", text("最早"))))))
        assertEquals(listOf("最早", "问题", "回答", "Read", "还没送达"), items().map { it.text })
        // 同一页重复应用：不重复
        commit(ev("session_history", "cid" to "h2", "before" to "u3", "hasMore" to false, "messages" to JSONArray(listOf(msg("u1", "user", text("最早"))))))
        assertEquals(5, items().size)
    }

    @Test
    fun sessions_settings_errors_pairing() {
        commit(ev("session_list_result", "cid" to "l", "sessions" to JSONArray(listOf(JSONObject().put("sid", sid).put("title", "项目").put("cwd", "/Users/x/proj").put("model", "m").put("mode", "default")))))
        assertEquals("/Users/x/proj", db.dao().session(sid)!!.cwd)
        commit(ev("session_list_result", "cid" to "l2", "sessions" to JSONArray(listOf(JSONObject().put("sid", sid).put("title", JSONObject.NULL).put("cwd", "/p")))))
        assertNull("JSON null 不能变成字符串 \"null\"", db.dao().session(sid)!!.title)
        commit(ev("settings_review", "reviewId" to "rv1", "files" to JSONArray()))
        assertEquals("pending", db.dao().review("rv1")!!.state)
        store.markReviewDecided("rv1")
        assertEquals("decided", db.dao().review("rv1")!!.state)
        commit(ev("error", "code" to "too_many_active", "message" to "同时活跃的会话已达上限"))
        assertEquals("system", items().last().kind)
        val committedTypes = mutableListOf<String>()
        store.onCommitted = { committedTypes.add(it.getString("type")) }
        commit(ev("gap", "fromSeq" to 1, "toSeq" to 5, "sids" to JSONArray(listOf(sid))))
        assertEquals(listOf("gap"), committedTypes)

        assertNull(store.pairing.load())
        store.pairing.save(PairedMac(byteArrayOf(4, 1, 2), "ws://r"))
        assertEquals("ws://r", V2Store(db).pairing.load()!!.relayUrl)
        store.pairing.clear()
        assertNull(store.pairing.load())
    }

    @Test
    fun importV1_readOnlySession_idempotent() {
        val msgs = listOf(Triple("user", "v1 问题", 100L), Triple("assistant", "v1 回答", 200L))
        store.importV1(msgs, listOf(1, 2))
        store.importV1(msgs, listOf(1, 2))
        val items = db.dao().items(V2Store.V1_HISTORY_SID)
        assertEquals(listOf("v1 问题", "v1 回答"), items.map { it.text })
        assertTrue(db.dao().session(V2Store.V1_HISTORY_SID)!!.readOnly)
    }
}
