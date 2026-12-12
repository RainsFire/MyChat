package com.mychat.v2.update

import android.app.Application
import android.util.Base64
import com.mychat.v2.update.AppUpdater.Phase
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.File
import java.nio.file.Files
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicInteger
import kotlin.random.Random

/** 应用内更新（App 端）：分块下载、重试、续传、校验 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class AppUpdaterTest {
    private lateinit var dir: File
    private val pkg = "com.mychat"
    private val apk = Random(7).nextBytes(AppUpdater.CHUNK * 5 + 777)
    private val sha = MessageDigest.getInstance("SHA-256").digest(apk).joinToString("") { "%02x".format(it) }

    @Before
    fun setUp() {
        dir = Files.createTempDirectory("upd").toFile()
    }

    private fun info(versionCode: Long = 4, packageName: String = pkg, s: String = sha, size: Int = apk.size) =
        JSONObject().put("packageName", packageName).put("versionCode", versionCode).put("versionName", "2.2.0").put("size", size).put("sha256", s)

    /** 假的 Mac：可注入失败 / 篡改 */
    private inner class FakeMac(var data: ByteArray = apk) : AppUpdater.Transport {
        val calls = mutableListOf<Long>()
        val failNext = AtomicInteger(0)
        var corruptAt: Long? = null
        var changed = false
        override suspend fun check() = JSONObject().put("update", info())
        override suspend fun chunk(sha256: String, offset: Long, length: Int): JSONObject {
            synchronized(calls) { calls.add(offset) }
            if (changed) return JSONObject().put("type", "error").put("code", "update_changed")
            if (failNext.getAndDecrement() > 0) throw IllegalStateException("timeout")
            val end = minOf(data.size.toLong(), offset + length).toInt()
            val bytes = data.copyOfRange(offset.toInt(), end)
            if (corruptAt == offset) bytes[0] = (bytes[0] + 1).toByte()
            return JSONObject().put("type", "update_chunk_result").put("sha256", sha256).put("offset", offset)
                .put("data", Base64.encodeToString(bytes, Base64.NO_WRAP)).put("eof", end >= data.size)
        }
    }

    private fun updater(t: AppUpdater.Transport, current: Long = 3) =
        AppUpdater(dir, current, pkg, t, CoroutineScope(SupervisorJob() + Dispatchers.IO))

    private fun awaitEnd(u: AppUpdater): Phase = runBlocking {
        withTimeout(20_000) {
            while (true) {
                val p = u.state.value.phase
                if (p is Phase.Ready || p is Phase.Failed) return@withTimeout p
                kotlinx.coroutines.delay(10)
            }
            @Suppress("UNREACHABLE_CODE") Phase.Idle
        }
    }

    @Test
    fun onInfo_ignoresOtherPackageAndNotNewerVersions() {
        val u = updater(FakeMac())
        assertNull(u.onInfo(info(packageName = "com.mychat.sit")))
        assertNull(u.onInfo(info(versionCode = 3)))
        assertNull(u.onInfo(info(s = "nothex")))
        assertNull(u.onInfo(null))
        assertEquals(4L, u.onInfo(info())!!.versionCode)
        assertEquals(4L, runBlocking { u.check() }!!.versionCode)
    }

    @Test
    fun download_multiChunk_verifiesAndBecomesReady() {
        val mac = FakeMac()
        val u = updater(mac)
        u.onInfo(info())
        u.download()
        val p = awaitEnd(u)
        assertTrue(p.toString(), p is Phase.Ready)
        assertArrayEquals(apk, (p as Phase.Ready).file.readBytes())
        assertEquals(6, mac.calls.size)
        assertFalse(File(dir, "$sha.part").exists())
        // 再次收到同一版本：直接是 Ready，不重新下载
        val u2 = updater(mac)
        u2.onInfo(info())
        assertTrue(u2.state.value.phase is Phase.Ready)
    }

    @Test
    fun transientFailures_areRetried() {
        val mac = FakeMac().apply { failNext.set(3) }
        val u = updater(mac)
        u.onInfo(info())
        u.download()
        assertTrue(awaitEnd(u) is Phase.Ready)
    }

    @Test
    fun corruptedData_failsChecksum_andDiscardsFile() {
        val mac = FakeMac().apply { corruptAt = AppUpdater.CHUNK.toLong() * 2 }
        val u = updater(mac)
        u.onInfo(info())
        u.download()
        val p = awaitEnd(u)
        assertTrue(p is Phase.Failed && p.message.contains("校验失败"))
        assertFalse(File(dir, "$sha.part").exists())
        assertFalse(File(dir, "$sha.apk").exists())
    }

    @Test
    fun resume_continuesFromWrittenChunks() {
        dir.mkdirs()
        File(dir, "$sha.part").writeBytes(apk.copyOfRange(0, AppUpdater.CHUNK * 3 + 100)) // 半块会被截掉
        val mac = FakeMac()
        val u = updater(mac)
        u.onInfo(info())
        u.download()
        val p = awaitEnd(u)
        assertTrue(p is Phase.Ready)
        assertArrayEquals(apk, (p as Phase.Ready).file.readBytes())
        assertEquals(listOf(3L, 4L, 5L).map { it * AppUpdater.CHUNK }, mac.calls.sorted())
    }

    @Test
    fun publishedVersionChanged_failsWithoutEndlessRetry() {
        val mac = FakeMac().apply { changed = true }
        val u = updater(mac)
        u.onInfo(info())
        u.download()
        val p = awaitEnd(u)
        assertTrue(p is Phase.Failed && p.message.contains("已变化"))
        assertTrue(mac.calls.size <= AppUpdater.WINDOW)
    }

    @Test
    fun newRelease_discardsOldDownload() {
        dir.mkdirs()
        File(dir, "$sha.part").writeBytes(ByteArray(10))
        val u = updater(FakeMac())
        u.onInfo(info())
        val other = "a".repeat(64)
        u.onInfo(info(versionCode = 5, s = other))
        assertEquals(other, u.state.value.available!!.sha256)
        assertFalse(File(dir, "$sha.part").exists())
    }
}
