package com.mychat.v2

import com.mychat.v2.notify.NotifyText
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** 通知文案与"能否在通知栏允许"的判定（3.11） */
class NotifyTest {
    private fun req(tool: String, input: JSONObject, denyOnly: Boolean = false) =
        JSONObject().put("toolName", tool).put("input", input).put("denyOnly", denyOnly).toString()

    @Test
    fun bash_shortCommand_allowed() {
        val p = NotifyText.permission(req("Bash", JSONObject().put("command", "ls -la").put("description", "列目录")))
        assertEquals("Claude 想要运行命令", p.title)
        assertEquals("$ ls -la", p.body)
        assertTrue(p.allowInNotification)
    }

    @Test
    fun bash_extraParams_shownInBody() {
        val p = NotifyText.permission(req("Bash", JSONObject().put("command", "make").put("dangerouslyDisableSandbox", true)))
        assertTrue(p.body.contains("dangerouslyDisableSandbox: true"))
    }

    @Test
    fun invisibleChars_notAllowed() {
        assertFalse(NotifyText.permission(req("Bash", JSONObject().put("command", "rm -rf ‮~"))).allowInNotification)
        // 说明里藏不可见字符也不行
        assertFalse(NotifyText.permission(req("Bash", JSONObject().put("command", "ls").put("description", "a​b"))).allowInNotification)
    }

    @Test
    fun longOrDenyOnly_notAllowed() {
        assertFalse(NotifyText.permission(req("Bash", JSONObject().put("command", "x".repeat(NotifyText.MAX_ALLOW_BODY + 1)))).allowInNotification)
        assertFalse(NotifyText.permission(req("Bash", JSONObject().put("command", (1..20).joinToString("\n")))).allowInNotification)
        assertFalse(NotifyText.permission(req("Bash", JSONObject().put("command", "ls"), denyOnly = true)).allowInNotification)
    }

    @Test
    fun edit_showsJsonWithPlainSlashes() {
        val p = NotifyText.permission(req("Write", JSONObject().put("file_path", "/tmp/a.txt").put("content", "hi")))
        assertEquals("Claude 想要修改文件", p.title)
        assertTrue(p.body.contains("/tmp/a.txt"))
    }

    @Test
    fun preview_and_question() {
        assertEquals("标题 正文 [代码] 结束", NotifyText.preview("# 标题\n\n**正文**\n```kotlin\nval x = 1\n```\n结束"))
        assertEquals("回复已完成", NotifyText.preview(null))
        val q = JSONObject().put("input", JSONObject().put("questions", org.json.JSONArray().put(JSONObject().put("question", "用哪个数据库？")))).toString()
        assertEquals("用哪个数据库？", NotifyText.question(q))
    }
}
