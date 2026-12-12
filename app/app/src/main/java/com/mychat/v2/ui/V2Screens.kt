package com.mychat.v2.ui

import android.content.ClipboardManager
import android.content.Context
import android.graphics.BitmapFactory
import androidx.activity.result.PickVisualMediaRequest
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.material.icons.rounded.Image
import androidx.compose.material.icons.rounded.CreateNewFolder
import androidx.compose.material.icons.rounded.PhotoCamera
import androidx.compose.material.icons.rounded.PhotoLibrary
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.unit.Dp
import com.mychat.v2.media.Images
import android.content.pm.PackageManager
import android.os.Build
import androidx.activity.compose.BackHandler
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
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
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.Logout
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.ArrowUpward
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.ChevronRight
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.ContentPaste
import androidx.compose.material.icons.rounded.ExpandLess
import androidx.compose.material.icons.rounded.ExpandMore
import androidx.compose.material.icons.rounded.Folder
import androidx.compose.material.icons.rounded.History
import androidx.compose.material.icons.rounded.KeyboardArrowDown
import androidx.compose.material.icons.rounded.Laptop
import androidx.compose.material.icons.rounded.LinkOff
import androidx.compose.material.icons.rounded.Lock
import androidx.compose.material.icons.rounded.QrCodeScanner
import androidx.compose.material.icons.rounded.QuestionAnswer
import androidx.compose.material.icons.rounded.Settings
import androidx.compose.material.icons.outlined.Settings as OutlinedSettings
import androidx.compose.material.icons.rounded.CheckCircle
import androidx.compose.material.icons.rounded.ErrorOutline
import androidx.compose.material.icons.rounded.Shield
import androidx.compose.material.icons.rounded.Stop
import androidx.compose.material.icons.rounded.Warning
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExtendedFloatingActionButton
import androidx.compose.material3.FloatingActionButtonDefaults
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
import androidx.compose.runtime.derivedStateOf
import androidx.compose.foundation.interaction.collectIsDraggedAsState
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
import com.mychat.v2.data.SessionEntity
import androidx.compose.material.icons.rounded.DeleteOutline
import androidx.compose.ui.unit.DpOffset
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.foundation.combinedClickable
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.ui.draw.shadow
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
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
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

/**
 * v2 界面（设计文档 7.3）：登录 → 扫码配对 → 会话列表 → 聊天；审批、提问、设置确认、设置页。
 * 视觉规范见 V2Theme（字号 / 颜色 / 间距 Gap）与 V2Components。
 */
@Composable
fun V2App(vm: V2ViewModel) {
    val ctx = LocalContext.current
    val appearance by remember { Appearance.flow(ctx) }.collectAsState()
    val dark = when (appearance) {
        Appearance.Light -> false
        Appearance.Dark -> true
        Appearance.System -> isSystemInDarkTheme()
    }
    val textSize by remember { TextSize.flow(ctx) }.collectAsState()
    V2Theme(dark = dark) {
        CompositionLocalProvider(LocalTextScale provides textSize.scale) {
            Box(Modifier.fillMaxSize().background(T.bg)) { V2Root(vm) }
        }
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

    // 从通知点进来：直接打开那个会话
    val openReq by vm.openRequest.collectAsState()
    LaunchedEffect(openReq, route) {
        val target = openReq ?: return@LaunchedEffect
        if (route == "sessions" || route == "chat" || route == "settings") {
            vm.openSession(target)
            screen = "chat"
            vm.openRequest.value = null
        }
    }
    // 正在看的会话：回复完成时不再为它弹通知，回到前台时清掉它的通知
    LaunchedEffect(route, sid) { vm.setViewing(if (route == "chat") sid else null) }

    // Android 13+：进入会话列表后请求一次通知权限；拒绝也不影响其他功能（FT-27）
    val ctx = LocalContext.current
    var askedNotif by rememberSaveable { mutableStateOf(false) }
    val notifPerm = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { }
    LaunchedEffect(route) {
        if (route == "sessions" && !askedNotif && Build.VERSION.SDK_INT >= 33 &&
            ctx.checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            askedNotif = true
            notifPerm.launch(android.Manifest.permission.POST_NOTIFICATIONS)
        }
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
            onDismissRequest = { vm.toast.value = null }, containerColor = T.surface, shape = RoundedCornerShape(24.dp),
            confirmButton = { TextButton({ vm.toast.value = null }) { Text("好", color = T.accent, fontWeight = FontWeight.SemiBold) } },
            text = { Text(it, style = MaterialTheme.typography.bodyMedium) },
        )
    }
}

@Composable
private fun CenterMessage(icon: ImageVector, title: String, body: String, modifier: Modifier = Modifier) {
    Column(modifier.fillMaxSize().padding(horizontal = 40.dp), verticalArrangement = Arrangement.Center, horizontalAlignment = Alignment.CenterHorizontally) {
        IconTile(icon, size = 56.dp)
        Spacer(Modifier.height(Gap.xl))
        Text(title, style = MaterialTheme.typography.headlineSmall, textAlign = TextAlign.Center)
        Spacer(Modifier.height(Gap.s))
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

/** org.json 会把 / 转义成 \/，给人看时还原 */
private fun prettyJson(v: Any?): String = when (v) {
    is JSONObject -> v.toString(2).replace("\\/", "/")
    is JSONArray -> v.toString(2).replace("\\/", "/")
    null -> ""
    else -> v.toString()
}

// ============================ 登录 ============================

@Composable
private fun LoginScreen(conn: V2Repository.Conn, onLogin: (String, String) -> Unit) {
    var u by remember { mutableStateOf("") }
    var p by remember { mutableStateOf("") }
    val canSubmit = u.isNotBlank() && p.isNotEmpty()
    Column(
        Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding().imePadding().verticalScroll(rememberScrollState()).padding(horizontal = Gap.xxl),
    ) {
        Spacer(Modifier.height(56.dp))
        BrandMark(52.dp)
        Spacer(Modifier.height(Gap.xxl))
        Text("欢迎使用 MyChat", style = MaterialTheme.typography.displaySmall)
        Spacer(Modifier.height(Gap.s))
        Text("在手机上和你 Mac 里的 Claude 对话。消息端到端加密，中继服务器看不到内容。", style = MaterialTheme.typography.bodyMedium.copy(color = T.muted))
        Spacer(Modifier.height(Gap.xxxl))
        AnimatedVisibility(conn.state == ConnState.AUTH_FAILED) {
            Notice("登录失败：${conn.detail ?: "账号或密码错误"}", Modifier.padding(bottom = Gap.l))
        }
        AppTextField(u, { u = it }, "中继账号", placeholder = "输入账号", imeAction = ImeAction.Next)
        Spacer(Modifier.height(Gap.l))
        AppTextField(p, { p = it }, "密码", placeholder = "输入密码", password = true, imeAction = ImeAction.Done, onIme = { if (canSubmit) onLogin(u.trim(), p) })
        Spacer(Modifier.height(Gap.s))
        Text("中继地址会在扫码配对时自动获得", style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(start = 2.dp))
        Spacer(Modifier.height(Gap.xxl))
        PrimaryButton("继续", { onLogin(u.trim(), p) }, Modifier.fillMaxWidth(), enabled = canSubmit)
        Spacer(Modifier.height(Gap.xxxl))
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
        Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding().imePadding().verticalScroll(rememberScrollState()).padding(horizontal = Gap.xxl),
    ) {
        Spacer(Modifier.height(Gap.xxxl))
        IconTile(Icons.Rounded.Laptop, size = 48.dp)
        Spacer(Modifier.height(Gap.xl))
        Text("连接你的 Mac", style = MaterialTheme.typography.displaySmall)
        Spacer(Modifier.height(Gap.s))
        Text("只需要做一次。之后每次连接都会自动校验 Mac 的身份。", style = MaterialTheme.typography.bodyMedium.copy(color = T.muted))
        Spacer(Modifier.height(Gap.xxl))

        SectionCard(spacing = Gap.l) {
            Step(1, "在 Mac 终端运行配对命令") { CommandLine("node agent/v2/main.js pair") }
            Step(2, "扫描终端里出现的二维码")
            Step(3, "核对终端显示的手机指纹与下方一致，然后输入 y")
        }
        Spacer(Modifier.height(Gap.m))

        SectionCard(border = T.accent.copy(alpha = 0.35f), spacing = Gap.m) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Rounded.Lock, null, tint = T.accent, modifier = Modifier.size(14.dp))
                Spacer(Modifier.width(6.dp))
                Text("本机指纹", style = MaterialTheme.typography.labelMedium)
            }
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                vm.fingerprint.split(" ").forEach { g ->
                    Text(
                        g, fontFamily = Mono, fontSize = 17.sp, fontWeight = FontWeight.SemiBold, color = T.text, textAlign = TextAlign.Center, maxLines = 1,
                        modifier = Modifier.weight(1f).clip(RoundedCornerShape(10.dp)).background(T.accentSoft).padding(vertical = 9.dp),
                    )
                }
            }
        }
        Spacer(Modifier.height(Gap.xxl))

        AnimatedVisibility(failure != null && !pairing) {
            Notice(failure ?: "", Modifier.padding(bottom = Gap.l))
        }
        if (pairing) {
            SectionCard {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp, color = T.accent)
                    Spacer(Modifier.width(Gap.m))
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
            Spacer(Modifier.height(Gap.xs))
            TextButton({ manual = !manual }, Modifier.align(Alignment.CenterHorizontally)) {
                Text(if (manual) "收起" else "无法扫码？手动输入配对内容", color = T.muted, style = MaterialTheme.typography.labelMedium)
            }
            AnimatedVisibility(manual) {
                Column(verticalArrangement = Arrangement.spacedBy(Gap.m), modifier = Modifier.padding(top = Gap.xs)) {
                    AppTextField(
                        paste, { paste = it }, "配对内容", placeholder = "终端里「配对内容：」后面的整段文字",
                        singleLine = false, mono = true, minLines = 3, keyboardType = KeyboardType.Uri,
                    )
                    Row(horizontalArrangement = Arrangement.spacedBy(Gap.s)) {
                        SecondaryButton("粘贴", {
                            val cm = ctx.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                            paste = cm.primaryClip?.getItemAt(0)?.text?.toString() ?: ""
                        }, Modifier.weight(1f), icon = Icons.Rounded.ContentPaste)
                        PrimaryButton("配对", { error = vm.pair(paste) }, Modifier.weight(1f), enabled = paste.isNotBlank())
                    }
                }
            }
        }
        Spacer(Modifier.height(Gap.xxxl))
    }
}

@Composable
private fun Step(n: Int, text: String, extra: (@Composable () -> Unit)? = null) {
    Row(verticalAlignment = Alignment.Top) {
        Box(Modifier.size(22.dp).clip(CircleShape).background(T.accentSoft), contentAlignment = Alignment.Center) {
            Text("$n", style = MaterialTheme.typography.labelMedium.copy(color = T.accent, fontWeight = FontWeight.SemiBold))
        }
        Spacer(Modifier.width(Gap.m))
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(Gap.s)) {
            Text(text, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(top = 1.dp))
            extra?.invoke()
        }
    }
}

// ============================ 会话列表 ============================

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun SessionsScreen(vm: V2ViewModel, onOpen: (String) -> Unit, onSettings: () -> Unit) {
    val sessions by vm.sessions.collectAsState()
    val conn by vm.connection.collectAsState()
    val statusMap by vm.status.collectAsState()
    var picking by remember { mutableStateOf(false) }
    var menuSid by remember { mutableStateOf<String?>(null) }
    var confirmDelete by remember { mutableStateOf<SessionEntity?>(null) }
    val haptic = LocalHapticFeedback.current
    LaunchedEffect(conn.state) { if (conn.state == ConnState.CONNECTED) vm.refreshSessions() }
    Scaffold(
        containerColor = T.bg,
        contentWindowInsets = WindowInsets(0),
        floatingActionButton = {
            AnimatedVisibility(conn.state == ConnState.CONNECTED, enter = fadeIn(), exit = fadeOut()) {
                ExtendedFloatingActionButton(
                    onClick = { picking = true }, containerColor = T.accent, contentColor = T.onAccent, shape = RoundedCornerShape(16.dp),
                    elevation = FloatingActionButtonDefaults.elevation(2.dp, 4.dp, 2.dp, 2.dp),
                    icon = { Icon(Icons.Rounded.Add, null, Modifier.size(20.dp)) }, text = { Text("新会话", style = MaterialTheme.typography.labelLarge) },
                    modifier = Modifier.navigationBarsPadding().padding(end = Gap.xs, bottom = Gap.xs),
                )
            }
        },
    ) { pad ->
        Column(Modifier.padding(pad).fillMaxSize().statusBarsPadding()) {
            Row(Modifier.fillMaxWidth().padding(start = Gap.page, end = Gap.xs, top = Gap.m), verticalAlignment = Alignment.CenterVertically) {
                Text("会话", style = MaterialTheme.typography.displaySmall, modifier = Modifier.weight(1f))
                IconButton(onSettings) { Icon(Icons.Outlined.OutlinedSettings, "设置", tint = T.accent, modifier = Modifier.size(24.dp)) }
            }
            Row(Modifier.padding(start = Gap.page, end = Gap.page, top = Gap.xs, bottom = Gap.m), horizontalArrangement = Arrangement.spacedBy(Gap.s)) {
                Pill(if (conn.state == ConnState.CONNECTED) "Mac 已连接" else connLabel(conn.state, conn.detail), connTone(conn.state, conn.detail))
            }
            UpdateCard(vm, full = false, Modifier.padding(start = Gap.l, end = Gap.l, bottom = Gap.m))
            if (sessions.isEmpty()) {
                CenterMessage(Icons.Rounded.Folder, "还没有会话", "点右下角「新会话」，选一个项目目录，Claude 就会在那里工作。", Modifier.weight(1f).padding(bottom = 80.dp))
            } else {
                LazyColumn(
                    Modifier.weight(1f),
                    contentPadding = PaddingValues(start = Gap.l, end = Gap.l, top = Gap.xs, bottom = 112.dp),
                ) {
                    // iOS 分组列表：所有会话在一张灰底圆角卡片里，行间发丝分隔线
                    itemsIndexed(sessions, key = { _, it -> it.sid }) { idx, s ->
                        val st = statusMap[s.sid]
                        val busy = st?.optBoolean("busy") == true
                        val waiting = (st?.optInt("pendingApprovals") ?: 0) > 0
                        val top = if (idx == 0) 16.dp else 0.dp
                        val bottom = if (idx == sessions.lastIndex) 16.dp else 0.dp
                        Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(top, top, bottom, bottom)).background(T.surfaceAlt)) {
                        if (idx > 0) HorizontalDivider(Modifier.padding(start = 66.dp), thickness = 0.5.dp, color = T.outline)
                        Box {
                        Row(
                            Modifier.fillMaxWidth()
                                .combinedClickable(
                                    onClick = { onOpen(s.sid) },
                                    onLongClick = { haptic.performHapticFeedback(HapticFeedbackType.LongPress); menuSid = s.sid },
                                    onLongClickLabel = "更多操作",
                                )
                                .padding(horizontal = 14.dp, vertical = 12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            if (s.readOnly) IconTile(Icons.Rounded.History, tint = T.onAccent, bg = T.faint, size = 38.dp) else IconTile(Icons.Rounded.Folder, tint = T.onAccent, bg = T.accent, size = 38.dp)
                            Spacer(Modifier.width(Gap.m))
                            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                Text(s.title ?: s.cwd?.substringAfterLast('/')?.ifEmpty { "~" } ?: "会话", style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                Text(
                                    if (s.readOnly) "只读 · 旧版本的聊天记录" else listOfNotNull(shortPath(s.cwd), s.model?.let { prettyModel(it) }).joinToString(" · "),
                                    style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis,
                                )
                            }
                            Spacer(Modifier.width(Gap.s))
                            Column(horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(Gap.xs)) {
                                when {
                                    waiting -> Pill("待确认", Tone.Warn, warn = true)
                                    busy -> Pill("运行中", Tone.Busy)
                                    else -> Text(relativeTime(s.lastActiveAt), style = MaterialTheme.typography.labelSmall)
                                }
                            }
                            Spacer(Modifier.width(6.dp))
                            Icon(Icons.Rounded.ChevronRight, null, tint = T.faint, modifier = Modifier.size(18.dp))
                        }
                        // 长按菜单（iOS 上下文菜单式）
                        DropdownMenu(menuSid == s.sid, { menuSid = null }, Modifier.background(T.surface).widthIn(min = 200.dp), offset = DpOffset(Gap.l, 0.dp)) {
                            DropdownMenuItem(
                                { Text("删除会话", style = MaterialTheme.typography.titleSmall.copy(color = T.danger, fontWeight = FontWeight.Normal)) },
                                onClick = { menuSid = null; confirmDelete = s },
                                trailingIcon = { Icon(Icons.Rounded.DeleteOutline, null, tint = T.danger, modifier = Modifier.size(20.dp)) },
                            )
                        }
                        }
                        }
                    }
                }
            }
        }
    }
    confirmDelete?.let { s ->
        val name = s.title ?: s.cwd?.substringAfterLast('/')?.ifEmpty { "~" } ?: "会话"
        val busy = statusMap[s.sid]?.optBoolean("busy") == true
        ConfirmDialog(
            "删除「$name」？",
            if (s.readOnly) "这些旧版本的聊天记录只保存在本机，删除后无法恢复。"
            else (if (busy) "这个会话正在执行，删除会先停止它。" else "") + "手机上的聊天记录会被删除；Mac 上 Claude 自己的会话记录文件保留，项目文件不受影响。",
            "删除", danger = true,
            onConfirm = { confirmDelete = null; vm.deleteSession(s.sid, localOnly = s.readOnly) },
            onDismiss = { confirmDelete = null },
        )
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
    var newFolder by remember { mutableStateOf(false) }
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
    ModalBottomSheet(onDismiss, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true), containerColor = T.surface, shape = RoundedCornerShape(topStart = 24.dp, topEnd = 24.dp)) {
        Column(Modifier.fillMaxWidth().navigationBarsPadding()) {
            Text("选择项目目录", style = MaterialTheme.typography.headlineSmall, modifier = Modifier.padding(horizontal = Gap.xxl))
            Spacer(Modifier.height(Gap.xs))
            Row(Modifier.fillMaxWidth().padding(start = Gap.xxl, end = Gap.m), verticalAlignment = Alignment.CenterVertically) {
                Text("Claude 只能在这个目录里读写文件", style = MaterialTheme.typography.bodySmall, modifier = Modifier.weight(1f))
                // 新建文件夹（2026-12-12，2.1.11）：建在当前浏览的目录下，建好后自动进入
                TextButton({ newFolder = true }, enabled = shown != null && err == null) {
                    Icon(Icons.Rounded.CreateNewFolder, null, tint = T.accent, modifier = Modifier.size(18.dp))
                    Spacer(Modifier.width(4.dp))
                    Text("新建文件夹", color = T.accent, style = MaterialTheme.typography.labelLarge)
                }
            }
            Spacer(Modifier.height(Gap.xs))
            // 面包屑
            val crumbs = shortPath(shown, home).split('/').filter { it.isNotEmpty() }
            val crumbScroll = rememberScrollState()
            LaunchedEffect(crumbs.size) { crumbScroll.animateScrollTo(crumbScroll.maxValue) }
            Row(
                Modifier.fillMaxWidth().horizontalScroll(crumbScroll).padding(horizontal = 18.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                crumbs.forEachIndexed { i, c ->
                    if (i > 0) Icon(Icons.Rounded.ChevronRight, null, tint = T.faint, modifier = Modifier.size(16.dp))
                    val last = i == crumbs.lastIndex
                    Text(
                        if (c == "~") "主目录" else c,
                        style = MaterialTheme.typography.labelMedium.copy(color = if (last) T.text else T.muted, fontWeight = if (last) FontWeight.SemiBold else FontWeight.Medium),
                        modifier = Modifier.clip(RoundedCornerShape(8.dp)).background(if (last) T.surfaceAlt else Color.Transparent).clickable {
                            val target = crumbs.take(i + 1).joinToString("/")
                            path = if (target == "~") "~" else target
                        }.padding(horizontal = 8.dp, vertical = 5.dp),
                    )
                }
            }
            HorizontalDivider(color = T.outline, modifier = Modifier.padding(top = Gap.m))
            Box(Modifier.fillMaxWidth().heightIn(min = 240.dp, max = 420.dp)) {
                // 先取快照：切换目录时 entries 会被置空，LazyColumn 的内容 lambda 稍后才执行，不能再读可变状态（曾因此 NPE）
                val list = entries
                val error = err
                when {
                    list == null -> CircularProgressIndicator(Modifier.align(Alignment.Center).size(24.dp), strokeWidth = 2.dp, color = T.accent)
                    error != null -> Notice(error, Modifier.padding(Gap.l))
                    list.isEmpty() -> Text("没有子目录", style = MaterialTheme.typography.bodyMedium.copy(color = T.muted), modifier = Modifier.align(Alignment.Center))
                    else -> LazyColumn(contentPadding = PaddingValues(vertical = Gap.xs)) {
                        items(list) { name ->
                            ListRow(
                                name, leading = { IconTile(Icons.Rounded.Folder, size = 34.dp) },
                                trailing = { Icon(Icons.Rounded.ChevronRight, null, tint = T.faint, modifier = Modifier.size(20.dp)) },
                                onClick = { path = "$shown/$name" },
                            )
                        }
                    }
                }
            }
            Hairline()
            Row(Modifier.fillMaxWidth().padding(horizontal = Gap.l, vertical = Gap.m), horizontalArrangement = Arrangement.spacedBy(Gap.s)) {
                SecondaryButton("取消", onDismiss, Modifier.weight(1f))
                PrimaryButton("在这里开始", { if (shown == home) confirmHome = true else shown?.let(onPick) }, Modifier.weight(1.5f), enabled = shown != null && err == null)
            }
        }
    }
    if (newFolder) shown?.let { parent ->
        NewFolderDialog(vm, parent, onDismiss = { newFolder = false }, onCreated = { p -> newFolder = false; path = p })
    }
    if (confirmHome) ConfirmDialog(
        "在整个主目录工作？", "Claude 将可以读写主目录下的所有文件（受保护的目录除外）。建议选择具体的项目目录。",
        "仍然使用主目录", danger = true, onConfirm = { confirmHome = false; shown?.let(onPick) }, onDismiss = { confirmHome = false },
    )
}

/** 新建文件夹对话框：名字校验在 Agent 侧（pathguard.makeDir），这里只做空值和 "/" 的即时提示 */
@Composable
private fun NewFolderDialog(vm: V2ViewModel, parent: String, onDismiss: () -> Unit, onCreated: (String) -> Unit) {
    var name by remember { mutableStateOf("") }
    var err by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    // 弹出时直接聚焦输入框、弹出键盘
    val focus = remember { FocusRequester() }
    LaunchedEffect(Unit) { delay(150); runCatching { focus.requestFocus() } }
    val trimmed = name.trim()
    val localErr = when {
        trimmed.contains('/') -> "名字里不能有 /"
        trimmed == "." || trimmed == ".." -> "不能用这个名字"
        else -> null
    }
    fun submit() {
        if (trimmed.isEmpty() || localErr != null || busy) return
        busy = true
        err = null
        scope.launch {
            vm.createDir(parent, trimmed).onSuccess(onCreated).onFailure {
                err = when (it.message) {
                    "already_exists" -> "已经有同名的文件或文件夹"
                    "path_denied" -> "这个位置受保护，不能新建"
                    "invalid_request" -> "名字不合法"
                    else -> "新建失败：${it.message}"
                }
            }
            busy = false
        }
    }
    AlertDialog(
        onDismissRequest = onDismiss, containerColor = T.surface, shape = RoundedCornerShape(24.dp),
        title = { Text("新建文件夹", style = MaterialTheme.typography.headlineSmall) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(Gap.s)) {
                Text("建在 ${shortPath(parent)} 下", style = MaterialTheme.typography.bodySmall)
                AppTextField(name, { name = it; err = null }, "名称", placeholder = "例如 my-project", imeAction = ImeAction.Done, onIme = { submit() }, fieldModifier = Modifier.focusRequester(focus))
                (localErr ?: err)?.let { Text(it, style = MaterialTheme.typography.bodySmall.copy(color = T.danger)) }
            }
        },
        confirmButton = {
            TextButton({ submit() }, enabled = trimmed.isNotEmpty() && localErr == null && !busy) {
                Text(if (busy) "正在新建…" else "新建", color = T.accent, fontWeight = FontWeight.SemiBold)
            }
        },
        dismissButton = { TextButton(onDismiss) { Text("取消", color = T.accent, fontWeight = FontWeight.Medium) } },
    )
}

@Composable
private fun ConfirmDialog(title: String, body: String, confirm: String, danger: Boolean = false, onConfirm: () -> Unit, onDismiss: () -> Unit, extra: (@Composable () -> Unit)? = null) {
    AlertDialog(
        onDismissRequest = onDismiss, containerColor = T.surface, shape = RoundedCornerShape(24.dp),
        title = { Text(title, style = MaterialTheme.typography.headlineSmall) },
        text = { Column(verticalArrangement = Arrangement.spacedBy(Gap.m)) { Text(body, style = MaterialTheme.typography.bodyMedium.copy(color = T.muted)); extra?.invoke() } },
        confirmButton = { TextButton(onConfirm) { Text(confirm, color = if (danger) T.danger else T.accent, fontWeight = FontWeight.SemiBold) } },
        dismissButton = { TextButton(onDismiss) { Text("取消", color = T.accent, fontWeight = FontWeight.Medium) } },
    )
}

// ============================ 聊天 ============================

private val MODES = listOf(
    Triple("default", "逐个审批", "每次执行命令或修改文件前都问你"),
    Triple("acceptEdits", "自动接受编辑", "修改文件不再询问，执行命令仍要审批"),
    Triple("plan", "只做计划", "只读分析，给出方案，不动任何文件"),
    Triple("bypassPermissions", "全部放行", "不再询问；命令在沙盒里执行：受保护目录读写都被拒，只能写工作目录"),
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

/** 一页消息条数（与 openSession 的 limit 一致）；不足一页就没有更早的消息 */
private const val PAGE = 50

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
    // 同一条消息里相邻的图片合成一组显示
    val display = remember(items) {
        buildList<List<ChatItemEntity>> {
            for (it in items) {
                val last = lastOrNull()
                if (it.kind == "image" && last != null && last[0].kind == "image" && last[0].uuid == it.uuid) set(size - 1, last + it) else add(listOf(it))
            }
        }
    }
    val lastIsStreamingText = items.lastOrNull()?.let { it.kind == "text" && !it.isFinal } == true

    val attachments by vm.attachments.collectAsState()
    val modelInfo by vm.modelInfo.collectAsState()
    // 进入会话先拉一次模型清单：模型标签显示名字、选图时能提示当前模型不识图
    LaunchedEffect(conn.state == ConnState.CONNECTED) { if (conn.state == ConnState.CONNECTED && modelInfo.isEmpty()) vm.models() }
    val preparing by vm.preparing.collectAsState()
    val ctx = LocalContext.current
    val gallery = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia(Images.MAX_COUNT)) { vm.addImages(it) }
    var shot by remember { mutableStateOf<android.net.Uri?>(null) }
    val camera = rememberLauncherForActivityResult(ActivityResultContracts.TakePicture()) { ok -> shot?.let { if (ok) vm.addImages(listOf(it)) } }
    val takePhoto = {
        val dir = java.io.File(ctx.cacheDir, "camera").apply { mkdirs() }
        val uri = androidx.core.content.FileProvider.getUriForFile(ctx, ctx.packageName + ".files", java.io.File(dir, "shot-${System.currentTimeMillis()}.jpg"))
        shot = uri
        camera.launch(uri)
    }
    // 清单里有相机权限（扫码库带进来的）时，系统要求先授权才能调起拍照
    val cameraPerm = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) takePhoto() else vm.toast.value = "需要相机权限才能拍照"
    }
    val onAttach: (Boolean) -> Unit = { useCamera ->
        if (!useCamera) gallery.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
        else if (ctx.checkSelfPermission(android.Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) takePhoto()
        else cameraPerm.launch(android.Manifest.permission.CAMERA)
    }

    BackHandler(onBack = onBack)
    // 自动跟随到底部：只在用户本来就停在底部时跟随（往上翻看历史时不强行拉回）。
    // 流式增长用瞬时滚动——每个增量都启动一次滚动动画会互相打断，画面一顿一顿的；新消息 / 新卡片出现时才用动画。
    val atBottom by remember { derivedStateOf { !list.canScrollForward } }
    var follow by remember { mutableStateOf(true) }
    val dragging by list.interactionSource.collectIsDraggedAsState()
    // 不在底部时出现了新内容：右下角按钮显示「新消息」
    var unseen by remember { mutableStateOf(false) }
    // 自己发出消息时跳到底部看回复（不管之前停在哪里）
    var sentTick by remember { mutableIntStateOf(0) }
    LaunchedEffect(dragging, atBottom) {
        if (dragging) follow = atBottom else if (atBottom) follow = true
        if (atBottom) unseen = false
    }
    // 注意滚到「最后一项的底部」：scrollToItem(n - 1) 只对齐最后一项的顶部，长回复比屏幕高时会停在中间（2026-12-12 修复）
    // 新消息 / 新卡片：只在跟随时滚动（2.1.8）。~~原先无条件滚到底~~：往上翻看时来了新回复、或点「加载更早的消息」都会被拉到最下面
    LaunchedEffect(items.size, myRequests.size) {
        val n = list.layoutInfo.totalItemsCount
        if (n == 0) return@LaunchedEffect
        if (follow) { list.animateScrollToItem(n - 1); list.scrollToItem(n - 1, BOTTOM) } else unseen = true
    }
    LaunchedEffect(items.lastOrNull()?.text?.length) {
        val n = list.layoutInfo.totalItemsCount
        if (n > 0 && follow && !dragging) list.scrollToItem(n - 1, BOTTOM) else if (n > 0 && !follow) unseen = true
    }
    LaunchedEffect(sentTick) {
        if (sentTick == 0) return@LaunchedEffect
        follow = true
        unseen = false
        val n = list.layoutInfo.totalItemsCount
        if (n > 0) { list.animateScrollToItem(n - 1); list.scrollToItem(n - 1, BOTTOM) }
    }
    val scope = rememberCoroutineScope()

    Column(Modifier.fillMaxSize().background(T.bg).imePadding()) {
        val title = session?.title ?: session?.cwd?.substringAfterLast('/')?.ifEmpty { "~" } ?: "会话"
        TopBar(
            title, onBack = onBack,
            subtitle = {
                val (label, tone) = when {
                    readOnly -> "只读" to Tone.Idle
                    conn.state != ConnState.CONNECTED -> connLabel(conn.state, conn.detail) to connTone(conn.state, conn.detail)
                    else -> sessionStateLabel(st) ?: ("就绪" to Tone.Ok)
                }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    StatusDot(tone, 6.dp)
                    Spacer(Modifier.width(5.dp))
                    Text(label, style = MaterialTheme.typography.labelSmall.copy(color = T.muted), maxLines = 1, overflow = TextOverflow.Ellipsis)
                    // 权限模式放在顶栏（2.1.7）：原先在输入框底部，和模型标签挤在一行，模型名一长就把发送按钮挤出屏幕
                    if (!readOnly) {
                        Text(" · ", style = MaterialTheme.typography.labelSmall.copy(color = T.faint))
                        ModeSelector(mode) { if (it == "bypassPermissions") confirmBypass = true else vm.setMode(it) }
                    }
                }
            },
        ) { IconButton(onSettings) { Icon(Icons.Outlined.OutlinedSettings, "设置", tint = T.accent, modifier = Modifier.size(22.dp)) } }
        Hairline()
        ConnBanner(conn)

        Box(Modifier.weight(1f).fillMaxWidth()) {
        LazyColumn(Modifier.fillMaxSize(), state = list, contentPadding = PaddingValues(start = Gap.l, end = Gap.l, top = Gap.s, bottom = Gap.l)) {
            if (items.size >= PAGE) item {
                Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
                    TextButton({ vm.loadOlder() }) { Text("加载更早的消息", color = T.muted, style = MaterialTheme.typography.labelMedium) }
                }
            }
            if (items.isEmpty() && !readOnly) item { EmptyChat(session?.cwd) }
            items(display, key = { it.first().id }) { g -> if (g.size > 1 || g[0].kind == "image") HistoryImages(g) else ChatItem(vm, g[0]) }
            items(myRequests, key = { it.reqId }) { r -> if (r.kind == "permission") PermissionCard(vm, r) else QuestionCard(vm, r) }
            item { if (busy && !lastIsStreamingText && myRequests.isEmpty()) TypingDots() else Spacer(Modifier.height(Gap.xs)) }
        }
            // 往上翻看时：右下角「回到底部」，有新内容时显示「新消息」；点了恢复跟随
            androidx.compose.animation.AnimatedVisibility(
                !follow && !atBottom, Modifier.align(Alignment.BottomEnd).padding(end = Gap.l, bottom = Gap.m),
                enter = fadeIn(), exit = fadeOut(),
            ) {
                Row(
                    Modifier.height(36.dp).shadow(4.dp, CircleShape).clip(CircleShape).background(T.surface)
                        .clickable {
                            follow = true
                            unseen = false
                            scope.launch { val n = list.layoutInfo.totalItemsCount; if (n > 0) { list.animateScrollToItem(n - 1); list.scrollToItem(n - 1, BOTTOM) } }
                        }
                        .padding(horizontal = if (unseen) 12.dp else 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Icon(Icons.Rounded.KeyboardArrowDown, "回到底部", tint = T.accent, modifier = Modifier.size(20.dp))
                    if (unseen) Text("新消息", style = MaterialTheme.typography.labelMedium, color = T.accent)
                }
            }
        }

        if (!readOnly) Composer(
            model = model, busy = busy, enabled = conn.state == ConnState.CONNECTED || conn.state == ConnState.BACKOFF || conn.state == ConnState.WAITING_DESKTOP,
            onSend = { vm.send(it).also { ok -> if (ok) sentTick++ } }, onStop = { vm.interrupt(false) },
            attachments = attachments, preparing = preparing, onAttach = onAttach, onRemove = vm::removeImage,
            loadModels = { vm.models() }, onModel = { vm.setModel(it) }, modelInfo = modelInfo,
        )
    }

    if (confirmBypass) {
        val pending = myRequests.filter { it.kind == "permission" }
        ConfirmDialog(
            "切换到全部放行？",
            "之后所有工具调用都不再询问你。命令会在沙盒里执行：受保护目录（密钥、MyChat 数据等）读写都被拒绝，文件只能写在工作目录里。如果当前正在执行，本轮结束后会话会自动重启以启用沙盒。",
            "全部放行", danger = true,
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
    Column(Modifier.fillMaxWidth().padding(top = 96.dp, start = Gap.xxl, end = Gap.xxl), horizontalAlignment = Alignment.CenterHorizontally) {
        BrandMark(44.dp)
        Spacer(Modifier.height(Gap.l))
        Text("有什么可以帮你？", style = MaterialTheme.typography.headlineSmall)
        Spacer(Modifier.height(Gap.s))
        Text(
            shortPath(cwd), fontFamily = Mono, fontSize = 12.sp, color = T.muted, maxLines = 1, overflow = TextOverflow.Ellipsis,
            modifier = Modifier.clip(CircleShape).background(T.surfaceAlt).padding(horizontal = 10.dp, vertical = 4.dp),
        )
    }
}

/** 顶栏副标题里的权限模式：文字 + 下拉箭头，点开选择（2.1.7） */
@Composable
private fun ModeSelector(mode: String, onMode: (String) -> Unit) {
    var open by remember { mutableStateOf(false) }
    val bypass = mode == "bypassPermissions"
    Box {
        Row(
            Modifier.clip(RoundedCornerShape(6.dp)).clickable { open = true }.padding(horizontal = 2.dp, vertical = 3.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            // 全部放行时命令一律在沙盒里执行（Agent 强制），标出来让人放心
            Text(
                (MODES.firstOrNull { it.first == mode }?.second ?: mode) + if (bypass) " · 沙盒" else "",
                style = MaterialTheme.typography.labelSmall.copy(color = if (bypass) T.warning else T.accent), maxLines = 1,
            )
            Icon(Icons.Rounded.KeyboardArrowDown, "切换权限模式", Modifier.size(14.dp), tint = if (bypass) T.warning else T.accent)
        }
        DropdownMenu(open, { open = false }, Modifier.background(T.surface).widthIn(min = 240.dp)) {
            MODES.forEach { (v, label, desc) ->
                DropdownMenuItem(
                    text = {
                        Column(Modifier.padding(vertical = 6.dp)) {
                            Text(label, style = MaterialTheme.typography.titleSmall.copy(color = if (v == "bypassPermissions") T.warning else T.text))
                            Text(desc, style = MaterialTheme.typography.bodySmall)
                        }
                    },
                    trailingIcon = { if (v == mode) Icon(Icons.Rounded.Check, null, tint = T.accent, modifier = Modifier.size(18.dp)) },
                    onClick = { open = false; onMode(v) },
                )
            }
        }
    }
}

@Composable
private fun Composer(
    model: String?, busy: Boolean, enabled: Boolean,
    onSend: (String) -> Boolean, onStop: () -> Unit,
    loadModels: suspend () -> List<ModelInfo>, onModel: (String) -> Unit, modelInfo: Map<String, ModelInfo>,
    attachments: List<Images.Prepared>, preparing: Int, onAttach: (camera: Boolean) -> Unit, onRemove: (Int) -> Unit,
) {
    var text by remember { mutableStateOf("") }
    var attachMenu by remember { mutableStateOf(false) }
    var models by remember { mutableStateOf<List<ModelInfo>?>(null) }
    val scope = rememberCoroutineScope()
    Column(Modifier.fillMaxWidth().background(T.bg).navigationBarsPadding().padding(start = Gap.m, end = Gap.m, top = Gap.xs, bottom = Gap.m)) {
        Column(
            Modifier.fillMaxWidth().clip(RoundedCornerShape(22.dp)).background(T.surface).border(0.5.dp, T.faint.copy(alpha = 0.6f), RoundedCornerShape(22.dp))
                .padding(start = Gap.l, end = Gap.s, top = 14.dp, bottom = Gap.s),
        ) {
            val style = MaterialTheme.typography.bodyLarge.copy(color = T.text)
            if ((attachments.isNotEmpty() || preparing > 0) && modelInfo[model]?.vision == false) {
                Text(
                    "当前模型不能识别图片，发送前请切换到标有「可识图」的模型",
                    style = MaterialTheme.typography.bodySmall, color = T.danger, modifier = Modifier.padding(bottom = Gap.s),
                )
            }
            if (attachments.isNotEmpty() || preparing > 0) {
                Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(bottom = Gap.m), horizontalArrangement = Arrangement.spacedBy(Gap.s)) {
                    attachments.forEachIndexed { idx, a ->
                        Box(Modifier.size(64.dp)) {
                            Thumb(a.thumb, Modifier.fillMaxSize().clip(RoundedCornerShape(12.dp)))
                            Box(
                                Modifier.align(Alignment.TopEnd).padding(3.dp).size(20.dp).clip(CircleShape).background(Color.Black.copy(alpha = 0.55f))
                                    .clickable { onRemove(idx) },
                                contentAlignment = Alignment.Center,
                            ) { Icon(Icons.Rounded.Close, "移除", tint = Color.White, modifier = Modifier.size(13.dp)) }
                        }
                    }
                    repeat(preparing) {
                        Box(Modifier.size(64.dp).clip(RoundedCornerShape(12.dp)).background(T.surfaceAlt), contentAlignment = Alignment.Center) {
                            CircularProgressIndicator(Modifier.size(20.dp), color = T.muted, strokeWidth = 2.dp)
                        }
                    }
                }
            }
            Box(Modifier.fillMaxWidth().padding(end = Gap.s).heightIn(min = 24.dp, max = 168.dp)) {
                if (text.isEmpty()) Text(if (busy) "继续输入，会排在当前任务之后" else "给 Claude 发消息", style = style.copy(color = T.faint))
                BasicTextField(text, { text = it }, Modifier.fillMaxWidth(), textStyle = style, cursorBrush = SolidColor(T.accent))
            }
            Spacer(Modifier.height(Gap.m))
            Row(verticalAlignment = Alignment.CenterVertically) {
                Box {
                    Box(
                        Modifier.size(30.dp).clip(CircleShape).background(T.surfaceAlt).clickable { attachMenu = true },
                        contentAlignment = Alignment.Center,
                    ) { Icon(Icons.Rounded.Add, "添加图片", tint = T.muted, modifier = Modifier.size(20.dp)) }
                    DropdownMenu(attachMenu, { attachMenu = false }, Modifier.background(T.surface).widthIn(min = 180.dp)) {
                        DropdownMenuItem(
                            { Text("从相册选择", style = MaterialTheme.typography.titleSmall) }, onClick = { attachMenu = false; onAttach(false) },
                            leadingIcon = { Icon(Icons.Rounded.PhotoLibrary, null, tint = T.muted, modifier = Modifier.size(20.dp)) },
                        )
                        DropdownMenuItem(
                            { Text("拍照", style = MaterialTheme.typography.titleSmall) }, onClick = { attachMenu = false; onAttach(true) },
                            leadingIcon = { Icon(Icons.Rounded.PhotoCamera, null, tint = T.muted, modifier = Modifier.size(20.dp)) },
                        )
                    }
                }
                Spacer(Modifier.width(6.dp))
                Box(Modifier.weight(1f)) {
                    Pill(
                        modelInfo[model]?.name ?: prettyModel(model), onClick = { scope.launch { models = loadModels() } },
                        trailing = { Icon(Icons.Rounded.KeyboardArrowDown, null, Modifier.size(16.dp), tint = T.muted) },
                    )
                    DropdownMenu(models != null, { models = null }, Modifier.background(T.surface).widthIn(min = 200.dp)) {
                        models?.forEach { m ->
                            DropdownMenuItem(
                                {
                                    Column {
                                        Text(m.name, style = MaterialTheme.typography.titleSmall)
                                        if (m.vision != null) Text(if (m.vision) "可识图" else "仅文字", style = MaterialTheme.typography.bodySmall, color = T.muted)
                                    }
                                },
                                onClick = { models = null; onModel(m.id) },
                                trailingIcon = { if (m.id == model) Icon(Icons.Rounded.Check, null, tint = T.accent, modifier = Modifier.size(18.dp)) },
                            )
                        }
                    }
                }
                Spacer(Modifier.width(Gap.s))
                val canSend = (text.isNotBlank() || attachments.isNotEmpty()) && preparing == 0 && enabled
                val showStop = busy && text.isBlank() && attachments.isEmpty()
                Box(
                    Modifier.size(34.dp).clip(CircleShape)
                        .background(if (showStop) T.text else if (canSend) T.accent else T.surfaceAlt)
                        .clickable(enabled = showStop || canSend) { if (showStop) onStop() else if (onSend(text)) text = "" },
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(
                        if (showStop) Icons.Rounded.Stop else Icons.Rounded.ArrowUpward, if (showStop) "停止" else "发送",
                        tint = if (showStop) T.bg else if (canSend) T.onAccent else T.faint, modifier = Modifier.size(if (showStop) 18.dp else 20.dp),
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
        "session_crashed" -> "会话崩溃" to Tone.Error
        "agent_restarted" -> "Mac 端重启，已中断" to Tone.Error
        else -> i.note to Tone.Idle
    }
    "REJECTED" -> "未执行：" + when (i.note) {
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
            val maxW = (LocalConfiguration.current.screenWidthDp * 0.8f).dp
            val thumbs = remember(i.json) { i.json?.let { JSONObject(it).optJSONArray("thumbs") }?.let { a -> (0 until a.length()).map { a.getString(it) } }.orEmpty() }
            Column(Modifier.fillMaxWidth().padding(top = Gap.xl, bottom = Gap.xs), horizontalAlignment = Alignment.End) {
                if (i.text.isNotEmpty()) Text(
                    i.text,
                    style = MaterialTheme.typography.bodyLarge.let { st ->
                        val sc = LocalTextScale.current
                        st.copy(color = if (withdrawn) T.muted else T.onUserBubble, fontSize = st.fontSize * sc, lineHeight = 23.sp * sc)
                    },
                    modifier = Modifier.widthIn(max = maxW)
                        .clip(RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp, bottomStart = 20.dp, bottomEnd = 6.dp))
                        .background(if (withdrawn) T.surfaceAlt else T.userBubble).padding(horizontal = 14.dp, vertical = 9.dp),
                )
                if (thumbs.isNotEmpty()) ImageGrid(thumbs, maxW, Modifier.padding(top = if (i.text.isEmpty()) 0.dp else 6.dp))
                sendMeta(i)?.let { (label, tone) ->
                    Row(Modifier.padding(top = 6.dp, end = 2.dp), verticalAlignment = Alignment.CenterVertically) {
                        if (tone == Tone.Busy) { StatusDot(tone, 5.dp); Spacer(Modifier.width(5.dp)) }
                        Text(label, style = MaterialTheme.typography.labelSmall.copy(color = if (tone == Tone.Error) T.danger else T.faint))
                        i.cid?.let { cid ->
                            val action: Pair<String, () -> Unit>? = when (i.sendState) {
                                "FAILED" -> "重试" to { vm.retry(cid) }
                                "QUEUED", "DELIVERED" -> "撤回" to { vm.cancel(cid) }
                                else -> null
                            }
                            action?.let { (t, f) ->
                                Text(
                                    t, style = MaterialTheme.typography.labelSmall.copy(color = T.accent, fontWeight = FontWeight.SemiBold),
                                    modifier = Modifier.padding(start = Gap.s).clip(RoundedCornerShape(6.dp)).clickable { f() }.padding(horizontal = 4.dp, vertical = 2.dp),
                                )
                            }
                        }
                    }
                }
            }
        }
        "text" -> Markdown(i.text, Modifier.fillMaxWidth().padding(start = 2.dp, end = 2.dp, top = Gap.m, bottom = Gap.xs))
        "tool" -> ToolRow(i)
        "image" -> HistoryImages(listOf(i))
        "system" -> Notice(i.text, Modifier.padding(vertical = Gap.s))
    }
}

/** 历史里的图片：Agent 内联了 256px 缩略图（DV-8）；缩略图丢了就显示占位 */
@Composable
private fun HistoryImages(g: List<ChatItemEntity>) {
    val js = remember(g) { g.map { JSONObject(it.json ?: "{}") } }
    val user = js.first().optBoolean("user")
    val thumbs = js.mapNotNull { j -> j.optString("thumb").takeIf { !j.isNull("thumb") && it.isNotEmpty() } }
    val maxW = (LocalConfiguration.current.screenWidthDp * 0.8f).dp
    Box(Modifier.fillMaxWidth().padding(top = 6.dp, bottom = Gap.xs), contentAlignment = if (user) Alignment.CenterEnd else Alignment.CenterStart) {
        if (thumbs.isNotEmpty()) ImageGrid(thumbs, maxW)
        else Row(
            Modifier.clip(RoundedCornerShape(12.dp)).background(T.surfaceAlt).padding(horizontal = Gap.m, vertical = Gap.s),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(Icons.Rounded.Image, null, tint = T.muted, modifier = Modifier.size(16.dp))
            Spacer(Modifier.width(6.dp))
            Text(if (g.size > 1) "${g.size} 张图片" else "图片", style = MaterialTheme.typography.labelMedium)
        }
    }
}

/** 本机缩略图（JPEG 字节） */
@Composable
private fun Thumb(bytes: ByteArray, modifier: Modifier) {
    val bmp = remember(bytes) { runCatching { BitmapFactory.decodeByteArray(bytes, 0, bytes.size)?.asImageBitmap() }.getOrNull() }
    if (bmp != null) Image(bmp, "图片", modifier.background(T.surfaceAlt), contentScale = ContentScale.Crop)
    else Box(modifier.background(T.surfaceAlt))
}

/** 聊天里的图片：一张时按原比例显示，多张时排成方格 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ImageGrid(thumbs: List<String>, maxW: Dp, modifier: Modifier = Modifier) {
    val decoded = remember(thumbs) { thumbs.map { runCatching { android.util.Base64.decode(it, android.util.Base64.DEFAULT) }.getOrDefault(ByteArray(0)) } }
    if (decoded.size == 1) {
        val bmp = remember(decoded) { runCatching { BitmapFactory.decodeByteArray(decoded[0], 0, decoded[0].size)?.asImageBitmap() }.getOrNull() }
        if (bmp != null) {
            val ratio = (bmp.width.toFloat() / bmp.height).coerceIn(0.75f, 2f)
            val w = minOf(maxW, 200.dp)
            Image(bmp, "图片", modifier.width(w).aspectRatio(ratio).clip(RoundedCornerShape(14.dp)).background(T.surfaceAlt), contentScale = ContentScale.Crop)
            return
        }
    }
    FlowRow(modifier.widthIn(max = maxW), horizontalArrangement = Arrangement.spacedBy(4.dp, Alignment.End), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        decoded.forEach { Thumb(it, Modifier.size(80.dp).clip(RoundedCornerShape(10.dp))) }
    }
}

@Composable
private fun ToolRow(i: ChatItemEntity) {
    val j = remember(i.json) { JSONObject(i.json ?: "{}") }
    val name = j.optString("name")
    val err = j.optBoolean("isError")
    var open by remember { mutableStateOf(false) }
    Column(
        Modifier.fillMaxWidth().padding(vertical = 3.dp).clip(RoundedCornerShape(12.dp)).background(T.surfaceAlt)
            .clickable { open = !open }.animateContentSize(),
    ) {
        Row(Modifier.heightIn(min = 38.dp).padding(start = Gap.m, end = 10.dp), verticalAlignment = Alignment.CenterVertically) {
            Icon(toolIcon(name), null, tint = T.muted, modifier = Modifier.size(15.dp))
            Spacer(Modifier.width(Gap.s))
            Text(name, style = MaterialTheme.typography.labelMedium.copy(color = T.text, fontWeight = FontWeight.SemiBold))
            Spacer(Modifier.width(Gap.s))
            Text(
                toolSummary(name, j.opt("input")), style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.Normal, color = T.muted),
                maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f),
            )
            Spacer(Modifier.width(Gap.s))
            when {
                !i.isFinal -> CircularProgressIndicator(Modifier.size(13.dp), strokeWidth = 1.5.dp, color = T.muted)
                err -> Icon(Icons.Rounded.ErrorOutline, "失败", tint = T.danger, modifier = Modifier.size(16.dp))
                else -> Icon(Icons.Rounded.CheckCircle, "完成", tint = T.success, modifier = Modifier.size(16.dp))
            }
            Spacer(Modifier.width(6.dp))
            Icon(Icons.Rounded.KeyboardArrowDown, null, tint = T.faint, modifier = Modifier.size(18.dp).rotate(if (open) 180f else 0f))
        }
        if (open) Column(Modifier.padding(start = Gap.m, end = Gap.m, bottom = Gap.m), verticalArrangement = Arrangement.spacedBy(Gap.s)) {
            val input = j.opt("input")
            val cmd = (input as? JSONObject)?.optString("command")?.takeIf { name == "Bash" && it.isNotEmpty() }
            CodeBlock(cmd?.let { "$ $it" } ?: prettyJson(input), maxHeight = 220.dp)
            if (j.has("summary")) {
                Text(if (err) "错误输出" else "结果", style = MaterialTheme.typography.labelMedium)
                CodeBlock(j.optString("summary"), maxHeight = 220.dp, danger = err)
            }
        }
    }
}

private fun permissionTitle(tool: String) = when (tool) {
    "Bash" -> "运行命令"
    "Edit", "Write", "MultiEdit", "NotebookEdit" -> "修改文件"
    "WebFetch", "WebSearch" -> "访问网络"
    else -> "使用 $tool"
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun PermissionCard(vm: V2ViewModel, r: RequestEntity) {
    val j = remember(r.json) { JSONObject(r.json) }
    val tool = j.optString("toolName")
    val input = j.opt("input")
    val obj = input as? JSONObject
    // Bash 直接显示命令原文；其余参数（超时、后台、沙箱开关等）单独列出，一个都不藏
    val cmd = obj?.optString("command")?.takeIf { tool == "Bash" && it.isNotEmpty() }
    val extras = remember(r.json) {
        if (cmd == null || obj == null) null
        else JSONObject().also { e -> obj.keys().forEach { k -> if (k != "command" && k != "description") e.put(k, obj.get(k)) } }.takeIf { it.length() > 0 }
    }
    val body = cmd?.let { "$ $it" } ?: prettyJson(input)
    val desc = obj?.optString("description")?.takeIf { it.isNotEmpty() }
    val suggestions = j.optJSONArray("suggestions") ?: JSONArray()
    val denyOnly = j.optBoolean("denyOnly")
    var denying by remember { mutableStateOf(false) }
    var denyMsg by remember { mutableStateOf("") }
    var broad by remember { mutableStateOf<Int?>(null) }
    val invisible = remember(r.json) { Invisible.count(body) + Invisible.count(prettyJson(extras)) + Invisible.count(desc.orEmpty()) }
    val buttons = remember { BringIntoViewRequester() }
    LaunchedEffect(denying) { if (denying) { delay(250); buttons.bringIntoView() } }

    SectionCard(Modifier.padding(top = Gap.m, bottom = Gap.xs), spacing = Gap.m) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            IconTile(toolIcon(tool), tint = T.onAccent, bg = T.accent, size = 34.dp)
            Spacer(Modifier.width(Gap.m))
            Column(Modifier.weight(1f)) {
                Text("Claude 想要${permissionTitle(tool)}", style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold))
                Text("$tool · 需要你确认", style = MaterialTheme.typography.labelSmall.copy(color = T.muted))
            }
        }
        if (invisible > 0) Notice("包含 $invisible 个不可见或易混淆字符，已用红色标出。请仔细核对。")
        CodeBlock(body, highlightInvisible = true)
        extras?.let {
            Text("其他参数", style = MaterialTheme.typography.labelMedium)
            CodeBlock(prettyJson(it), highlightInvisible = true, maxHeight = 120.dp)
        }
        desc?.let {
            Text("Claude 的说明（未经验证）：$it", style = MaterialTheme.typography.bodySmall.copy(lineHeight = 18.sp))
        }
        if (denyOnly) Notice("内容超过 64 KB，无法完整显示，只能拒绝。", tone = Tone.Warn)
        AnimatedVisibility(denying) {
            AppTextField(denyMsg, { denyMsg = it }, null, placeholder = "告诉 Claude 为什么拒绝（可选）", singleLine = false)
        }
        Row(Modifier.bringIntoViewRequester(buttons).padding(top = Gap.xs), horizontalArrangement = Arrangement.spacedBy(Gap.s)) {
            if (denying) {
                SecondaryButton("取消", { denying = false }, Modifier.weight(1f), compact = true)
                PrimaryButton("拒绝", { vm.answerPermission(r, "deny", message = denyMsg.ifBlank { null }) }, Modifier.weight(1f), danger = true, compact = true)
            } else {
                SecondaryButton("拒绝", { denying = true }, Modifier.weight(1f), compact = true)
                if (!denyOnly) PrimaryButton("允许", { vm.answerPermission(r, "allow") }, Modifier.weight(1f), compact = true)
            }
        }
        if (!denyOnly && !denying && suggestions.length() > 0) {
            Column {
                for (k in 0 until suggestions.length()) {
                    val s = suggestions.getJSONObject(k)
                    val rules = s.optJSONArray("rules")?.let { a -> (0 until a.length()).map { a.getString(it) } } ?: emptyList()
                    Row(
                        Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp))
                            .clickable { if (s.optBoolean("scoped")) vm.answerPermission(r, "allow_always", k) else broad = k }
                            .padding(horizontal = Gap.xs, vertical = Gap.s),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text("总是允许", style = MaterialTheme.typography.labelMedium.copy(color = T.accent, fontWeight = FontWeight.SemiBold))
                        Spacer(Modifier.width(Gap.s))
                        Text(
                            rules.joinToString(), fontFamily = Mono, fontSize = 12.sp, color = T.muted, maxLines = 1, overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f, fill = false),
                        )
                    }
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

/** 提问卡片：单选或多选 + "其他"自由输入（7.3）；选项是 iOS 分组列表，选中项右侧打勾 */
@Composable
private fun QuestionCard(vm: V2ViewModel, r: RequestEntity) {
    val qs = remember(r.json) { JSONObject(r.json).optJSONArray("questions") ?: JSONArray() }
    val chosen = remember { mutableStateMapOf<String, Set<String>>() }
    val other = remember { mutableStateMapOf<String, String>() }
    SectionCard(Modifier.padding(top = Gap.m, bottom = Gap.xs), spacing = Gap.m) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            IconTile(Icons.Rounded.QuestionAnswer, tint = T.onAccent, bg = T.accent, size = 34.dp)
            Spacer(Modifier.width(Gap.m))
            Text("Claude 有问题想问你", style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold))
        }
        for (i in 0 until qs.length()) {
            val q = qs.getJSONObject(i)
            val question = q.optString("question")
            val multi = q.optBoolean("multiSelect")
            Column(verticalArrangement = Arrangement.spacedBy(Gap.s)) {
                Text(question, style = MaterialTheme.typography.bodyLarge.copy(lineHeight = 24.sp))
                if (multi) Text("可多选", style = MaterialTheme.typography.labelSmall)
                val opts = q.optJSONArray("options") ?: JSONArray()
                Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(T.bg)) {
                    for (k in 0 until opts.length()) {
                        val o = opts.getJSONObject(k)
                        val label = o.optString("label")
                        val sel = label in chosen[question].orEmpty()
                        if (k > 0) HorizontalDivider(Modifier.padding(start = 14.dp), thickness = 0.5.dp, color = T.outline)
                        Row(
                            Modifier.fillMaxWidth().clickable {
                                val cur = chosen[question].orEmpty()
                                chosen[question] = if (multi) (if (label in cur) cur - label else cur + label) else setOf(label)
                            }.padding(horizontal = 14.dp, vertical = 11.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                Text(label, style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.Normal))
                                o.optString("description").takeIf { it.isNotEmpty() }?.let { Text(it, style = MaterialTheme.typography.bodySmall.copy(lineHeight = 17.sp)) }
                            }
                            Spacer(Modifier.width(Gap.s))
                            Box(Modifier.size(20.dp), contentAlignment = Alignment.Center) {
                                if (sel) Icon(Icons.Rounded.Check, "已选", tint = T.accent, modifier = Modifier.size(20.dp))
                            }
                        }
                    }
                }
                AppTextField(other[question] ?: "", { other[question] = it }, null, placeholder = "其他（自己写）")
            }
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
        }, Modifier.fillMaxWidth(), compact = true, enabled = qs.length() > 0 && (0 until qs.length()).all { i ->
            val question = qs.getJSONObject(i).optString("question")
            chosen[question].orEmpty().isNotEmpty() || !other[question].isNullOrBlank()
        })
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
        containerColor = T.bg, dragHandle = null, shape = RoundedCornerShape(topStart = 24.dp, topEnd = 24.dp),
    ) {
        Column(Modifier.fillMaxWidth().navigationBarsPadding()) {
            Column(
                Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()).padding(horizontal = Gap.page, vertical = Gap.xxl),
                verticalArrangement = Arrangement.spacedBy(Gap.m),
            ) {
                IconTile(Icons.Rounded.Shield, size = 44.dp)
                Text("这个项目带有设置文件", style = MaterialTheme.typography.headlineSmall)
                Text(
                    "${shortPath(j.optString("cwd"))} 里的设置可以让 Claude 自动执行命令（hooks）或跳过审批。只信任你认识的内容；不信任的文件不会加载，会话照常进行。",
                    style = MaterialTheme.typography.bodyMedium.copy(color = T.muted),
                )
                Spacer(Modifier.height(Gap.xs))
                for (i in 0 until files.length()) {
                    val f = files.getJSONObject(i)
                    val p = f.getString("path")
                    val on = accept[p] == true
                    SectionCard(border = if (on) T.accent.copy(alpha = 0.6f) else T.outline) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                Text(p.substringAfterLast('/'), style = MaterialTheme.typography.titleMedium)
                                Text("${f.optString("source")} · ${shortPath(p.substringBeforeLast('/'))}", style = MaterialTheme.typography.bodySmall, maxLines = 2)
                            }
                            Spacer(Modifier.width(Gap.s))
                            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                                Switch(on, { accept[p] = it }, colors = SwitchDefaults.colors(checkedTrackColor = T.accent, checkedThumbColor = T.onAccent, uncheckedTrackColor = T.surfaceAlt, uncheckedBorderColor = T.outline, uncheckedThumbColor = T.faint))
                                Text(if (on) "信任" else "不信任", style = MaterialTheme.typography.labelSmall.copy(color = if (on) T.accent else T.faint))
                            }
                        }
                        f.optString("parseError").takeIf { it.isNotEmpty() }?.let { Notice("格式错误：$it") }
                        f.optJSONArray("hooks")?.takeIf { it.length() > 0 }?.let { hooks ->
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Icon(Icons.Rounded.Warning, null, tint = T.danger, modifier = Modifier.size(15.dp))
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
            Hairline()
            Box(Modifier.fillMaxWidth().background(T.bg).padding(horizontal = Gap.l, vertical = Gap.m)) {
                val n = accept.values.count { it }
                PrimaryButton(if (n == 0) "都不信任，继续" else "信任 $n 个文件，继续", { vm.decideSettings(review, accept.toMap()) }, Modifier.fillMaxWidth())
            }
        }
    }
}

@Composable
private fun RuleList(title: String, a: JSONArray?, accent: Color?) {
    if (a == null || a.length() == 0) return
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(title, style = MaterialTheme.typography.titleSmall.copy(color = accent ?: T.text))
        Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(T.code).padding(horizontal = Gap.m, vertical = 10.dp), verticalArrangement = Arrangement.spacedBy(Gap.xs)) {
            for (k in 0 until a.length()) Text(a.get(k).toString(), fontFamily = Mono, fontSize = 12.sp, lineHeight = 18.sp, color = T.text)
        }
    }
}

// ============================ 设置页 ============================

@Composable
private fun SettingsScreen(vm: V2ViewModel, onBack: () -> Unit, onLogout: () -> Unit) {
    val conn by vm.connection.collectAsState()
    var info by remember { mutableStateOf<JSONObject?>(null) }
    var confirmUnpair by remember { mutableStateOf(false) }
    var showDeny by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    BackHandler(onBack = onBack)
    LaunchedEffect(conn.state) { if (conn.state == ConnState.CONNECTED) info = vm.settingsInfo() }

    Column(Modifier.fillMaxSize().background(T.bg)) {
        TopBar("设置", onBack = onBack)
        Column(Modifier.verticalScroll(rememberScrollState()).navigationBarsPadding().imePadding().padding(horizontal = Gap.l)) {
            (info?.opt("alert") as? JSONObject)?.let {
                Notice(it.optString("message", it.toString()), Modifier.padding(top = Gap.s))
            }

            SectionLabel("连接")
            SectionCard(padding = PaddingValues(0.dp), spacing = 0.dp) {
                ListRow("Mac", connLabel(conn.state, conn.detail), leading = { IconTile(Icons.Rounded.Laptop, size = 36.dp) }, trailing = { StatusDot(connTone(conn.state, conn.detail), 8.dp) })
                InsetDivider()
                ListRow("本机指纹", vm.fingerprint, leading = { IconTile(Icons.Rounded.Lock, size = 36.dp) }, monoSubtitle = true)
            }

            // ~~「总是允许」的规则~~（2026-12-12，2.1.9 移除）：只能看不能改、格式难懂；改在 Mac 上用 rules / rules-remove 管理
            info?.optJSONArray("denyList")?.let { deny ->
                SectionLabel("受保护的路径")
                SectionCard(padding = PaddingValues(0.dp), spacing = 0.dp) {
                    ListRow(
                        "Claude 无法访问 ${deny.length()} 处", "密钥、凭证、浏览器数据、聊天记录等", leading = { IconTile(Icons.Rounded.Shield, size = 36.dp) },
                        trailing = { Icon(if (showDeny) Icons.Rounded.ExpandLess else Icons.Rounded.ExpandMore, null, tint = T.faint) }, onClick = { showDeny = !showDeny },
                    )
                    AnimatedVisibility(showDeny) {
                        Column(Modifier.padding(start = 66.dp, end = Gap.l, bottom = Gap.l), verticalArrangement = Arrangement.spacedBy(Gap.xs)) {
                            for (k in 0 until deny.length()) Text(deny.getString(k), fontFamily = Mono, fontSize = 12.sp, color = T.muted)
                        }
                    }
                }
            }

            SectionLabel("外观")
            val ctx = LocalContext.current
            val appearance by remember { Appearance.flow(ctx) }.collectAsState()
            SectionCard(padding = PaddingValues(0.dp), spacing = 0.dp) {
                Appearance.entries.forEachIndexed { i, a ->
                    if (i > 0) InsetDivider(16.dp)
                    ListRow(
                        a.label, if (a == Appearance.System) "随手机的深色模式自动切换" else null,
                        trailing = { if (a == appearance) Icon(Icons.Rounded.Check, null, tint = T.accent, modifier = Modifier.size(20.dp)) },
                        onClick = { Appearance.set(ctx, a) },
                    )
                }
            }

            SectionLabel("字体大小")
            val textSize by remember { TextSize.flow(ctx) }.collectAsState()
            SectionCard {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(Gap.s)) {
                    TextSize.entries.forEach { ts ->
                        val sel = ts == textSize
                        Column(
                            Modifier.weight(1f).height(64.dp).clip(RoundedCornerShape(12.dp))
                                .background(if (sel) T.accent.copy(alpha = 0.12f) else T.surfaceAlt)
                                .border(if (sel) 1.5.dp else 0.dp, if (sel) T.accent else Color.Transparent, RoundedCornerShape(12.dp))
                                .clickable { TextSize.set(ctx, ts) },
                            horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center,
                        ) {
                            Text("A", fontSize = 17.sp * ts.scale, fontWeight = FontWeight.SemiBold, color = if (sel) T.accent else T.text)
                            Text(ts.label, style = MaterialTheme.typography.labelSmall, color = if (sel) T.accent else T.muted)
                        }
                    }
                }
                // 预览：和聊天正文同样的渲染
                CompositionLocalProvider(LocalTextScale provides textSize.scale) {
                    Markdown("预览：这是聊天里的正文，**加粗**和 `代码` 也会一起变大或变小。", Modifier.fillMaxWidth().padding(top = Gap.s))
                }
            }

            SectionLabel("App 更新")
            UpdateCard(vm, full = true)

            SectionLabel("账号")
            SectionCard(padding = PaddingValues(0.dp), spacing = 0.dp) {
                ListRow(
                    "解除与 Mac 的配对", "之后需要重新扫码", leading = { IconTile(Icons.Rounded.LinkOff, tint = T.danger, bg = T.dangerSoft, size = 36.dp) },
                    onClick = { confirmUnpair = true }, titleColor = T.danger,
                )
                InsetDivider()
                ListRow("退出登录", "清除本机保存的中继账号", leading = { IconTile(Icons.AutoMirrored.Rounded.Logout, tint = T.muted, bg = T.surfaceAlt, size = 36.dp) }, onClick = onLogout)
            }
            Spacer(Modifier.height(Gap.xxxl))
        }
    }
    if (confirmUnpair) ConfirmDialog(
        "解除配对？", "本机将不再信任这台 Mac，Mac 也会删除本机。之后需要在 Mac 上重新运行 pair 并扫码。", "解除配对", danger = true,
        onConfirm = { confirmUnpair = false; vm.unpair() }, onDismiss = { confirmUnpair = false },
    )
}

/** 足够大的偏移：LazyColumn 会把它夹到内容末尾，即滚到最后一项的底部 */
private const val BOTTOM = Int.MAX_VALUE / 4
