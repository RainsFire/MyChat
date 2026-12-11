package com.mychat.v2

import android.app.Application
import androidx.room.Room
import com.mychat.v2.crypto.P256
import com.mychat.v2.crypto.PairingQr
import com.mychat.v2.crypto.SoftwareSigner
import com.mychat.v2.data.V2Database
import com.mychat.v2.data.V2Store
import com.mychat.v2.net.ConnState
import com.mychat.v2.net.ExecutorScheduler
import com.mychat.v2.net.OkHttpWsFactory
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import java.io.File

/**
 * 全栈集成测试：V2Repository + Room + V2Connection + OkHttp ↔ 真实 relay ↔ 真实 Node v2 Agent（假 SDK，零费用）
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class V2RepositoryIntegrationTest {
    private var harness: Harness? = null
    private lateinit var db: V2Database
    private lateinit var repo: V2Repository
    private val sched = ExecutorScheduler()
    private val h get() = harness!!
    private val dao get() = db.dao()

    @Before
    fun setUp() {
        harness = Harness.start()
        assumeTrue("没有 node 或 agent 依赖，跳过", harness != null)
        db = Room.inMemoryDatabaseBuilder(RuntimeEnvironment.getApplication(), V2Database::class.java).allowMainThreadQueries().build()
        repo = V2Repository(SoftwareSigner(P256.generate()), V2Store(db), sched, OkHttpWsFactory())
        repo.setCredentials(h.ready.getString("username"), h.ready.getString("password"), "Robolectric")
    }

    @After
    fun tearDown() {
        if (::repo.isInitialized) repo.disconnect()
        sched.shutdown()
        harness?.close()
        if (::db.isInitialized) db.close()
    }

    private fun waitUntil(what: String, sec: Long = 15, pred: () -> Boolean) {
        val end = System.currentTimeMillis() + sec * 1000
        while (!pred()) {
            check(System.currentTimeMillis() < end) { "等待超时：$what（连接 ${repo.connection.value}）" }
            Thread.sleep(20)
        }
    }

    private fun pairAndConnect() {
        repo.pair(PairingQr.parse(h.pairCode().toString()))
        waitUntil("CONNECTED") { repo.connection.value.state == ConnState.CONNECTED }
    }

    @Test
    fun fullStack_chat_approval_settingsReview_reconnect() = runBlocking {
        pairAndConnect()
        assertTrue("配对信息已保存到 Room", dao.pairing() != null)

        // 请求 / 应答
        val models = repo.modelList()
        assertEquals("model_list_result", models.getString("type"))
        assertTrue(models.getJSONArray("models").length() >= 1)
        val dir = repo.listDir("~")
        assertTrue(dir.getJSONArray("entries").toString().contains("proj"))
        val info = repo.settingsInfo()
        assertEquals("5.0", dao.kv(V2Store.KV_DAY_LIMIT))
        assertTrue(info.getJSONArray("denyList").toString().contains(".ssh"))

        // 新建会话 + 聊天一轮
        val sid = repo.createSession(File(h.home, "proj").path)
        val c1 = repo.sendMessage(sid, "你好")
        waitUntil("回复完成") { dao.itemByCid(c1)?.sendState == "DONE" }
        val items = dao.items(sid)
        assertEquals("user", items.first().kind)
        assertTrue(items.any { it.kind == "text" && it.text.contains("收到：你好") && it.isFinal })
        waitUntil("status 事件") { repo.status.value[sid] != null }

        // 审批：工具调用 → permission_request → 允许 → 继续执行
        val switch = repo.sendMessage(sid, "/script perm") // 假 SDK：切换剧本，下一条消息才执行
        waitUntil("切换剧本") { dao.itemByCid(switch)?.sendState == "DONE" }
        val c2 = repo.sendMessage(sid, "列一下目录")
        waitUntil("审批请求") { dao.pendingRequests().isNotEmpty() }
        val req = dao.pendingRequests().single()
        assertEquals("permission", req.kind)
        assertEquals("Bash", JSONObject(req.json).getString("toolName"))
        repo.answerPermission(req, "allow")
        waitUntil("执行完成") { dao.itemByCid(c2)?.sendState == "DONE" }
        val tool = dao.items(sid).single { it.kind == "tool" }
        assertEquals("README.md", JSONObject(tool.json!!).getString("summary"))
        assertEquals("answered", dao.request(req.reqId)!!.state)

        // 设置文件确认：首次带 .claude/settings.json 的项目 → review → 接受 → 会话启动
        val sid2 = repo.createSession(File(h.home, "proj-settings").path)
        val c3 = repo.sendMessage(sid2, "hi")
        waitUntil("settings_review") { dao.pendingReviewsFlowSnapshot().isNotEmpty() }
        val review = JSONObject(dao.pendingReviewsFlowSnapshot().single().json)
        val f = review.getJSONArray("files").getJSONObject(0)
        assertEquals("echo hook", f.getJSONArray("hooks").getJSONObject(0).getString("command"))
        repo.decideSettings(review.getString("reviewId"), JSONArray().put(JSONObject().put("path", f.getString("path")).put("sha256", f.getString("sha256")).put("accept", true)))
        waitUntil("确认后执行") { dao.itemByCid(c3)?.sendState == "DONE" }

        // 断线期间的消息：先进发件箱，重连后发出；历史与 seq 都持久化在 Room
        repo.disconnect()
        waitUntil("DISCONNECTED") { repo.connection.value.state == ConnState.DISCONNECTED }
        val c4 = repo.sendMessage(sid2, "离线时写的")
        Thread.sleep(200)
        assertEquals("QUEUED", dao.itemByCid(c4)!!.sendState)
        assertEquals(1, dao.outboxPending().size)
        repo.connect()
        waitUntil("重连后送达并完成") { dao.itemByCid(c4)?.sendState == "DONE" }
        assertTrue(dao.outboxPending().isEmpty())
        assertTrue(dao.sync()!!.lastSeq > 0)
    }

    /** NT-01 / NT-02：后台时回复完成、审批都发通知；通知栏拒绝生效；前台时不发 */
    @Test
    fun notifications_background_reply_approval_denyFromNotification() = runBlocking {
        val log = java.util.Collections.synchronizedList(mutableListOf<String>())
        repo.notifier = object : com.mychat.v2.notify.Notifier {
            override fun reply(sid: String, title: String, preview: String) { log.add("reply:$title:$preview") }
            override fun request(req: com.mychat.v2.data.RequestEntity, sessionTitle: String) { log.add("req:${req.reqId}") }
            override fun cancelRequest(reqId: String) { log.add("cancel:$reqId") }
            override fun cancelReply(sid: String) { log.add("cancelReply:$sid") }
        }
        pairAndConnect()
        val sid = repo.createSession(File(h.home, "proj").path)
        repo.request(JSONObject().put("type", "session_list")) // 与 App 一致：新建后刷新列表拿到 cwd

        // 前台：不弹
        repo.setVisible(true)
        val c0 = repo.sendMessage(sid, "前台")
        waitUntil("前台回复") { dao.itemByCid(c0)?.sendState == "DONE" }
        Thread.sleep(100)
        assertTrue(log.none { it.startsWith("reply:") })

        // 后台：回复完成 → 通知，标题是目录名，预览是回复内容
        repo.setVisible(false)
        val c1 = repo.sendMessage(sid, "后台")
        waitUntil("回复通知") { log.any { it.startsWith("reply:") } }
        assertTrue(log.toString(), log.first { it.startsWith("reply:") }.let { it.startsWith("reply:proj:") && it.contains("收到：后台") })
        assertEquals("DONE", dao.itemByCid(c1)?.sendState)

        // 后台审批 → 通知 → 在通知栏拒绝 → 通知撤掉，请求已答复，回合结束
        val sw = repo.sendMessage(sid, "/script perm")
        waitUntil("切换剧本") { dao.itemByCid(sw)?.sendState == "DONE" }
        val c2 = repo.sendMessage(sid, "列一下目录")
        waitUntil("审批通知") { log.any { it.startsWith("req:") } }
        val reqId = log.first { it.startsWith("req:") }.removePrefix("req:")
        val done = kotlinx.coroutines.CompletableDeferred<Boolean>()
        repo.answerFromNotification(reqId, allow = false) { done.complete(it) }
        assertTrue(done.await())
        assertTrue(log.contains("cancel:$reqId"))
        assertEquals("answered", dao.request(reqId)!!.state)
        waitUntil("拒绝后回合结束") { dao.itemByCid(c2)?.sendState == "DONE" }

        // 已答复的请求再点一次：不重复提交
        val again = kotlinx.coroutines.CompletableDeferred<Boolean>()
        repo.answerFromNotification(reqId, allow = true) { again.complete(it) }
        assertTrue(!again.await())

        // 回到前台看这个会话：清掉它的回复通知
        repo.setViewing(sid)
        repo.setVisible(true)
        assertTrue(log.contains("cancelReply:$sid"))
    }

    /** IM-01 / IM-07：发图后本地显示缩略图；重新加载历史后，图片块带 Agent 生成的缩略图 */
    @Test
    fun image_send_and_historyThumb() = runBlocking {
        pairAndConnect()
        val sid = repo.createSession(File(h.home, "proj").path)
        // 一张 2×2 的 PNG（Agent 只校验 base64 和大小，缩略图用 sips 生成；不在 macOS 上时缩略图为空）
        val png = "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFklEQVR42mP8z8DwnwEIGBkZGBgYGAAkBgL+QkWnZAAAAABJRU5ErkJggg=="
        val cid = repo.sendMessage(sid, "看图", listOf("image/png" to png), listOf("THUMB"))
        waitUntil("发图完成") { dao.itemByCid(cid)?.sendState == "DONE" }
        assertEquals("THUMB", JSONObject(dao.itemByCid(cid)!!.json!!).getJSONArray("thumbs").getString(0))

        repo.openSession(sid)
        waitUntil("历史里的图片") { dao.items(sid).any { it.kind == "image" } }
        val img = JSONObject(dao.items(sid).first { it.kind == "image" }.json!!)
        assertTrue("属于用户消息", img.getBoolean("user"))
        assertTrue(img.has("ref"))
        if (System.getProperty("os.name").contains("Mac")) assertTrue("sips 生成了缩略图", img.optString("thumb").length > 20)
    }

    private fun com.mychat.v2.data.V2Dao.pendingReviewsFlowSnapshot() =
        db.query("SELECT reviewId FROM settings_reviews WHERE state = 'pending'", null).use { c ->
            buildList { while (c.moveToNext()) add(review(c.getString(0))!!) }
        }
}
