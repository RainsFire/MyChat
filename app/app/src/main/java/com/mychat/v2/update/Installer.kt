package com.mychat.v2.update

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.Settings
import androidx.core.content.FileProvider
import java.io.File

/** 把下载好的 APK 交给系统安装器 */
object Installer {
    sealed interface Result {
        data object Launched : Result
        /** 需要先在系统设置里允许 MyChat 安装应用；已打开设置页 */
        data object NeedPermission : Result
        data class Invalid(val message: String) : Result
    }

    fun install(ctx: Context, apk: File): Result {
        // 安装前再核对一次：包名必须是自己，版本必须更新（签名由系统在安装时校验）
        val pm = ctx.packageManager
        val archive = pm.getPackageArchiveInfo(apk.path, 0) ?: return Result.Invalid("安装包无法解析")
        if (archive.packageName != ctx.packageName) return Result.Invalid("安装包不是这个应用（${archive.packageName}）")
        val current = pm.getPackageInfo(ctx.packageName, 0).longVersionCode
        if (archive.longVersionCode <= current) return Result.Invalid("安装包版本不比当前新")

        if (!pm.canRequestPackageInstalls()) {
            ctx.startActivity(
                Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${ctx.packageName}"))
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
            )
            return Result.NeedPermission
        }
        val uri = FileProvider.getUriForFile(ctx, ctx.packageName + ".files", apk)
        ctx.startActivity(
            Intent(Intent.ACTION_VIEW).setDataAndType(uri, "application/vnd.android.package-archive")
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK),
        )
        return Result.Launched
    }
}
