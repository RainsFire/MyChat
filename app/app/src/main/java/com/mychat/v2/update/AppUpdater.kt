package com.mychat.v2.update

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.io.File
import java.io.RandomAccessFile
import java.security.MessageDigest

/**
 * 应用内更新（App 端）。Mac 上的 Agent 发布 APK，这里经端到端加密通道分块下载：
 * - 同时最多 [WINDOW] 个分块请求在路上，按顺序写入 `<dir>/<sha256>.part`；中断后从已写入的长度续传
 * - 下载完核对 sha256（它和版本信息一起经加密通道送达），一致才改名为 `.apk`，交给系统安装
 * - 系统安装时还会校验签名必须与已安装的版本一致
 */
class AppUpdater(
    private val dir: File,
    private val currentVersionCode: Long,
    private val packageName: String,
    private val transport: Transport,
    private val scope: CoroutineScope,
) {
    interface Transport {
        /** update_check → update_check_result */
        suspend fun check(): JSONObject

        /** update_chunk → update_chunk_result（临时消息，丢了会超时抛异常） */
        suspend fun chunk(sha256: String, offset: Long, length: Int): JSONObject
    }

    data class Info(val versionCode: Long, val versionName: String, val size: Long, val sha256: String) {
        companion object {
            fun parse(j: JSONObject?): Info? = j?.let {
                val sha = it.optString("sha256")
                if (!Regex("^[0-9a-f]{64}$").matches(sha)) null
                else Info(it.optLong("versionCode"), it.optString("versionName"), it.optLong("size"), sha)
            }
        }
    }

    sealed interface Phase {
        data object Idle : Phase
        data class Downloading(val done: Long, val total: Long) : Phase
        data object Verifying : Phase
        data class Ready(val file: File) : Phase
        data class Failed(val message: String) : Phase
    }

    data class State(val available: Info? = null, val phase: Phase = Phase.Idle)

    private val _state = MutableStateFlow(State())
    val state: StateFlow<State> = _state

    private var job: Job? = null

    /** 收到 update_check_result / update_available 里的 update 字段 */
    fun onInfo(update: JSONObject?): Info? {
        val info = Info.parse(update)?.takeIf { update!!.optString("packageName") == packageName && it.versionCode > currentVersionCode }
        val cur = _state.value
        if (info == cur.available) return info
        // 发布的版本变了：作废旧的下载
        if (cur.available != null && info?.sha256 != cur.available.sha256) {
            job?.cancel()
            _state.value = State(info)
        } else {
            _state.value = cur.copy(available = info)
        }
        if (info != null) existingApk(info)?.let { _state.value = State(info, Phase.Ready(it)) }
        cleanup(keep = info?.sha256)
        return info
    }

    suspend fun check(): Info? = onInfo(transport.check().optJSONObject("update"))

    private fun existingApk(info: Info): File? = File(dir, "${info.sha256}.apk").takeIf { it.isFile && it.length() == info.size }

    /** 删掉不是当前版本的旧文件 */
    private fun cleanup(keep: String?) {
        dir.listFiles()?.forEach { f -> if (keep == null || !f.name.startsWith(keep)) f.delete() }
    }

    fun download() {
        val info = _state.value.available ?: return
        if (job?.isActive == true) return
        if (_state.value.phase is Phase.Ready) return
        job = scope.launch {
            try {
                val apk = fetch(info)
                if (_state.value.available == info) _state.value = State(info, Phase.Ready(apk))
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                if (_state.value.available == info) _state.value = State(info, Phase.Failed(e.message ?: e.toString()))
            }
        }
    }

    fun cancel() {
        job?.cancel()
        _state.value = _state.value.copy(phase = Phase.Idle)
    }

    private suspend fun fetch(info: Info): File {
        dir.mkdirs()
        val part = File(dir, "${info.sha256}.part")
        RandomAccessFile(part, "rw").use { raf ->
            // 续传：从已写入的长度开始，按块对齐
            var written = (raf.length() / CHUNK) * CHUNK
            if (written > info.size) written = 0
            raf.setLength(written)
            raf.seek(written)
            _state.value = State(info, Phase.Downloading(written, info.size))
            var next = written
            val inflight = ArrayDeque<Pair<Long, Deferred<ByteArray>>>()
            kotlinx.coroutines.coroutineScope {
                while (written < info.size) {
                    while (inflight.size < WINDOW && next < info.size) {
                        val off = next
                        inflight.addLast(off to async { fetchChunk(info, off) })
                        next += CHUNK
                    }
                    val (off, d) = inflight.removeFirst()
                    val bytes = d.await()
                    check(off == written) { "分块顺序错乱" }
                    val expect = minOf(CHUNK.toLong(), info.size - off).toInt()
                    if (bytes.size != expect) throw IllegalStateException("分块长度不对（$off：${bytes.size} ≠ $expect）")
                    raf.write(bytes)
                    written += bytes.size
                    _state.value = State(info, Phase.Downloading(written, info.size))
                }
            }
        }
        _state.value = State(info, Phase.Verifying)
        val actual = sha256(part)
        if (actual != info.sha256) {
            part.delete()
            throw IllegalStateException("校验失败，文件已丢弃（sha256 不一致）")
        }
        val apk = File(dir, "${info.sha256}.apk")
        if (!part.renameTo(apk)) throw IllegalStateException("无法保存安装包")
        return apk
    }

    private suspend fun fetchChunk(info: Info, offset: Long): ByteArray {
        var last: Exception? = null
        repeat(RETRIES) { attempt ->
            try {
                val r = transport.chunk(info.sha256, offset, CHUNK)
                if (r.optString("type") == "error") {
                    val code = r.optString("code")
                    // 发布的版本变了：没有重试的意义
                    if (code == "update_changed" || code == "update_not_found") throw FatalUpdateError("Mac 上发布的版本已变化，请重新检查更新")
                    throw IllegalStateException(r.optString("message", code))
                }
                if (r.optString("sha256") != info.sha256 || r.optLong("offset", -1) != offset) throw IllegalStateException("分块不匹配")
                return android.util.Base64.decode(r.getString("data"), android.util.Base64.DEFAULT)
            } catch (e: FatalUpdateError) {
                throw e
            } catch (e: kotlinx.coroutines.CancellationException) {
                // withTimeout 超时也是 CancellationException 的子类：当作一次失败重试；整体被取消时 isActive 为 false，照常抛出
                if (!kotlin.coroutines.coroutineContext[Job]!!.isActive) throw e
                last = e
            } catch (e: Exception) {
                last = e
            }
            delay(500L * (attempt + 1))
        }
        throw IllegalStateException("下载中断：${last?.message ?: "连接不稳定"}（可以稍后重试，会从断点继续）")
    }

    private class FatalUpdateError(msg: String) : Exception(msg)

    companion object {
        const val CHUNK = 256 * 1024
        const val WINDOW = 4
        const val RETRIES = 6

        fun sha256(f: File): String {
            val md = MessageDigest.getInstance("SHA-256")
            f.inputStream().use { s ->
                val buf = ByteArray(1 shl 16)
                while (true) {
                    val n = s.read(buf)
                    if (n < 0) break
                    md.update(buf, 0, n)
                }
            }
            return md.digest().joinToString("") { "%02x".format(it) }
        }
    }
}
