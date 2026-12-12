package com.mychat.v2.ui

import android.app.Application
import android.net.Uri
import android.os.Build
import com.mychat.v2.media.Images
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.mychat.v2.SecureCredentials
import com.mychat.v2.V2Repository
import com.mychat.v2.crypto.PairingQr
import com.mychat.v2.data.ChatItemEntity
import com.mychat.v2.data.RequestEntity
import com.mychat.v2.data.SessionEntity
import com.mychat.v2.data.SettingsReviewEntity
import com.mychat.v2.data.V2Store
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.conflate
import kotlinx.coroutines.flow.onEach
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import javax.inject.Inject

@OptIn(ExperimentalCoroutinesApi::class)
@HiltViewModel
class V2ViewModel @Inject constructor(app: Application, val repo: V2Repository) : AndroidViewModel(app) {
    private val ctx get() = getApplication<Application>()
    private val dao = repo.store.db().dao()

    val connection = repo.connection
    val status = repo.status
    val sessions: StateFlow<List<SessionEntity>> = dao.sessionsFlow().stateIn(viewModelScope, SharingStarted.Eagerly, emptyList())
    val pendingRequests: StateFlow<List<RequestEntity>> = dao.pendingRequestsFlow().stateIn(viewModelScope, SharingStarted.Eagerly, emptyList())
    val pendingReviews: StateFlow<List<SettingsReviewEntity>> = dao.pendingReviewsFlow().stateIn(viewModelScope, SharingStarted.Eagerly, emptyList())

    val currentSid = MutableStateFlow<String?>(null)
    // 流式输出时每个增量都会写库、发出整份列表：合并成最多约 15 次 / 秒，避免整页频繁重绘造成闪烁和卡顿（最新的一份总会发出）
    val items: StateFlow<List<ChatItemEntity>> = currentSid.flatMapLatest { sid -> if (sid == null) flowOf(emptyList()) else dao.itemsFlow(sid) }
        .conflate().onEach { kotlinx.coroutines.delay(66) }
        .stateIn(viewModelScope, SharingStarted.Eagerly, emptyList())

    /** 从通知点进来要打开的会话 */
    val openRequest = MutableStateFlow<String?>(null)

    fun setViewing(sid: String?) = repo.setViewing(sid)

    /** 一次性提示（错误等） */
    val toast = MutableStateFlow<String?>(null)

    val fingerprint: String by lazy { SecureCredentials.fingerprint() }

    fun hasCredentials() = SecureCredentials.has(ctx)

    fun login(username: String, password: String) {
        SecureCredentials.save(ctx, username, password)
        repo.setCredentials(username, password, deviceName())
        repo.connect()
    }

    /** 启动时：有凭证就设置好并连接（未配对时停在配对页） */
    fun start() {
        val u = SecureCredentials.username(ctx) ?: return
        val p = SecureCredentials.password(ctx) ?: return
        repo.setCredentials(u, p, deviceName())
        repo.connect()
    }

    fun logout() {
        repo.disconnect()
        SecureCredentials.clear(ctx)
    }

    private fun deviceName() = "${Build.MANUFACTURER} ${Build.MODEL}".trim().take(64)

    /** 扫码或粘贴得到的文本；格式不对返回错误原因 */
    fun pair(text: String): String? = try {
        // 允许连同「配对内容：」前缀一起粘贴：从第一个 { 开始取
        repo.pair(PairingQr.parse(text.trim().let { t -> t.indexOf('{').let { i -> if (i > 0) t.substring(i) else t } }))
        null
    } catch (e: IllegalArgumentException) {
        e.message ?: "二维码格式不正确"
    }

    fun unpair() = repo.unpair()

    // ---------------- 会话 ----------------

    fun openSession(sid: String) {
        if (currentSid.value != sid) attachments.value = emptyList()
        currentSid.value = sid
        repo.openSession(sid)
    }

    fun refreshSessions() {
        viewModelScope.launch { runCatching { repo.request(JSONObject().put("type", "session_list")) } }
    }

    fun loadOlder() {
        val sid = currentSid.value ?: return
        val oldest = items.value.firstOrNull { it.uuid != null }?.uuid ?: return
        repo.openSession(sid, before = oldest)
    }

    fun createSession(cwd: String, onCreated: (String) -> Unit) {
        viewModelScope.launch {
            try {
                val sid = repo.createSession(cwd)
                onCreated(sid)
                refreshSessions() // 拿到 cwd / 模型等完整信息
            } catch (e: Exception) {
                toast.value = "新建会话失败：${e.message}"
            }
        }
    }

    // ---------------- 应用内更新 ----------------

    val update: StateFlow<com.mychat.v2.update.AppUpdater.State> =
        repo.updater?.state ?: kotlinx.coroutines.flow.MutableStateFlow(com.mychat.v2.update.AppUpdater.State())

    fun checkUpdate(manual: Boolean) {
        val u = repo.updater ?: return
        viewModelScope.launch {
            try {
                val info = u.check()
                if (manual && info == null) toast.value = "已是最新版本"
            } catch (e: Exception) {
                if (manual) toast.value = "检查更新失败：${e.message ?: "Mac 没有响应"}"
            }
        }
    }

    fun downloadUpdate() = repo.updater?.download()
    fun cancelUpdate() = repo.updater?.cancel()

    /** @return true 表示已打开系统设置等待授权（回到 App 后自动继续安装） */
    fun installUpdate(ctx: android.content.Context, file: java.io.File): Boolean =
        when (val r = com.mychat.v2.update.Installer.install(ctx, file)) {
            com.mychat.v2.update.Installer.Result.Launched -> false
            com.mychat.v2.update.Installer.Result.NeedPermission -> true
            is com.mychat.v2.update.Installer.Result.Invalid -> { toast.value = "无法安装：${r.message}"; false }
        }

    fun deleteSession(sid: String, localOnly: Boolean) {
        viewModelScope.launch {
            try {
                repo.deleteSession(sid, localOnly) // 列表里消失就是反馈，不再弹提示
            } catch (e: Exception) {
                toast.value = "删除失败：${e.message}"
            }
        }
    }

    /** 新建文件夹（2.1.11）；成功返回新目录的完整路径 */
    suspend fun createDir(parent: String, name: String): Result<String> = runCatching {
        val r = repo.createDir(parent, name)
        if (r.optString("type") == "error") throw IllegalStateException(r.optString("code"))
        r.getString("path")
    }

    suspend fun listDir(path: String): Result<JSONObject> = runCatching {
        val r = repo.listDir(path)
        if (r.optString("type") == "error") throw IllegalStateException(r.optString("code"))
        r
    }

    /** 待发送的图片（已压缩），最多 5 张（IM-03） */
    val attachments = MutableStateFlow<List<Images.Prepared>>(emptyList())
    val preparing = MutableStateFlow(0)

    fun addImages(uris: List<Uri>) {
        val room = Images.MAX_COUNT - attachments.value.size - preparing.value
        if (uris.size > room) toast.value = "每条消息最多 ${Images.MAX_COUNT} 张图片"
        val take = uris.take(room.coerceAtLeast(0))
        if (take.isEmpty()) return
        preparing.value += take.size
        viewModelScope.launch {
            for (u in take) {
                val r = withContext(Dispatchers.Default) { runCatching { Images.prepare(ctx.contentResolver, u) } }
                preparing.value -= 1
                r.onSuccess { p -> if (attachments.value.size < Images.MAX_COUNT) attachments.value = attachments.value + p }
                    .onFailure { toast.value = it.message ?: "图片处理失败" }
            }
        }
    }

    fun removeImage(index: Int) {
        attachments.value = attachments.value.filterIndexed { i, _ -> i != index }
    }

    /** 文字和图片至少有一样；发出后清空待发送的图片 */
    fun send(text: String): Boolean {
        val sid = currentSid.value ?: return false
        val imgs = attachments.value
        if (text.isBlank() && imgs.isEmpty()) return false
        if (preparing.value > 0) {
            toast.value = "图片还在处理，请稍等"
            return false
        }
        repo.sendMessage(sid, text.trim(), imgs.map { "image/jpeg" to it.base64 }, imgs.map { it.thumbBase64 })
        attachments.value = emptyList()
        return true
    }

    fun cancel(cid: String) = currentSid.value?.let { repo.cancelMessage(it, cid) }
    fun retry(cid: String) = repo.retry(cid)
    fun interrupt(clearQueue: Boolean) = currentSid.value?.let { repo.interrupt(it, clearQueue) }
    fun setMode(mode: String, approvePending: Boolean = false) = currentSid.value?.let { repo.setMode(it, mode, approvePending) }
    fun setModel(model: String) = currentSid.value?.let { repo.setModel(it, model) }

    /** 模型清单（4.10）：id → 显示名、是否识图。拉取过一次后缓存，模型标签和识图提示用它 */
    val modelInfo = MutableStateFlow<Map<String, ModelInfo>>(emptyMap())

    suspend fun models(): List<ModelInfo> = runCatching {
        val a = repo.modelList().optJSONArray("models") ?: JSONArray()
        (0 until a.length()).map {
            a.getJSONObject(it).let { m ->
                ModelInfo(m.getString("value"), m.optString("displayName", m.getString("value")), if (m.has("vision")) m.optBoolean("vision") else null)
            }
        }.also { list -> modelInfo.value = list.associateBy { it.id } }
    }.getOrDefault(emptyList())

    suspend fun settingsInfo(): JSONObject? = runCatching { repo.settingsInfo() }.getOrNull()


    // ---------------- 审批 / 提问 / 设置确认 ----------------

    fun answerPermission(req: RequestEntity, decision: String, suggestionIndex: Int? = null, message: String? = null, confirmBroad: Boolean = false) =
        repo.answerPermission(req, decision, suggestionIndex, message, confirmBroad)

    fun answerQuestion(req: RequestEntity, answers: JSONObject) = repo.answerQuestion(req, answers)

    fun decideSettings(review: SettingsReviewEntity, accept: Map<String, Boolean>) {
        val files = JSONObject(review.json).optJSONArray("files") ?: JSONArray()
        val decisions = JSONArray()
        for (i in 0 until files.length()) {
            val f = files.getJSONObject(i)
            decisions.put(JSONObject().put("path", f.getString("path")).put("sha256", f.getString("sha256")).put("accept", accept[f.getString("path")] == true))
        }
        repo.decideSettings(review.reviewId, decisions)
    }

    fun requestsFor(sid: String?): Flow<List<RequestEntity>> = dao.pendingRequestsFlow().map { l -> l.filter { it.sid == sid } }
}

/** 可选模型：vision 为 null 表示 Agent 没说明（官方接口） */
data class ModelInfo(val id: String, val name: String, val vision: Boolean?)
