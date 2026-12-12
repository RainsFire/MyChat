package com.mychat.v2.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.SystemUpdate
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.mychat.BuildConfig
import com.mychat.v2.update.AppUpdater.Phase

private fun mb(bytes: Long) = "%.1f MB".format(bytes / 1048576.0)

/**
 * 应用更新卡片。
 * full=true：设置页，始终显示当前版本和"检查更新"；full=false：会话列表顶部，只在有新版本时出现。
 * 点"下载并安装"后，下载完成会自动打开系统安装界面。
 */
@Composable
fun UpdateCard(vm: V2ViewModel, full: Boolean, modifier: Modifier = Modifier) {
    val st by vm.update.collectAsState()
    val ctx = LocalContext.current
    var autoInstall by rememberSaveable { mutableStateOf(false) }
    /** 已打开「安装未知应用」设置页：回到 App 时如果已经允许，自动继续安装 */
    var awaitingPermission by rememberSaveable { mutableStateOf(false) }
    val phase = st.phase
    val install = { f: java.io.File -> awaitingPermission = vm.installUpdate(ctx, f) }
    LaunchedEffect(phase) {
        if (phase is Phase.Ready && autoInstall) {
            autoInstall = false
            install(phase.file)
        }
    }
    val lifecycle = androidx.compose.ui.platform.LocalLifecycleOwner.current.lifecycle
    androidx.compose.runtime.DisposableEffect(lifecycle) {
        val obs = androidx.lifecycle.LifecycleEventObserver { _, e ->
            if (e == androidx.lifecycle.Lifecycle.Event.ON_RESUME && awaitingPermission) {
                awaitingPermission = false
                val p = vm.update.value.phase
                if (p is Phase.Ready && ctx.packageManager.canRequestPackageInstalls()) install(p.file)
            }
        }
        lifecycle.addObserver(obs)
        onDispose { lifecycle.removeObserver(obs) }
    }
    val info = st.available
    if (info == null) {
        if (!full) return
        SectionCard(modifier, padding = androidx.compose.foundation.layout.PaddingValues(0.dp), spacing = 0.dp) {
            ListRow(
                "MyChat ${BuildConfig.VERSION_NAME}", "新版本由 Mac 发布，经加密连接下载",
                leading = { IconTile(Icons.Rounded.SystemUpdate, size = 36.dp) },
                trailing = { TextButton({ vm.checkUpdate(manual = true) }) { Text("检查更新", color = T.accent, style = MaterialTheme.typography.titleSmall) } },
            )
        }
        return
    }
    SectionCard(modifier, spacing = Gap.m) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            IconTile(Icons.Rounded.SystemUpdate, tint = T.onAccent, bg = T.accent, size = 36.dp)
            Spacer(Modifier.width(Gap.m))
            Column(Modifier.weight(1f)) {
                Text("MyChat ${info.versionName} 可以更新", style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold))
                Text("当前 ${BuildConfig.VERSION_NAME} · ${mb(info.size)} · 从 Mac 下载", style = MaterialTheme.typography.labelSmall.copy(color = T.muted))
            }
        }
        when (phase) {
            is Phase.Downloading -> {
                val p = if (phase.total > 0) phase.done.toFloat() / phase.total else 0f
                LinearProgressIndicator(
                    progress = { p }, modifier = Modifier.fillMaxWidth().height(6.dp).clip(RoundedCornerShape(3.dp)),
                    color = T.accent, trackColor = T.outline,
                )
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text("已下载 ${mb(phase.done)} / ${mb(phase.total)}", style = MaterialTheme.typography.labelMedium, modifier = Modifier.weight(1f))
                    TextButton({ autoInstall = false; vm.cancelUpdate() }) { Text("暂停", color = T.accent) }
                }
            }
            Phase.Verifying -> Text("正在校验安装包…", style = MaterialTheme.typography.labelMedium)
            is Phase.Ready -> PrimaryButton("安装", { install(phase.file) }, Modifier.fillMaxWidth(), compact = true)
            is Phase.Failed -> {
                Notice(phase.message, tone = Tone.Warn)
                PrimaryButton("重试（从断点继续）", { autoInstall = true; vm.downloadUpdate() }, Modifier.fillMaxWidth(), compact = true)
            }
            Phase.Idle -> PrimaryButton("下载并安装", { autoInstall = true; vm.downloadUpdate() }, Modifier.fillMaxWidth(), compact = true)
        }
        if (awaitingPermission) Text("请在系统设置里打开「允许安装应用」，返回后会自动继续。", style = MaterialTheme.typography.labelSmall.copy(color = T.accent))
        if (full) Text("首次安装时系统会请你允许 MyChat「安装未知应用」；每次安装还需要你在系统界面确认。", style = MaterialTheme.typography.labelSmall)
    }
}
