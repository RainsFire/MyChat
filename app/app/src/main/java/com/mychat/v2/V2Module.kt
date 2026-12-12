package com.mychat.v2

import android.content.Context
import android.util.Base64
import com.mychat.data.db.AppDatabase
import com.mychat.util.KeystoreHelper
import com.mychat.v2.crypto.KeystoreSigner
import com.mychat.v2.crypto.P256
import com.mychat.v2.data.V2Database
import com.mychat.v2.data.V2Store
import com.mychat.v2.net.ExecutorScheduler
import com.mychat.v2.net.OkHttpWsFactory
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.android.qualifiers.ApplicationContext
import dagger.hilt.components.SingletonComponent
import kotlinx.coroutines.runBlocking
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.inject.Singleton

@Module
@InstallIn(SingletonComponent::class)
object V2Module {
    @Provides
    @Singleton
    fun provideV2Repository(@ApplicationContext context: Context): V2Repository {
        val db = V2Database.open(context)
        val store = V2Store(db)
        val repo = V2Repository(KeystoreSigner.loadOrCreate(), store, ExecutorScheduler(), OkHttpWsFactory())
        repo.updater = com.mychat.v2.update.AppUpdater(
            java.io.File(context.cacheDir, "update"),
            context.packageManager.getPackageInfo(context.packageName, 0).longVersionCode,
            context.packageName, repo.updateTransport,
            kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.SupervisorJob() + kotlinx.coroutines.Dispatchers.IO),
        )
        Thread { importV1Once(context, store) }.start()
        return repo
    }

    /** 7.1：v1 的消息一次性导入只读的"v1 历史"会话（v1 数据库本身不改动） */
    private fun importV1Once(context: Context, store: V2Store) {
        val prefs = context.getSharedPreferences("mychat_v2", Context.MODE_PRIVATE)
        if (prefs.getBoolean("v1_imported", false)) return
        try {
            if (context.getDatabasePath("mychat.db").exists()) {
                val msgs = runBlocking { AppDatabase.getInstance(context).messageDao().getRecent(100_000) }
                if (msgs.isNotEmpty()) store.importV1(msgs.map { Triple(it.role, it.content, it.createdAt) }, msgs.map { it.id })
            }
            prefs.edit().putBoolean("v1_imported", true).apply()
        } catch (e: Exception) {
            com.mychat.log.AppLogger.e("V2", "导入 v1 历史失败: ${e.message}")
        }
    }
}

/**
 * relay 账号密码：用 Keystore 里的 AES-GCM 密钥加密后存 SharedPreferences（7.2）
 */
object SecureCredentials {
    private const val PREFS = "mychat_v2_credentials"

    private fun prefs(c: Context) = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    private fun enc(c: Context, s: String): String {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, KeystoreHelper.getOrCreateKey(c))
        return Base64.encodeToString(cipher.iv + cipher.doFinal(s.toByteArray()), Base64.NO_WRAP)
    }

    private fun dec(c: Context, s: String): String? = try {
        val buf = Base64.decode(s, Base64.NO_WRAP)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, KeystoreHelper.getOrCreateKey(c), GCMParameterSpec(128, buf, 0, 12))
        String(cipher.doFinal(buf, 12, buf.size - 12))
    } catch (e: Exception) {
        null
    }

    fun save(c: Context, username: String, password: String) {
        prefs(c).edit().putString("u", username).putString("p", enc(c, password)).apply()
    }

    fun username(c: Context): String? = prefs(c).getString("u", null)
    fun password(c: Context): String? = prefs(c).getString("p", null)?.let { dec(c, it) }
    fun has(c: Context) = username(c) != null && password(c) != null
    fun clear(c: Context) = prefs(c).edit().clear().apply()

    /** App 指纹：SHA-256(公钥) 前 16 个十六进制字符，与 Mac 终端显示的一致，每 4 位空一格 */
    fun fingerprint(): String =
        P256.sha256(KeystoreSigner.loadOrCreate().publicRaw).take(8).joinToString("") { "%02x".format(it) }.chunked(4).joinToString(" ")
}
