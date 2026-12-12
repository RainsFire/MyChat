package com.mychat.v2.notify

import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import com.mychat.MainActivity
import com.mychat.R
import com.mychat.v2.data.RequestEntity

/**
 * Android 通知（NT-01 / NT-02 / 3.11）：
 * - 回复完成：每个会话一条（tag = reply:sid），点开进入该会话；
 * - 审批：每个请求一条（tag = req:reqId），"拒绝"锁屏可用；"允许"必须先解锁：
 *   API 31+ 用 setAuthenticationRequired(true)，API 28–30 打开 [UnlockActivity] 请求解锁后再提交；
 *   内容在通知里看不全（太长、含不可见字符、超过 64 KB）时不提供"允许"，只能点开 App 查看；
 * - 提问：点开进入会话作答。
 */
class AndroidNotifier(private val ctx: Context) : Notifier {
    private val nm = NotificationManagerCompat.from(ctx)

    init {
        createChannels(ctx)
    }

    override fun reply(sid: String, title: String, preview: String) {
        post(
            "reply:$sid",
            NotificationCompat.Builder(ctx, CH_REPLY)
                .setSmallIcon(R.drawable.ic_stat_mychat)
                .setContentTitle(title)
                .setContentText(preview)
                .setStyle(NotificationCompat.BigTextStyle().bigText(preview))
                .setCategory(NotificationCompat.CATEGORY_MESSAGE)
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setAutoCancel(true)
                .setAllowSystemGeneratedContextualActions(false) // 不让系统把 README.md 之类认成链接加按钮
                .setContentIntent(openSession(sid, "reply:$sid"))
                .build(),
        )
    }

    override fun request(req: RequestEntity, sessionTitle: String) {
        val tag = "req:${req.reqId}"
        val b = NotificationCompat.Builder(ctx, CH_APPROVAL)
            .setSmallIcon(R.drawable.ic_stat_mychat)
            .setSubText(sessionTitle)
            .setCategory(NotificationCompat.CATEGORY_REMINDER)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            // 系统设为"锁屏隐藏敏感内容"时只显示 publicVersion；设为"显示全部内容"时由用户自己决定
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setOnlyAlertOnce(true)
            .setAllowSystemGeneratedContextualActions(false)
            .setAutoCancel(true)
            .setContentIntent(openSession(req.sid, tag))
            .setTimeoutAfter((req.expiresAt - System.currentTimeMillis()).coerceAtLeast(1_000))
        if (req.kind == "permission") {
            val p = NotifyText.permission(req.json)
            b.setContentTitle(p.title).setContentText(p.body.lineSequence().first())
                .setStyle(NotificationCompat.BigTextStyle().bigText(if (p.allowInNotification) p.body else p.body.take(300) + "…\n内容较长或含特殊字符，请打开 App 查看完整内容后再允许"))
                .setPublicVersion(publicVersion(p.title, sessionTitle))
                .addAction(0, "拒绝", action(V2ActionReceiver.ACTION_DENY, req.reqId))
            if (p.allowInNotification) b.addAction(allowAction(req.reqId))
        } else {
            val q = NotifyText.question(req.json)
            b.setContentTitle("Claude 有问题想问你").setContentText(q).setStyle(NotificationCompat.BigTextStyle().bigText(q))
                .setPublicVersion(publicVersion("Claude 有问题想问你", sessionTitle))
                .addAction(0, "去回答", openSession(req.sid, "$tag:open"))
        }
        post(tag, b.build())
    }

    override fun cancelRequest(reqId: String) = nm.cancel("req:$reqId", ID)
    override fun cancelReply(sid: String) = nm.cancel("reply:$sid", ID)

    private fun publicVersion(title: String, sessionTitle: String): Notification =
        NotificationCompat.Builder(ctx, CH_APPROVAL).setSmallIcon(R.drawable.ic_stat_mychat)
            .setContentTitle(title).setContentText("$sessionTitle · 解锁后查看详情").build()

    private fun allowAction(reqId: String): NotificationCompat.Action =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            NotificationCompat.Action.Builder(0, "允许", action(V2ActionReceiver.ACTION_ALLOW, reqId))
                .setAuthenticationRequired(true).build()
        } else {
            val i = Intent(ctx, UnlockActivity::class.java).putExtra(EXTRA_REQ, reqId)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_NO_HISTORY or Intent.FLAG_ACTIVITY_EXCLUDE_FROM_RECENTS)
            NotificationCompat.Action.Builder(0, "允许", PendingIntent.getActivity(ctx, code("allow:$reqId"), i, FLAGS)).build()
        }

    private fun action(act: String, reqId: String): PendingIntent {
        val i = Intent(ctx, V2ActionReceiver::class.java).setAction(act).putExtra(EXTRA_REQ, reqId)
        return PendingIntent.getBroadcast(ctx, code("$act:$reqId"), i, FLAGS)
    }

    private fun openSession(sid: String?, key: String): PendingIntent {
        val i = Intent(ctx, MainActivity::class.java).putExtra(EXTRA_SID, sid)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        return PendingIntent.getActivity(ctx, code(key), i, FLAGS)
    }

    override fun update(versionName: String) {
        post(
            "update",
            NotificationCompat.Builder(ctx, CH_UPDATE)
                .setSmallIcon(R.drawable.ic_stat_mychat)
                .setContentTitle("MyChat $versionName 可以更新")
                .setContentText("打开 App 即可从 Mac 下载并安装")
                .setAutoCancel(true)
                .setContentIntent(openSession(null, "update"))
                .build(),
        )
    }

    @SuppressLint("MissingPermission") // 已用 areNotificationsEnabled 检查（含 Android 13 运行时权限）
    private fun post(tag: String, n: Notification) {
        if (!nm.areNotificationsEnabled()) return
        try {
            nm.notify(tag, ID, n)
        } catch (e: SecurityException) {
            // 权限在检查后被撤销
        }
    }

    companion object {
        const val CH_REPLY = "v2_reply"
        const val CH_APPROVAL = "v2_approval"
        const val CH_CONN = "v2_connection"
        const val CH_UPDATE = "v2_update"
        const val EXTRA_SID = "com.mychat.v2.SID"
        const val EXTRA_REQ = "com.mychat.v2.REQ"
        private const val ID = 1
        private const val FLAGS = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE

        /** PendingIntent 的 requestCode：不同通知、不同按钮要互不覆盖 */
        private fun code(key: String) = key.hashCode()

        fun createChannels(ctx: Context) {
            val nm = ctx.getSystemService(NotificationManager::class.java)
            nm.createNotificationChannels(
                listOf(
                    NotificationChannel(CH_REPLY, "回复完成", NotificationManager.IMPORTANCE_HIGH).apply {
                        description = "App 在后台时，Claude 回复完成后提醒"
                    },
                    NotificationChannel(CH_APPROVAL, "审批与提问", NotificationManager.IMPORTANCE_HIGH).apply {
                        description = "Claude 需要你允许操作或回答问题"
                        lockscreenVisibility = Notification.VISIBILITY_PRIVATE
                    },
                    NotificationChannel(CH_UPDATE, "应用更新", NotificationManager.IMPORTANCE_DEFAULT).apply {
                        description = "Mac 上发布了新版本 MyChat"
                    },
                    NotificationChannel(CH_CONN, "后台连接", NotificationManager.IMPORTANCE_MIN).apply {
                        description = "保持与 Mac 的连接（常驻通知，可以在系统设置里折叠）"
                        setShowBadge(false)
                        setSound(null, null)
                        enableVibration(false)
                    },
                ),
            )
        }
    }
}
