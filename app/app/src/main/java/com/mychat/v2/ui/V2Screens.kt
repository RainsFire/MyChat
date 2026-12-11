package com.mychat.v2.ui

import android.content.ClipboardManager
import android.content.Context
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.automirrored.rounded.Logout
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.ArrowUpward
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.ChevronRight
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.ContentPaste
import androidx.compose.material.icons.rounded.ErrorOutline
import androidx.compose.material.icons.rounded.ExpandLess
import androidx.compose.material.icons.rounded.ExpandMore
import androidx.compose.material.icons.rounded.Folder
import androidx.compose.material.icons.rounded.History
import androidx.compose.material.icons.rounded.Home
import androidx.compose.material.icons.rounded.KeyboardArrowDown
import androidx.compose.material.icons.rounded.LinkOff
import androidx.compose.material.icons.rounded.Lock
import androidx.compose.material.icons.rounded.QrCodeScanner
import androidx.compose.material.icons.rounded.Settings
import androidx.compose.material.icons.rounded.Shield
import androidx.compose.material.icons.rounded.Stop
import androidx.compose.material.icons.rounded.Warning
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExtendedFloatingActionButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions
import com.mychat.v2.V2Repository
import com.mychat.v2.data.ChatItemEntity
import com.mychat.v2.data.RequestEntity
import com.mychat.v2.data.SettingsReviewEntity
import com.mychat.v2.net.ConnState
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import kotlinx.coroutines.delay
import dev.jeziellago.compose.markdowntext.MarkdownText
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

/**
 * v2 界面（设计文档 7.3）：登录 → 扫码配对 → 会话列表 → 聊天；审批、提问、设置确认、设置页。
 */
@Composable
fun V2App(vm: V2ViewModel) {
    V2Theme {
        Box(Modifier.fillMaxSize().background(T.bg)) { V2Root(vm) }
    }
}

@Composable
private fun V2Root(vm: V2ViewModel) {
    val conn by vm.connection.collectAsState()
    var loggedIn by remember { mutableStateOf(vm.hasCredentials()) }
    var screen by remember { mutableStateOf("sessions") }
    val sid by vm.currentSid.collectAsState()

    LaunchedEffect(Unit) { if (loggedIn) vm.start() }

    val route = when {
        !loggedIn || conn.state == ConnState.AUTH_FAILED -> "login"
        conn.state == ConnState.UNPAIRED || conn.state == ConnState.PAIRING -> "pair"
        conn.state == ConnState.VERSION_MISMATCH -> "version"
        screen == "settings" -> "settings"
        screen == "chat" && sid != null -> "chat"
        else -> "sessions"
    }
    AnimatedContent(route, transitionSpec = { fadeIn() togetherWith fadeOut() }, label = "route") { r ->
        when (r) {
            "login" -> LoginScreen(conn) { u, p -> vm.login(u, p); loggedIn = true }
            "pair" -> PairScreen(vm, conn)
            "version" -> CenterMessage(Icons.Rounded.Warning, "版本不兼容", "Mac 上的 MyChat Agent 与本 App 的协议版本不一致，请升级较旧的一端。")
            "settings" -> SettingsScreen(vm, onBack = { screen = if (sid != null) "chat" else "sessions" }, onLogout = { vm.logout(); loggedIn = false })
            "chat" -> ChatScreen(vm, onBack = { screen = "sessions" }, onSettings = { screen = "settings" })
            else -> SessionsScreen(vm, onOpen = { vm.openSession(it); screen = "chat" }, onSettings = { screen = "settings" })
        }
    }

    // 设置文件确认：会话在等它，任何页面上都弹出
    val reviews by vm.pendingReviews.collectAsState()
    reviews.firstOrNull()?.let { SettingsReviewSheet(vm, it) }

    val toast by vm.toast.collectAsState()
    toast?.let {
        AlertDialog(
            onDismissRequest = { vm.toast.value = null }, containerColor = T.surface,
            confirmButton = { TextButton({ vm.toast.value = null }) { Text("好", color = T.accent) } },
            text = { Text(it, style = MaterialTheme.typography.bodyMedium) },
        )
    }
}

@Composable
private fun CenterMessage(icon: androidx.compose.ui.graphics.vector.ImageVector, title: String, body: String) {
    Column(Modifier.fillMaxSize().padding(40.dp), verticalArrangement = Arrangement.Center, horizontalAlignment = Alignment.CenterHorizontally) {
        IconTile(icon, size = 64.dp)
        Spacer(Modifier.height(20.dp))
        Text(title, style = MaterialTheme.typography.headlineSmall)
        Spacer(Modifier.height(8.dp))
        Text(body, style = MaterialTheme.typography.bodyMedium.copy(color = T.muted), textAlign = TextAlign.Center)
    }
}

fun connTone(s: ConnState, detail: String?): Tone = when (s) {
    ConnState.CONNECTED -> Tone.Ok
    ConnState.CONNECTING, ConnState.AUTHENTICATING, ConnState.HANDSHAKING, ConnState.RESUMING, ConnState.PAIRING -> Tone.Busy
    ConnState.WAITING_DESKTOP -> Tone.Warn
    ConnState.BACKOFF -> if (detail == "mitm_warning") Tone.Error else Tone.Warn
    ConnState.AUTH_FAILED, ConnState.VERSION_MISMATCH -> Tone.Error
    ConnState.DISCONNECTED, ConnState.UNPAIRED -> Tone.Idle
}

fun connLabel(s: ConnState, detail: String?): String = when (s) {
    ConnState.CONNECTED -> "已连接"
    ConnState.CONNECTING, ConnState.AUTHENTICATING -> "正在连接中继…"
    ConnState.HANDSHAKING -> "正在建立加密通道…"
    ConnState.WAITING_DESKTOP -> "Mac 不在线，等待它上线"
    ConnState.RESUMING -> "正在同步…"
    ConnState.BACKOFF -> when (detail) {
        "mitm_warning" -> "Mac 身份校验多次失败，可能存在中间人攻击"
        "replaced" -> "已在另一台设备上连接，稍后重试"
        else -> "连接断开，正在重连"
    }
    ConnState.DISCONNECTED -> if (detail == "replaced") "已在另一台设备上连接，已停止自动重连" else "未连接"
    ConnState.AUTH_FAILED -> "账号或密码错误"
    ConnState.UNPAIRED -> "未配对"
    ConnState.PAIRING -> "配对中…"
    ConnState.VERSION_MISMATCH -> "版本不兼容"
}

@Composable
private fun ConnBanner(conn: V2Repository.Conn) {
    ConnectionBanner(conn.state != ConnState.CONNECTED, connLabel(conn.state, conn.detail), connTone(conn.state, conn.detail))
}

// ============================ 登录 ============================

@Composable
private fun LoginScreen(conn: V2Repository.Conn, onLogin: (String, String) -> Unit) {
    var u by remember { mutableStateOf("") }
    var p by remember { mutableStateOf("") }
    Column(
        Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding().imePadding().verticalScroll(rememberScrollState()).padding(horizontal = 28.dp),
        verticalArrangement = Arrangement.Center,
    ) {
        Spacer(Modifier.height(72.dp))
        BrandMark(60.dp)
        Spacer(Modifier.height(28.dp))
        Text("欢迎使用 MyChat", style = MaterialTheme.typography.headlineLarge)
        Spacer(Modifier.height(8.dp))
        Text("在手机上和你 Mac 里的 Claude 对话。消息端到端加密，中继服务器看不到内容。", style = MaterialTheme.typography.bodyMedium.copy(color = T.muted))
        Spacer(Modifier.height(36.dp))
        AnimatedVisibility(conn.state == ConnState.AUTH_FAILED) {
            Row(
                Modifier.fillMaxWidth().padding(bottom = 16.dp).clip(RoundedCornerShape(14.dp)).background(T.dangerSoft).padding(12.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(Icons.Rounded.ErrorOutline, null, tint = T.danger, modifier = Modifier.size(18.dp))
                Spacer(Modifier.width(8.dp))
                Text("登录失败：${conn.detail ?: "账号或密码错误"}", style = MaterialTheme.typography.bodyMedium.copy(color = T.danger))
            }
        }
        AppTextField(u, { u = it }, "中继账号")
        Spacer(Modifier.height(12.dp))
        AppTextField(p, { p = it }, "密码", password = true)
        Spacer(Modifier.height(8.dp))
        Text("中继地址会在扫码配对时自动获得", style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(start = 4.dp))
        Spacer(Modifier.height(28.dp))
        PrimaryButton("继续", { onLogin(u.trim(), p) }, Modifier.fillMaxWidth(), enabled = u.isNotBlank() && p.isNotEmpty())
        Spacer(Modifier.height(40.dp))
    }
}

// ============================ 扫码配对 ============================

@Composable
private fun PairScreen(vm: V2ViewModel, conn: V2Repository.Conn) {
    val ctx = LocalContext.current
    var error by remember { mutableStateOf<String?>(null) }
    var paste by remember { mutableStateOf("") }
    var manual by remember { mutableStateOf(false) }
    val scan = rememberLauncherForActivityResult(ScanContract()) { r -> r.contents?.let { error = vm.pair(it) } }
    val pairing = conn.state == ConnState.PAIRING
    val detail = conn.detail
    val failure = when {
        detail == "unpaired_by_mac" -> "Mac 已解除与本机的配对，请重新扫码。"
        detail?.startsWith("pair_failed:") == true -> when (detail.removePrefix("pair_failed:")) {
            "rejected" -> "在 Mac 终端上被拒绝了。"
            "timeout" -> "配对超时（60 秒），请重新扫码。"
            "expired" -> "配对码已过期，请在 Mac 上重新运行 pair。"
            "locked" -> "失败次数过多，配对码已作废。"
            "disconnected" -> "连接中断，请重试。"
            else -> "配对失败：${detail.removePrefix("pair_failed:")}"
        }
        else -> null
    } ?: error

    Column(
        Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding().imePadding().verticalScroll(rememberScrollState()).padding(horizontal = 24.dp),
    ) {
        Spacer(Modifier.height(40.dp))
        IconTile(Icons.Rounded.QrCodeScanner, size = 52.dp)
        Spacer(Modifier.height(20.dp))
        Text("连接你的 Mac", style = MaterialTheme.typography.headlineLarge)
        Spacer(Modifier.height(6.dp))
        Text("只需要一次。之后每次连接都会校验 Mac 的身份。", style = MaterialTheme.typography.bodyMedium.copy(color = T.muted))
        Spacer(Modifier.height(28.dp))

        SectionCard {
            Step(1, "在 Mac 终端运行", code = "node agent/v2/main.js pair")
            Step(2, "扫描终端里出现的二维码")
            Step(3, "核对终端显示的指纹与下方一致，再输入 y")
        }
        Spacer(Modifier.height(16.dp))

        SectionCard(border = T.accent.copy(alpha = 0.35f)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Rounded.Lock, null, tint = T.accent, modifier = Modifier.size(16.dp))
                Spacer(Modifier.width(6.dp))
                Text("本机指纹", style = MaterialTheme.typography.labelMedium)
            }
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                vm.fingerprint.split(" ").forEach { g ->
                    Text(
                        g, fontFamily = Mono, fontSize = 18.sp, fontWeight = FontWeight.SemiBold, color = T.text, textAlign = TextAlign.Center, maxLines = 1,
                        modifier = Modifier.weight(1f).clip(RoundedCornerShape(10.dp)).background(T.accentSoft).padding(vertical = 8.dp),
                    )
                }
            }
        }
        Spacer(Modifier.height(20.dp))

        AnimatedVisibility(failure != null && !pairing) {
            Row(
                Modifier.fillMaxWidth().padding(bottom = 16.dp).clip(RoundedCornerShape(14.dp)).background(T.dangerSoft).padding(12.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(Icons.Rounded.ErrorOutline, null, tint = T.danger, modifier = Modifier.size(18.dp))
                Spacer(Modifier.width(8.dp))
                Text(failure ?: "", style = MaterialTheme.typography.bodyMedium.copy(color = T.danger))
            }
        }
        if (pairing) {
            SectionCard {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp, color = T.accent)
                    Spacer(Modifier.width(14.dp))
                    Column {
                        Text("等待 Mac 确认", style = MaterialTheme.typography.titleSmall)
                        Text("请在终端核对指纹后输入 y", style = MaterialTheme.typography.bodySmall)
                    }
                }
            }
        } else {
            PrimaryButton(
                "扫描二维码", {
                    error = null
                    scan.launch(ScanOptions().setDesiredBarcodeFormats(ScanOptions.QR_CODE).setPrompt("对准 Mac 终端里的二维码").setBeepEnabled(false).setOrientationLocked(true))
                },
                Modifier.fillMaxWidth(), icon = Icons.Rounded.QrCodeScanner,
            )
            Spacer(Modifier.height(4.dp))
            TextButton({ manual = !manual }, Modifier.align(Alignment.CenterHorizontally)) {
                Text(if (manual) "收起" else "无法扫码？手动输入配对内容", color = T.muted, style = MaterialTheme.typography.labelMedium)
            }
            AnimatedVisibility(manual) {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text("复制终端里「配对内容：」后面的整段文字，粘贴到这里。", style = MaterialTheme.typography.bodySmall)
                    AppTextField(paste, { paste = it }, "配对内容", singleLine = false, mono = true, minLines = 3)
                    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        SecondaryButton("粘贴", {
                            val cm = ctx.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                            paste = cm.primaryClip?.getItemAt(0)?.text?.toString() ?: ""
                        }, Modifier.weight(1f), icon = Icons.Rounded.ContentPaste)
                        PrimaryButton("配对", { error = vm.pair(paste) }, Modifier.weight(1f), enabled = paste.isNotBlank())
                    }
                }
            }
        }
        Spacer(Modifier.height(40.dp))
    }
}

@Composable
private fun Step(n: Int, text: String, code: String? = null) {
    Row(verticalAlignment = Alignment.Top) {
        Box(Modifier.size(24.dp).clip(CircleShape).background(T.accentSoft), contentAlignment = Alignment.Center) {
            Text("$n", style = MaterialTheme.typography.labelMedium.copy(color = T.accent, fontWeight = FontWeight.Bold))
        }
        Spacer(Modifier.width(12.dp))
        Column(Modifier.padding(top = 2.dp)) {
            Text(text, style = MaterialTheme.typography.bodyMedium)
            if (code != null) {
                Spacer(Modifier.height(6.dp))
                Text(code, fontFamily = Mono, fontSize = 12.5.sp, color = T.text, modifier = Modifier.clip(RoundedCornerShape(8.dp)).background(T.code).padding(horizontal = 8.dp, vertical = 5.dp))
            }
        }
    }
}

// ============================ 会话列表 ============================

@Composable
private fun SessionsScreen(vm: V2ViewModel, onOpen: (String) -> Unit, onSettings: () -> Unit) {
    val sessions by vm.sessions.collectAsState()
    val conn by vm.connection.collectAsState()
    val dayCost by vm.dayCost.collectAsState()
    var picking by remember { mutableStateOf(false) }
    LaunchedEffect(conn.state) { if (conn.state == ConnState.CONNECTED) vm.refreshSessions() }
    Scaffold(
        containerColor = T.bg,
        contentWindowInsets = WindowInsets(0),
        floatingActionButton = {
            AnimatedVisibility(conn.state == ConnState.CONNECTED, enter = fadeIn(), exit = fadeOut()) {
                ExtendedFloatingActionButton(
                    onClick = { picking = true }, containerColor = T.accent, contentColor = T.onAccent, shape = RoundedCornerShape(18.dp),
                    icon = { Icon(Icons.Rounded.Add, null) }, text = { Text("新会话", style = MaterialTheme.typography.labelLarge) },
                    modifier = Modifier.navigationBarsPadding(),
                )
            }
        },
    ) { pad ->
        Column(Modifier.padding(pad).fillMaxSize().statusBarsPadding()) {
            Row(Modifier.fillMaxWidth().padding(start = 24.dp, end = 12.dp, top = 20.dp, bottom = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text("会话", style = MaterialTheme.typography.headlineLarge)
                    Spacer(Modifier.height(6.dp))
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Pill(if (conn.state == ConnState.CONNECTED) "Mac 已连接" else connLabel(conn.state, conn.detail), connTone(conn.state, conn.detail))
                        dayCost?.let { Pill("今日 $%.2f".format(it)) }
                    }
                }
                IconButton(onSettings) { Icon(Icons.Rounded.Settings, "设置", tint = T.muted) }
            }
            if (sessions.isEmpty()) {
                Box(Modifier.weight(1f)) {
                    CenterMessage(Icons.Rounded.Folder, "还没有会话", "点右下角「新会话」，选一个项目目录，让 Claude 在那里工作。")
                }
            } else {
                LazyColumn(Modifier.weight(1f), contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 120.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    items(sessions, key = { it.sid }) { s ->
                        val st = vm.status.collectAsState().value[s.sid]
                        val busy = st?.optBoolean("busy") == true
                        val waiting = (st?.optInt("pendingApprovals") ?: 0) > 0
                        Row(
                            Modifier.fillMaxWidth().clip(RoundedCornerShape(18.dp)).background(T.surface).border(1.dp, T.outline, RoundedCornerShape(18.dp))
                                .clickable { onOpen(s.sid) }.padding(14.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            if (s.readOnly) IconTile(Icons.Rounded.History, tint = T.muted, bg = T.surfaceAlt) else IconTile(Icons.Rounded.Folder)
                            Spacer(Modifier.width(14.dp))
                            Column(Modifier.weight(1f)) {
                                Text(s.title ?: s.cwd?.substringAfterLast('/')?.ifEmpty { "~" } ?: "会话", style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                Spacer(Modifier.height(2.dp))
                                Text(
                                    if (s.readOnly) "只读 · 旧版本的聊天记录" else listOfNotNull(shortPath(s.cwd), s.model?.let { prettyModel(it) }).joinToString(" · "),
                                    style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis,
                                )
                            }
                            Spacer(Modifier.width(8.dp))
                            Column(horizontalAlignment = Alignment.End) {
                                when {
                                    waiting -> Pill("待确认", Tone.Warn)
                                    busy -> Pill("运行中", Tone.Busy)
                                    else -> Text(relativeTime(s.lastActiveAt), style = MaterialTheme.typography.labelSmall)
                                }
                                if (s.costUsd >= 0.005) Text("$%.2f".format(s.costUsd), style = MaterialTheme.typography.labelSmall, modifier = Modifier.padding(top = 4.dp))
                            }
                        }
                    }
                }
            }
        }
    }
    if (picking) DirPickerSheet(vm, onDismiss = { picking = false }) { cwd ->
        picking = false
        vm.createSession(cwd) { onOpen(it) }
    }
}

/** 目录选择（dir_list）；选择主目录本身时二次确认（7.3） */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun DirPickerSheet(vm: V2ViewModel, onDismiss: () -> Unit, onPick: (String) -> Unit) {
    var path by remember { mutableStateOf("~") }
    var shown by remember { mutableStateOf<String?>(null) }
    var home by remember { mutableStateOf<String?>(null) }
    var entries by remember { mutableStateOf<List<String>?>(null) }
    var err by remember { mutableStateOf<String?>(null) }
    var confirmHome by remember { mutableStateOf(false) }
    LaunchedEffect(path) {
        err = null
        entries = null
        vm.listDir(path).onSuccess { r ->
            shown = r.getString("path")
            if (home == null) home = shown
            val a = r.getJSONArray("entries")
            entries = (0 until a.length()).map { a.getJSONObject(it) }.filter { it.optBoolean("isDir") && !it.getString("name").startsWith(".") }.map { it.getString("name") }.sortedBy { it.lowercase() }
        }.onFailure {
            err = if (it.message == "path_denied") "这个目录受保护，不能访问" else "无法打开：${it.message}"
            entries = emptyList()
        }
    }
    ModalBottomSheet(onDismiss, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true), containerColor = T.surface) {
        Column(Modifier.fillMaxWidth().navigationBarsPadding()) {
            Text("选择项目目录", style = MaterialTheme.typography.titleLarge, modifier = Modifier.padding(horizontal = 24.dp))
            Spacer(Modifier.height(10.dp))
            // 面包屑
            val crumbs = shortPath(shown, home).split('/').filter { it.isNotEmpty() }
            Row(
                Modifier.fillMaxWidth().padding(horizontal = 20.dp).horizontalScrollCompat(),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                crumbs.forEachIndexed { i, c ->
                    if (i > 0) Icon(Icons.Rounded.ChevronRight, null, tint = T.faint, modifier = Modifier.size(16.dp))
                    Text(
                        if (c == "~") "主目录" else c,
                        style = MaterialTheme.typography.labelMedium.copy(color = if (i == crumbs.lastIndex) T.text else T.muted),
                        modifier = Modifier.clip(RoundedCornerShape(8.dp)).clickable {
                            val target = crumbs.take(i + 1).joinToString("/")
                            path = if (target == "~") "~" else target
                        }.padding(horizontal = 6.dp, vertical = 4.dp),
                    )
                }
            }
            HorizontalDivider(color = T.outline, modifier = Modifier.padding(top = 8.dp))
            Box(Modifier.fillMaxWidth().heightIn(min = 220.dp, max = 420.dp)) {
                when {
                    entries == null -> CircularProgressIndicator(Modifier.align(Alignment.Center).size(24.dp), strokeWidth = 2.dp, color = T.accent)
                    err != null -> Text(err!!, style = MaterialTheme.typography.bodyMedium.copy(color = T.danger), modifier = Modifier.padding(24.dp))
                    entries!!.isEmpty() -> Text("没有子目录", style = MaterialTheme.typography.bodyMedium.copy(color = T.muted), modifier = Modifier.padding(24.dp))
                    else -> LazyColumn {
                        items(entries!!) { name ->
                            ListRow(name, leading = { IconTile(Icons.Rounded.Folder, size = 34.dp) }, trailing = { Icon(Icons.Rounded.ChevronRight, null, tint = T.faint) }, onClick = { path = "$shown/$name" })
                        }
                    }
                }
            }
            HorizontalDivider(color = T.outline)
            Row(Modifier.fillMaxWidth().padding(16.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                SecondaryButton("取消", onDismiss, Modifier.weight(1f))
                PrimaryButton("在这里开始", { if (shown == home) confirmHome = true else shown?.let(onPick) }, Modifier.weight(1.4f), enabled = shown != null && err == null)
            }
        }
    }
    if (confirmHome) ConfirmDialog(
        "在整个主目录工作？", "Claude 将可以读写主目录下的所有文件（受保护的目录除外）。建议选择具体的项目目录。",
        "仍然使用主目录", danger = true, onConfirm = { confirmHome = false; shown?.let(onPick) }, onDismiss = { confirmHome = false },
    )
}

private fun Modifier.horizontalScrollCompat(): Modifier = this

@Composable
private fun ConfirmDialog(title: String, body: String, confirm: String, danger: Boolean = false, onConfirm: () -> Unit, onDismiss: () -> Unit, extra: (@Composable () -> Unit)? = null) {
    AlertDialog(
        onDismissRequest = onDismiss, containerColor = T.surface, shape = RoundedCornerShape(24.dp),
        title = { Text(title, style = MaterialTheme.typography.titleLarge) },
        text = { Column(verticalArrangement = Arrangement.spacedBy(10.dp)) { Text(body, style = MaterialTheme.typography.bodyMedium.copy(color = T.muted)); extra?.invoke() } },
        confirmButton = { TextButton(onConfirm) { Text(confirm, color = if (danger) T.danger else T.accent, fontWeight = FontWeight.SemiBold) } },
        dismissButton = { TextButton(onDismiss) { Text("取消", color = T.muted) } },
    )
}

// ============================ 聊天 ============================

private val MODES = listOf(
    Triple("default", "逐个审批", "每次执行命令或修改文件前都问你"),
    Triple("acceptEdits", "自动接受编辑", "修改文件不再询问，执行命令仍要审批"),
    Triple("plan", "只做计划", "只读分析，给出方案，不动任何文件"),
    Triple("bypassPermissions", "全部放行", "所有操作都不再询问（受保护目录仍然拒绝）"),
)

fun sessionStateLabel(st: JSONObject?): Pair<String, Tone>? {
    if (st == null) return null
    if (st.optInt("pendingApprovals") > 0) return "等待你确认" to Tone.Warn
    if (st.optBoolean("busy")) {
        val q = st.optInt("queued").let { if (it > 0) " · 排队 $it" else "" }
        return when (st.optString("turnState")) {
            "TOOL_RUNNING" -> "正在执行工具$q"
            "INTERRUPTING" -> "正在停止…"
            "STREAMING" -> "正在回复$q"
            else -> "思考中$q"
        } to Tone.Busy
    }
    return when (st.optString("state")) {
        "STARTING" -> "启动中" to Tone.Busy
        "SETTINGS_PENDING" -> "等待确认设置文件" to Tone.Warn
        "FAILED" -> "会话出错" to Tone.Error
        else -> "就绪" to Tone.Ok
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ChatScreen(vm: V2ViewModel, onBack: () -> Unit, onSettings: () -> Unit) {
    val sid by vm.currentSid.collectAsState()
    val items by vm.items.collectAsState()
    val conn by vm.connection.collectAsState()
    val statusMap by vm.status.collectAsState()
    val sessions by vm.sessions.collectAsState()
    val requests by vm.pendingRequests.collectAsState()
    val session = sessions.firstOrNull { it.sid == sid }
    val st = statusMap[sid]
    val mode = st?.optString("mode")?.ifEmpty { null } ?: session?.mode ?: "default"
    val model = st?.optString("model")?.ifEmpty { null } ?: session?.model
    val busy = st?.optBoolean("busy") == true
    val myRequests = requests.filter { it.sid == sid }
    val list = rememberLazyListState()
    val readOnly = session?.readOnly == true
    var confirmBypass by remember { mutableStateOf(false) }
    val lastIsStreamingText = items.lastOrNull()?.let { it.kind == "text" && !it.isFinal } == true

    BackHandler(onBack = onBack)
    LaunchedEffect(items.size, myRequests.size, items.lastOrNull()?.text?.length) {
        val n = items.size + myRequests.size + 2
        if (n > 0) list.animateScrollToItem(n - 1)
    }

    Column(Modifier.fillMaxSize().background(T.bg).imePadding()) {
        // 顶栏
        Row(Modifier.fillMaxWidth().statusBarsPadding().padding(horizontal = 4.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
            IconButton(onBack) { Icon(Icons.AutoMirrored.Rounded.ArrowBack, "返回", tint = T.text) }
            Column(Modifier.weight(1f)) {
                Text(session?.title ?: session?.cwd?.substringAfterLast('/')?.ifEmpty { "~" } ?: "会话", style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                val (label, tone) = if (conn.state != ConnState.CONNECTED) connLabel(conn.state, conn.detail) to connTone(conn.state, conn.detail)
                else sessionStateLabel(st) ?: ("就绪" to Tone.Ok)
                Row(verticalAlignment = Alignment.CenterVertically) {
                    StatusDot(tone, 6.dp)
                    Spacer(Modifier.width(6.dp))
                    Text(if (readOnly) "只读" else label, style = MaterialTheme.typography.labelMedium, maxLines = 1)
                    session?.cwd?.let { Text(" · ${shortPath(it)}", style = MaterialTheme.typography.labelMedium.copy(color = T.faint), maxLines = 1, overflow = TextOverflow.Ellipsis) }
                }
            }
            IconButton(onSettings) { Icon(Icons.Rounded.Settings, "设置", tint = T.muted) }
        }
        HorizontalDivider(color = T.outline)
        ConnBanner(conn)

        LazyColumn(Modifier.weight(1f).fillMaxWidth(), state = list, contentPadding = PaddingValues(horizontal = 18.dp, vertical = 16.dp)) {
            if (items.any { it.uuid != null }) item {
                Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
                    TextButton({ vm.loadOlder() }) { Text("加载更早的消息", color = T.muted, style = MaterialTheme.typography.labelMedium) }
                }
            }
            if (items.isEmpty() && !readOnly) item { EmptyChat(session?.cwd) }
            items(items, key = { it.id }) { ChatItem(vm, it) }
            items(myRequests, key = { it.reqId }) { r -> if (r.kind == "permission") PermissionCard(vm, r) else QuestionCard(vm, r) }
            item { if (busy && !lastIsStreamingText && myRequests.isEmpty()) TypingDots() else Spacer(Modifier.height(4.dp)) }
        }

        if (!readOnly) Composer(
            mode = mode, model = model, busy = busy, enabled = conn.state == ConnState.CONNECTED || conn.state == ConnState.BACKOFF || conn.state == ConnState.WAITING_DESKTOP,
            onSend = { vm.send(it) }, onStop = { vm.interrupt(false) },
            onMode = { if (it == "bypassPermissions") confirmBypass = true else vm.setMode(it) },
            loadModels = { vm.models() }, onModel = { vm.setModel(it) },
        )
    }

    if (confirmBypass) {
        val pending = myRequests.filter { it.kind == "permission" }
        ConfirmDialog(
            "切换到全部放行？", "之后所有工具调用都不再询问你，受保护的目录仍然拒绝。", "全部放行", danger = true,
            onConfirm = { confirmBypass = false; vm.setMode("bypassPermissions", approvePending = pending.isNotEmpty()) },
            onDismiss = { confirmBypass = false },
            extra = if (pending.isEmpty()) null else ({
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text("以下挂起的操作也会被自动批准：", style = MaterialTheme.typography.titleSmall)
                    pending.forEach { r ->
                        val j = JSONObject(r.json)
                        Text("${j.optString("toolName")}  ${toolSummary(j.optString("toolName"), j.opt("input"))}", fontFamily = Mono, fontSize = 12.sp, color = T.text, maxLines = 2)
                    }
                }
            }),
        )
    }
}

@Composable
private fun EmptyChat(cwd: String?) {
    Column(Modifier.fillMaxWidth().padding(top = 80.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        BrandMark(48.dp)
        Spacer(Modifier.height(16.dp))
        Text("有什么可以帮你？", style = MaterialTheme.typography.headlineSmall)
        Spacer(Modifier.height(6.dp))
        Text("Claude 在 ${shortPath(cwd)} 里工作", style = MaterialTheme.typography.bodySmall)
    }
}

@Composable
private fun Composer(
    mode: String, model: String?, busy: Boolean, enabled: Boolean,
    onSend: (String) -> Unit, onStop: () -> Unit, onMode: (String) -> Unit,
    loadModels: suspend () -> List<Pair<String, String>>, onModel: (String) -> Unit,
) {
    var text by remember { mutableStateOf("") }
    var modeMenu by remember { mutableStateOf(false) }
    var models by remember { mutableStateOf<List<Pair<String, String>>?>(null) }
    val scope = rememberCoroutineScope()
    Column(Modifier.fillMaxWidth().background(T.bg).navigationBarsPadding().padding(start = 12.dp, end = 12.dp, top = 6.dp, bottom = 10.dp)) {
        Column(
            Modifier.fillMaxWidth().clip(RoundedCornerShape(26.dp)).background(T.surface).border(1.dp, T.outline, RoundedCornerShape(26.dp))
                .padding(start = 16.dp, end = 8.dp, top = 12.dp, bottom = 8.dp),
        ) {
            Box(Modifier.fillMaxWidth().heightIn(min = 24.dp, max = 160.dp)) {
                if (text.isEmpty()) Text("给 Claude 发消息", style = MaterialTheme.typography.bodyLarge.copy(color = T.faint))
                BasicTextField(
                    text, { text = it }, Modifier.fillMaxWidth(),
                    textStyle = MaterialTheme.typography.bodyLarge.copy(color = T.text), cursorBrush = SolidColor(T.accent),
                )
            }
            Spacer(Modifier.height(8.dp))
            Row(verticalAlignment = Alignment.CenterVertically) {
                Box {
                    val bypass = mode == "bypassPermissions"
                    Pill(
                        MODES.firstOrNull { it.first == mode }?.second ?: mode, tone = if (bypass) Tone.Warn else null, onClick = { modeMenu = true },
                        trailing = { Icon(Icons.Rounded.KeyboardArrowDown, null, Modifier.size(14.dp), tint = T.muted) },
                    )
                    DropdownMenu(modeMenu, { modeMenu = false }, Modifier.background(T.surface)) {
                        MODES.forEach { (v, label, desc) ->
                            DropdownMenuItem(
                                text = { Column { Text(label, style = MaterialTheme.typography.titleSmall); Text(desc, style = MaterialTheme.typography.bodySmall) } },
                                trailingIcon = { if (v == mode) Icon(Icons.Rounded.Check, null, tint = T.accent) },
                                onClick = { modeMenu = false; onMode(v) },
                            )
                        }
                    }
                }
                Spacer(Modifier.width(6.dp))
                Box {
                    Pill(
                        prettyModel(model), onClick = { scope.launch { models = loadModels() } },
                        trailing = { Icon(Icons.Rounded.KeyboardArrowDown, null, Modifier.size(14.dp), tint = T.muted) },
                    )
                    DropdownMenu(models != null, { models = null }, Modifier.background(T.surface)) {
                        models?.forEach { (v, label) ->
                            DropdownMenuItem({ Text(label, style = MaterialTheme.typography.titleSmall) }, onClick = { models = null; onModel(v) }, trailingIcon = { if (v == model) Icon(Icons.Rounded.Check, null, tint = T.accent) })
                        }
                    }
                }
                Spacer(Modifier.weight(1f))
                val canSend = text.isNotBlank() && enabled
                val showStop = busy && text.isBlank()
                Box(
                    Modifier.size(38.dp).clip(CircleShape)
                        .background(if (showStop) T.text else if (canSend) T.accent else T.surfaceAlt)
                        .clickable(enabled = showStop || canSend) { if (showStop) onStop() else { onSend(text.trim()); text = "" } },
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(
                        if (showStop) Icons.Rounded.Stop else Icons.Rounded.ArrowUpward, if (showStop) "停止" else "发送",
                        tint = if (showStop) T.bg else if (canSend) T.onAccent else T.faint, modifier = Modifier.size(20.dp),
                    )
                }
            }
        }
    }
}

private fun sendMeta(i: ChatItemEntity): Pair<String, Tone>? = when (i.sendState) {
    "QUEUED" -> "等待发送" to Tone.Idle
    "SENDING" -> "发送中" to Tone.Busy
    "DELIVERED" -> "已送达 · 排队中" to Tone.Idle
    "CANCELLING" -> "撤回中" to Tone.Busy
    "PROCESSING" -> null
    "DONE" -> when (i.note) {
        null -> null
        "interrupted" -> "已停止" to Tone.Idle
        "errored" -> "执行出错" to Tone.Error
        "budget_exceeded" -> "超出费用上限，已停止" to Tone.Error
        "session_crashed" -> "会话崩溃" to Tone.Error
        "agent_restarted" -> "Mac 端重启，已中断" to Tone.Error
        else -> i.note to Tone.Idle
    }
    "REJECTED" -> "未执行：" + when (i.note) {
        "daily_budget_exceeded" -> "今日费用已达上限"
        "settings_pending" -> "等待确认设置文件"
        "session_failed" -> "会话出错"
        "too_many_active" -> "同时活跃的会话太多"
        else -> i.note ?: ""
    } to Tone.Error
    "FAILED" -> "发送失败" to Tone.Error
    "CANCELLED", "WITHDRAWN" -> "已撤回" to Tone.Idle
    else -> null
}

@Composable
private fun ChatItem(vm: V2ViewModel, i: ChatItemEntity) {
    when (i.kind) {
        "user" -> {
            val withdrawn = i.sendState == "CANCELLED" || i.sendState == "WITHDRAWN"
            Column(Modifier.fillMaxWidth().padding(top = 14.dp, bottom = 6.dp), horizontalAlignment = Alignment.End) {
                Text(
                    i.text,
                    style = MaterialTheme.typography.bodyLarge.copy(color = if (withdrawn) T.faint else T.text),
                    modifier = Modifier.widthIn(max = 300.dp)
                        .clip(RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp, bottomStart = 20.dp, bottomEnd = 6.dp))
                        .background(T.userBubble).padding(horizontal = 14.dp, vertical = 10.dp),
                )
                sendMeta(i)?.let { (label, tone) ->
                    Row(Modifier.padding(top = 4.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                        Text(label, style = MaterialTheme.typography.labelSmall.copy(color = if (tone == Tone.Error) T.danger else T.faint))
                        i.cid?.let { cid ->
                            when (i.sendState) {
                                "FAILED" -> Text("重试", style = MaterialTheme.typography.labelSmall.copy(color = T.accent), modifier = Modifier.padding(start = 10.dp).clickable { vm.retry(cid) })
                                "QUEUED", "DELIVERED" -> Text("撤回", style = MaterialTheme.typography.labelSmall.copy(color = T.accent), modifier = Modifier.padding(start = 10.dp).clickable { vm.cancel(cid) })
                            }
                        }
                    }
                }
            }
        }
        "text" -> MarkdownText(
            markdown = i.text, modifier = Modifier.fillMaxWidth().padding(vertical = 6.dp),
            style = MaterialTheme.typography.bodyLarge.copy(color = T.text), linkColor = T.accent, isTextSelectable = true,
            linkifyMask = 0, // 不自动把 README.md 这类文件名识别成网址；Markdown 里显式写的链接照常可点
        )
        "tool" -> ToolRow(i)
        "image" -> Row(
            Modifier.padding(vertical = 4.dp).clip(RoundedCornerShape(12.dp)).background(T.surfaceAlt).padding(horizontal = 12.dp, vertical = 8.dp),
        ) { Text("图片", style = MaterialTheme.typography.labelMedium) }
        "system" -> Row(
            Modifier.fillMaxWidth().padding(vertical = 8.dp).clip(RoundedCornerShape(12.dp)).background(T.dangerSoft).padding(12.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(Icons.Rounded.ErrorOutline, null, tint = T.danger, modifier = Modifier.size(16.dp))
            Spacer(Modifier.width(8.dp))
            Text(i.text, style = MaterialTheme.typography.bodySmall.copy(color = T.danger))
        }
    }
}

@Composable
private fun ToolRow(i: ChatItemEntity) {
    val j = remember(i.json) { JSONObject(i.json ?: "{}") }
    val name = j.optString("name")
    val err = j.optBoolean("isError")
    var open by remember { mutableStateOf(false) }
    Column(
        Modifier.fillMaxWidth().padding(vertical = 4.dp).clip(RoundedCornerShape(14.dp)).background(T.surface)
            .border(1.dp, T.outline, RoundedCornerShape(14.dp)).clickable { open = !open }.animateContentSize(),
    ) {
        Row(Modifier.padding(horizontal = 12.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
            Icon(toolIcon(name), null, tint = T.muted, modifier = Modifier.size(16.dp))
            Spacer(Modifier.width(10.dp))
            Text(name, style = MaterialTheme.typography.titleSmall)
            Spacer(Modifier.width(8.dp))
            Text(toolSummary(name, j.opt("input")), fontFamily = Mono, fontSize = 12.sp, color = T.muted, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
            Spacer(Modifier.width(8.dp))
            when {
                !i.isFinal -> CircularProgressIndicator(Modifier.size(14.dp), strokeWidth = 1.5.dp, color = T.accent)
                err -> Icon(Icons.Rounded.Close, "失败", tint = T.danger, modifier = Modifier.size(16.dp))
                else -> Icon(Icons.Rounded.Check, "完成", tint = T.success, modifier = Modifier.size(16.dp))
            }
            Icon(if (open) Icons.Rounded.ExpandLess else Icons.Rounded.ExpandMore, null, tint = T.faint, modifier = Modifier.size(18.dp))
        }
        if (open) Column(Modifier.padding(start = 12.dp, end = 12.dp, bottom = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            val input = j.opt("input")
            CodeBlock(if (input is JSONObject) input.toString(2) else input?.toString().orEmpty(), maxHeight = 220.dp)
            if (j.has("summary")) {
                Text(if (err) "错误输出" else "结果", style = MaterialTheme.typography.labelMedium)
                CodeBlock(j.optString("summary"), maxHeight = 220.dp, danger = err)
            }
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun PermissionCard(vm: V2ViewModel, r: RequestEntity) {
    val j = remember(r.json) { JSONObject(r.json) }
    val tool = j.optString("toolName")
    val input = j.opt("input")
    val text = if (input is JSONObject) input.toString(2) else input.toString()
    val suggestions = j.optJSONArray("suggestions") ?: JSONArray()
    val denyOnly = j.optBoolean("denyOnly")
    var denying by remember { mutableStateOf(false) }
    var denyMsg by remember { mutableStateOf("") }
    var broad by remember { mutableStateOf<Int?>(null) }
    val invisible = remember(text) { Invisible.count(text) }
    val buttons = remember { BringIntoViewRequester() }
    LaunchedEffect(denying) { if (denying) { delay(250); buttons.bringIntoView() } }
    SectionCard(Modifier.padding(vertical = 10.dp), border = T.accent.copy(alpha = 0.55f)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            IconTile(Icons.Rounded.Shield, size = 34.dp)
            Spacer(Modifier.width(12.dp))
            Column(Modifier.weight(1f)) {
                Text("需要你的确认", style = MaterialTheme.typography.titleMedium)
                Text("Claude 想使用 $tool", style = MaterialTheme.typography.bodySmall)
            }
            Icon(toolIcon(tool), null, tint = T.muted, modifier = Modifier.size(18.dp))
        }
        if (invisible > 0) Row(
            Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(T.dangerSoft).padding(10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(Icons.Rounded.Warning, null, tint = T.danger, modifier = Modifier.size(16.dp))
            Spacer(Modifier.width(8.dp))
            Text("包含 $invisible 个不可见或易混淆字符，已用红色标出。请仔细核对。", style = MaterialTheme.typography.bodySmall.copy(color = T.danger))
        }
        CodeBlock(text, highlightInvisible = true)
        (input as? JSONObject)?.optString("description")?.takeIf { it.isNotEmpty() }?.let {
            Text("Claude 的说明（未验证）：$it", style = MaterialTheme.typography.bodySmall)
        }
        if (denyOnly) Text("内容超过 64 KB，无法完整显示，只能拒绝。", style = MaterialTheme.typography.bodySmall.copy(color = T.danger))
        AnimatedVisibility(denying) {
            AppTextField(denyMsg, { denyMsg = it }, "告诉 Claude 为什么拒绝（可选）")
        }
        Row(Modifier.bringIntoViewRequester(buttons), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            if (denying) {
                SecondaryButton("取消", { denying = false }, Modifier.weight(1f))
                PrimaryButton("拒绝", { vm.answerPermission(r, "deny", message = denyMsg.ifBlank { null }) }, Modifier.weight(1f), danger = true)
            } else {
                SecondaryButton("拒绝", { denying = true }, Modifier.weight(1f))
                if (!denyOnly) PrimaryButton("允许", { vm.answerPermission(r, "allow") }, Modifier.weight(1f))
            }
        }
        if (!denyOnly && !denying && suggestions.length() > 0) {
            HorizontalDivider(color = T.outline)
            for (k in 0 until suggestions.length()) {
                val s = suggestions.getJSONObject(k)
                val rules = s.optJSONArray("rules")?.let { a -> (0 until a.length()).map { a.getString(it) } } ?: emptyList()
                Row(
                    Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).clickable { if (s.optBoolean("scoped")) vm.answerPermission(r, "allow_always", k) else broad = k }.padding(vertical = 6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text("总是允许", style = MaterialTheme.typography.labelMedium.copy(color = T.accent))
                    Spacer(Modifier.width(8.dp))
                    Text(rules.joinToString(), fontFamily = Mono, fontSize = 12.sp, color = T.muted, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
        }
    }
    broad?.let { k ->
        ConfirmDialog(
            "让整个工具免审批？", "这条规则不限定参数，之后 $tool 的所有调用都不再询问你。", "确认", danger = true,
            onConfirm = { broad = null; vm.answerPermission(r, "allow_always", k, confirmBroad = true) }, onDismiss = { broad = null },
        )
    }
}

/** 提问卡片：单选或多选 + "其他"自由输入（7.3） */
@Composable
private fun QuestionCard(vm: V2ViewModel, r: RequestEntity) {
    val qs = remember(r.json) { JSONObject(r.json).optJSONArray("questions") ?: JSONArray() }
    val chosen = remember { mutableStateMapOf<String, Set<String>>() }
    val other = remember { mutableStateMapOf<String, String>() }
    SectionCard(Modifier.padding(vertical = 10.dp), border = T.accent.copy(alpha = 0.55f)) {
        Text("Claude 有问题想问你", style = MaterialTheme.typography.titleMedium)
        for (i in 0 until qs.length()) {
            val q = qs.getJSONObject(i)
            val question = q.optString("question")
            val multi = q.optBoolean("multiSelect")
            Text(question, style = MaterialTheme.typography.bodyLarge)
            if (multi) Text("可多选", style = MaterialTheme.typography.labelSmall)
            val opts = q.optJSONArray("options") ?: JSONArray()
            for (k in 0 until opts.length()) {
                val o = opts.getJSONObject(k)
                val label = o.optString("label")
                val sel = label in chosen[question].orEmpty()
                Column(
                    Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(if (sel) T.accentSoft else T.surfaceAlt)
                        .border(1.dp, if (sel) T.accent else T.outline, RoundedCornerShape(14.dp))
                        .clickable {
                            val cur = chosen[question].orEmpty()
                            chosen[question] = if (multi) (if (label in cur) cur - label else cur + label) else setOf(label)
                        }.padding(horizontal = 14.dp, vertical = 10.dp),
                ) {
                    Text(label, style = MaterialTheme.typography.titleSmall)
                    o.optString("description").takeIf { it.isNotEmpty() }?.let { Text(it, style = MaterialTheme.typography.bodySmall) }
                }
            }
            AppTextField(other[question] ?: "", { other[question] = it }, "其他（自己写）")
        }
        PrimaryButton("提交回答", {
            val answers = JSONObject()
            for (i in 0 until qs.length()) {
                val question = qs.getJSONObject(i).optString("question")
                val parts = chosen[question].orEmpty().toMutableList()
                other[question]?.takeIf { it.isNotBlank() }?.let { parts.add(it) }
                answers.put(question, parts.joinToString(", "))
            }
            vm.answerQuestion(r, answers)
        }, Modifier.fillMaxWidth())
    }
}

// ============================ 设置文件确认 ============================

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun SettingsReviewSheet(vm: V2ViewModel, review: SettingsReviewEntity) {
    val j = remember(review.json) { JSONObject(review.json) }
    val files = j.optJSONArray("files") ?: JSONArray()
    val accept = remember(review.reviewId) { mutableStateMapOf<String, Boolean>() }
    ModalBottomSheet(
        onDismissRequest = {}, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true, confirmValueChange = { false }),
        containerColor = T.bg, dragHandle = null,
    ) {
        Column(Modifier.fillMaxWidth().navigationBarsPadding()) {
            Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()).padding(20.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
                IconTile(Icons.Rounded.Shield, size = 44.dp)
                Text("这个项目带有设置文件", style = MaterialTheme.typography.headlineSmall)
                Text(
                    "${shortPath(j.optString("cwd"))} 里的设置可以让 Claude 自动执行命令（hooks）或跳过审批。只信任你认识的内容；不信任的文件不会加载，会话照常进行。",
                    style = MaterialTheme.typography.bodyMedium.copy(color = T.muted),
                )
                for (i in 0 until files.length()) {
                    val f = files.getJSONObject(i)
                    val p = f.getString("path")
                    val on = accept[p] == true
                    SectionCard(border = if (on) T.accent.copy(alpha = 0.6f) else T.outline) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Column(Modifier.weight(1f)) {
                                Text(p.substringAfterLast('/'), style = MaterialTheme.typography.titleMedium)
                                Text("${f.optString("source")} · ${shortPath(p.substringBeforeLast('/'))}", style = MaterialTheme.typography.bodySmall, maxLines = 2)
                            }
                            Switch(on, { accept[p] = it }, colors = SwitchDefaults.colors(checkedTrackColor = T.accent, checkedThumbColor = T.onAccent, uncheckedTrackColor = T.surfaceAlt, uncheckedBorderColor = T.outline))
                        }
                        f.optString("parseError").takeIf { it.isNotEmpty() }?.let { Text("格式错误：$it", style = MaterialTheme.typography.bodySmall.copy(color = T.danger)) }
                        f.optJSONArray("hooks")?.takeIf { it.length() > 0 }?.let { hooks ->
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Icon(Icons.Rounded.Warning, null, tint = T.danger, modifier = Modifier.size(16.dp))
                                Spacer(Modifier.width(6.dp))
                                Text("Hooks · 会自动执行的命令", style = MaterialTheme.typography.titleSmall.copy(color = T.danger))
                            }
                            for (k in 0 until hooks.length()) {
                                val h = hooks.getJSONObject(k)
                                Text("${h.optString("event")}${h.optString("matcher").let { if (it.isEmpty()) "" else " · $it" }}", style = MaterialTheme.typography.labelMedium)
                                CodeBlock(h.optString("command"), highlightInvisible = true, danger = true, maxHeight = 160.dp)
                            }
                        }
                        RuleList("自动放行", f.optJSONArray("allow"), T.warning)
                        RuleList("需要询问", f.optJSONArray("ask"), null)
                        RuleList("禁止", f.optJSONArray("deny"), null)
                        f.optJSONArray("mcpServers")?.takeIf { it.length() > 0 }?.let { s ->
                            RuleList("MCP 服务器（会启动外部程序）", JSONArray((0 until s.length()).map { k -> s.getJSONObject(k).let { "${it.optString("name")}: ${it.optString("command").ifEmpty { it.optString("url") }}" } }), T.warning)
                        }
                        RuleList("插件", f.optJSONArray("plugins"), null)
                        RuleList("其他设置", f.optJSONArray("other"), null)
                    }
                }
            }
            Row(Modifier.fillMaxWidth().background(T.bg).padding(16.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                val n = accept.values.count { it }
                PrimaryButton(if (n == 0) "都不信任，继续" else "信任 $n 个文件，继续", { vm.decideSettings(review, accept.toMap()) }, Modifier.fillMaxWidth())
            }
        }
    }
}

@Composable
private fun RuleList(title: String, a: JSONArray?, accent: androidx.compose.ui.graphics.Color?) {
    if (a == null || a.length() == 0) return
    Text(title, style = MaterialTheme.typography.titleSmall.copy(color = accent ?: T.text))
    Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(T.code).padding(10.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        for (k in 0 until a.length()) Text(a.get(k).toString(), fontFamily = Mono, fontSize = 12.sp, color = T.text)
    }
}

// ============================ 设置页 ============================

@Composable
private fun SettingsScreen(vm: V2ViewModel, onBack: () -> Unit, onLogout: () -> Unit) {
    val conn by vm.connection.collectAsState()
    var info by remember { mutableStateOf<JSONObject?>(null) }
    var confirmUnpair by remember { mutableStateOf(false) }
    var editLimit by remember { mutableStateOf(false) }
    var limit by remember { mutableStateOf("") }
    var showDeny by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    BackHandler(onBack = onBack)
    LaunchedEffect(conn.state) { if (conn.state == ConnState.CONNECTED) info = vm.settingsInfo() }

    Column(Modifier.fillMaxSize().background(T.bg).statusBarsPadding()) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 4.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
            IconButton(onBack) { Icon(Icons.AutoMirrored.Rounded.ArrowBack, "返回", tint = T.text) }
            Text("设置", style = MaterialTheme.typography.titleLarge)
        }
        Column(Modifier.verticalScroll(rememberScrollState()).navigationBarsPadding().padding(horizontal = 16.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            (info?.opt("alert") as? JSONObject)?.let {
                Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(T.dangerSoft).padding(14.dp)) {
                    Icon(Icons.Rounded.Warning, null, tint = T.danger, modifier = Modifier.size(18.dp))
                    Spacer(Modifier.width(10.dp))
                    Text(it.optString("message", it.toString()), style = MaterialTheme.typography.bodyMedium.copy(color = T.danger))
                }
            }

            SectionLabel("连接")
            SectionCard(padding = PaddingValues(0.dp), spacing = 0.dp) {
                ListRow("Mac", connLabel(conn.state, conn.detail), leading = { IconTile(Icons.Rounded.Home, size = 36.dp) }, trailing = { StatusDot(connTone(conn.state, conn.detail)) })
                HorizontalDivider(color = T.outline, modifier = Modifier.padding(start = 66.dp))
                ListRow("本机指纹", vm.fingerprint, leading = { IconTile(Icons.Rounded.Lock, size = 36.dp) })
            }

            SectionLabel("今日费用")
            SectionCard {
                val cost = info?.optDouble("dayCostUsd") ?: 0.0
                val lim = info?.optDouble("dayLimitUsd") ?: 0.0
                Row(verticalAlignment = Alignment.Bottom) {
                    Text("$%.2f".format(cost), style = MaterialTheme.typography.headlineLarge)
                    Spacer(Modifier.width(8.dp))
                    Text("/ $%.2f 上限".format(lim), style = MaterialTheme.typography.bodyMedium.copy(color = T.muted), modifier = Modifier.padding(bottom = 5.dp))
                    Spacer(Modifier.weight(1f))
                    TextButton({ editLimit = !editLimit; limit = "%.2f".format(lim) }) { Text(if (editLimit) "收起" else "调整", color = T.accent) }
                }
                val frac = if (lim > 0) (cost / lim).toFloat().coerceIn(0f, 1f) else 0f
                LinearProgressIndicator(
                    progress = { frac }, modifier = Modifier.fillMaxWidth().height(8.dp).clip(CircleShape),
                    color = if (frac > 0.85f) T.danger else T.accent, trackColor = T.surfaceAlt,
                )
                Text("按 Mac 本地时间计算，次日 0 点清零。", style = MaterialTheme.typography.bodySmall)
                AnimatedVisibility(editLimit) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        AppTextField(limit, { limit = it }, "今日上限（美元）", Modifier.weight(1f))
                        PrimaryButton("保存", {
                            limit.toDoubleOrNull()?.let { v ->
                                vm.overrideBudget(v)
                                editLimit = false
                                scope.launch { kotlinx.coroutines.delay(500); info = vm.settingsInfo() }
                            }
                        }, Modifier.width(96.dp))
                    }
                }
            }

            val allow = info?.optJSONArray("effectiveAllow")
            if (allow != null && allow.length() > 0) {
                SectionLabel("「总是允许」的规则")
                SectionCard {
                    for (k in 0 until allow.length()) {
                        val o = allow.getJSONObject(k)
                        Column {
                            Text(o.optString("rule"), fontFamily = Mono, fontSize = 13.sp, color = T.text)
                            Text(shortPath(o.optString("cwd")), style = MaterialTheme.typography.bodySmall)
                        }
                    }
                }
            }

            info?.optJSONArray("denyList")?.let { deny ->
                SectionLabel("受保护的路径")
                SectionCard(padding = PaddingValues(0.dp), spacing = 0.dp) {
                    ListRow("Claude 无法访问 ${deny.length()} 处", "密钥、凭证、浏览器数据、聊天记录等", leading = { IconTile(Icons.Rounded.Shield, size = 36.dp) },
                        trailing = { Icon(if (showDeny) Icons.Rounded.ExpandLess else Icons.Rounded.ExpandMore, null, tint = T.faint) }, onClick = { showDeny = !showDeny })
                    AnimatedVisibility(showDeny) {
                        Column(Modifier.padding(start = 16.dp, end = 16.dp, bottom = 14.dp), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                            for (k in 0 until deny.length()) Text(deny.getString(k), fontFamily = Mono, fontSize = 12.sp, color = T.muted)
                        }
                    }
                }
            }

            SectionLabel("账号")
            SectionCard(padding = PaddingValues(0.dp), spacing = 0.dp) {
                ListRow("解除与 Mac 的配对", "之后需要重新扫码", leading = { IconTile(Icons.Rounded.LinkOff, tint = T.danger, bg = T.dangerSoft, size = 36.dp) }, onClick = { confirmUnpair = true })
                HorizontalDivider(color = T.outline, modifier = Modifier.padding(start = 66.dp))
                ListRow("退出登录", "清除本机保存的中继账号", leading = { IconTile(Icons.AutoMirrored.Rounded.Logout, tint = T.muted, bg = T.surfaceAlt, size = 36.dp) }, onClick = onLogout)
            }
            Spacer(Modifier.height(24.dp))
        }
    }
    if (confirmUnpair) ConfirmDialog(
        "解除配对？", "本机将不再信任这台 Mac，Mac 也会删除本机。之后需要在 Mac 上重新运行 pair 并扫码。", "解除配对", danger = true,
        onConfirm = { confirmUnpair = false; vm.unpair() }, onDismiss = { confirmUnpair = false },
    )
}
