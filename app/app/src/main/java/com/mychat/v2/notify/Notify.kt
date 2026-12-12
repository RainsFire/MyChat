package com.mychat.v2.notify

import com.mychat.v2.data.RequestEntity
import com.mychat.v2.ui.Invisible
import org.json.JSONObject

/**
 * 通知出口（设计文档 NT-01 / NT-02 / 3.11）。仓库层只认这个接口，单元测试用假实现，Android 上是 [AndroidNotifier]。
 */
interface Notifier {
    /** 某个会话的一轮回复完成（同一会话只保留最新一条） */
    fun reply(sid: String, title: String, preview: String)

    /** 审批或提问；每个 reqId 一条，可在通知栏操作 */
    fun request(req: RequestEntity, sessionTitle: String)

    fun cancelRequest(reqId: String)
    fun cancelReply(sid: String)

    /** Mac 上发布了新版本 */
    fun update(versionName: String) {}
}

object NoopNotifier : Notifier {
    override fun reply(sid: String, title: String, preview: String) {}
    override fun request(req: RequestEntity, sessionTitle: String) {}
    override fun cancelRequest(reqId: String) {}
    override fun cancelReply(sid: String) {}
}

/** 通知文案（纯函数，便于测试） */
object NotifyText {
    /** 通知栏里能完整看清的上限；超过就只给"拒绝"和"查看" */
    const val MAX_ALLOW_BODY = 500
    private const val MAX_ALLOW_LINES = 8

    data class Permission(val title: String, val body: String, val allowInNotification: Boolean)

    fun permission(json: String): Permission {
        val j = JSONObject(json)
        val tool = j.optString("toolName")
        val input = j.opt("input")
        val obj = input as? JSONObject
        val cmd = obj?.optString("command")?.takeIf { tool == "Bash" && it.isNotEmpty() }
        // 除 command / description 以外的参数（超时、后台、关闭沙箱…）也要看得到，否则不允许在通知栏放行
        val extras = obj?.keys()?.asSequence()?.filter { cmd != null && it != "command" && it != "description" }?.toList().orEmpty()
        val body = when {
            cmd != null -> "$ $cmd" + if (extras.isEmpty()) "" else "\n" + extras.joinToString("\n") { "$it: ${obj!!.get(it)}" }
            obj != null -> obj.toString(2).replace("\\/", "/")
            else -> input?.toString().orEmpty()
        }
        val desc = obj?.optString("description").orEmpty()
        val clean = Invisible.count(body) == 0 && Invisible.count(desc) == 0
        val allow = !j.optBoolean("denyOnly") && clean && body.length <= MAX_ALLOW_BODY && body.lines().size <= MAX_ALLOW_LINES
        return Permission("Claude 想要${verb(tool)}", body, allow)
    }

    fun question(json: String): String {
        val qs = JSONObject(json).optJSONObject("input")?.optJSONArray("questions") ?: return "Claude 有问题想问你"
        return (0 until qs.length()).joinToString("\n") { qs.getJSONObject(it).optString("question") }.ifBlank { "Claude 有问题想问你" }
    }

    fun verb(tool: String) = when (tool) {
        "Bash" -> "运行命令"
        "Edit", "Write", "MultiEdit", "NotebookEdit" -> "修改文件"
        "WebFetch", "WebSearch" -> "访问网络"
        else -> "使用 $tool"
    }

    /** 回复预览：去掉 Markdown 里最扎眼的符号，压成一段 */
    fun preview(text: String?): String =
        text.orEmpty().replace(Regex("```[\\s\\S]*?```"), "[代码]").replace(Regex("[#*`>]+"), "").replace(Regex("\\s+"), " ").trim()
            .take(300).ifEmpty { "回复已完成" }
}
