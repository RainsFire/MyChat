package com.mychat.v2.notify

import android.app.Application
import android.app.KeyguardManager
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.Network
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ProcessLifecycleOwner
import com.mychat.MainActivity
import com.mychat.R
import com.mychat.log.AppLogger
import com.mychat.v2.SecureCredentials
import com.mychat.v2.V2Repository
import com.mychat.v2.net.ConnState
import dagger.hilt.android.AndroidEntryPoint
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import javax.inject.Inject

/**
 * v2 的后台运行（设计文档 2.5 / 11.1 / NT）：
 * - 前后台切换 → 仓库的 appVisible（前台不弹通知）；
 * - 网络恢复 → 立即重连（不用等退避）；
 * - 连接期间开前台服务保活，DISCONNECTED / 未配对 / 认证失败 / 版本不兼容时停掉（11.1 状态表）。
 */
object V2Runtime {
    /** 需要保持后台连接的状态 */
    fun keepsAlive(s: ConnState) = when (s) {
        ConnState.DISCONNECTED, ConnState.UNPAIRED, ConnState.PAIRING, ConnState.AUTH_FAILED, ConnState.VERSION_MISMATCH -> false
        else -> true
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)

    fun install(app: Application, repo: V2Repository) {
        repo.notifier = AndroidNotifier(app)

        ProcessLifecycleOwner.get().lifecycle.addObserver(object : DefaultLifecycleObserver {
            override fun onStart(owner: LifecycleOwner) {
                repo.setVisible(true)
                repo.onNetworkAvailable() // 回到前台：退避中立即重连
            }

            override fun onStop(owner: LifecycleOwner) = repo.setVisible(false)
        })

        app.getSystemService(ConnectivityManager::class.java)?.registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) = repo.onNetworkAvailable()
        })

        scope.launch {
            repo.connection.map { keepsAlive(it.state) }.distinctUntilChanged().collect { alive ->
                if (alive) V2Service.start(app) else V2Service.stop(app)
            }
        }
    }

    /** 用保存的账号连接（通知栏操作时进程可能刚被拉起，连接还没建立）；没有凭证返回 false */
    fun ensureStarted(ctx: Context, repo: V2Repository): Boolean {
        if (repo.connection.value.state != ConnState.DISCONNECTED) return true
        val u = SecureCredentials.username(ctx) ?: return false
        val p = SecureCredentials.password(ctx) ?: return false
        repo.setCredentials(u, p, "${Build.MANUFACTURER} ${Build.MODEL}".trim().take(64))
        repo.connect()
        return true
    }
}

/** 前台服务：常驻通知显示连接状态。Android 14+ 用 remoteMessaging 类型（没有 dataSync 的时长限制） */
@AndroidEntryPoint
class V2Service : Service() {
    @Inject lateinit var repo: V2Repository
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)

    override fun onCreate() {
        super.onCreate()
        goForeground(repo.connection.value.state)
        scope.launch { repo.connection.collect { goForeground(it.state) } }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        goForeground(repo.connection.value.state)
        return START_STICKY
    }

    private fun goForeground(s: ConnState) {
        val type = when {
            Build.VERSION.SDK_INT >= 34 -> ServiceInfo.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING
            Build.VERSION.SDK_INT >= 29 -> ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
            else -> 0
        }
        val open = android.app.PendingIntent.getActivity(
            this, 0, Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
            android.app.PendingIntent.FLAG_IMMUTABLE,
        )
        val n = NotificationCompat.Builder(this, AndroidNotifier.CH_CONN)
            .setSmallIcon(R.drawable.ic_stat_mychat)
            .setContentTitle("MyChat")
            .setContentText(label(s))
            .setOngoing(true)
            .setSilent(true)
            .setShowWhen(false)
            .setPriority(NotificationCompat.PRIORITY_MIN)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setContentIntent(open)
            .build()
        try {
            ServiceCompat.startForeground(this, NOTIF_ID, n, type)
        } catch (e: Exception) {
            AppLogger.e("V2Service", "startForeground 失败: ${e.message}")
            stopSelf()
        }
    }

    override fun onDestroy() {
        scope.cancel()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    companion object {
        private const val NOTIF_ID = 3000

        fun label(s: ConnState) = when (s) {
            ConnState.CONNECTED -> "已连接到 Mac"
            ConnState.WAITING_DESKTOP -> "Mac 离线，等待上线"
            ConnState.BACKOFF -> "连接中断，正在重连"
            else -> "正在连接…"
        }

        fun start(ctx: Context) {
            try {
                ContextCompat.startForegroundService(ctx, Intent(ctx, V2Service::class.java))
            } catch (e: Exception) {
                // Android 12+ 不允许从后台启动前台服务：等 App 回到前台再开
                AppLogger.e("V2Service", "无法启动前台服务: ${e.message}")
            }
        }

        fun stop(ctx: Context) {
            ctx.stopService(Intent(ctx, V2Service::class.java))
        }
    }
}

/** 通知栏上的"允许 / 拒绝"（3.11）。"允许"在 API 31+ 由系统先要求解锁才会送到这里 */
@AndroidEntryPoint
class V2ActionReceiver : BroadcastReceiver() {
    @Inject lateinit var repo: V2Repository

    override fun onReceive(context: Context, intent: Intent) {
        val reqId = intent.getStringExtra(AndroidNotifier.EXTRA_REQ) ?: return
        val allow = when (intent.action) {
            ACTION_ALLOW -> true
            ACTION_DENY -> false
            else -> return
        }
        V2Runtime.ensureStarted(context, repo)
        val pending = goAsync()
        repo.answerFromNotification(reqId, allow) { pending.finish() }
    }

    companion object {
        const val ACTION_ALLOW = "com.mychat.v2.ALLOW"
        const val ACTION_DENY = "com.mychat.v2.DENY"
    }
}

/** API 28–30：通知栏"允许"先打开这个透明页面请求解锁，解锁成功才提交（3.11 / PM-15） */
@AndroidEntryPoint
class UnlockActivity : ComponentActivity() {
    @Inject lateinit var repo: V2Repository

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val reqId = intent.getStringExtra(AndroidNotifier.EXTRA_REQ)
        if (reqId == null) {
            finish()
            return
        }
        val km = getSystemService(KeyguardManager::class.java)
        if (!km.isKeyguardLocked) {
            submit(reqId)
            return
        }
        km.requestDismissKeyguard(this, object : KeyguardManager.KeyguardDismissCallback() {
            override fun onDismissSucceeded() = submit(reqId)
            override fun onDismissCancelled() = finish()
            override fun onDismissError() = finish()
        })
    }

    private fun submit(reqId: String) {
        V2Runtime.ensureStarted(this, repo)
        repo.answerFromNotification(reqId, true)
        finish()
    }
}
