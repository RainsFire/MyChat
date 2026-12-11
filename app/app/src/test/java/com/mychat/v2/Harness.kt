package com.mychat.v2

import org.json.JSONObject
import java.io.File
import java.io.Writer
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit

/**
 * 启动 relay/test/v2-harness.js（真实 relay + 真实 Node v2 Agent，假 SDK），一行一个 JSON 交互。
 * 没有 node 或依赖时返回 null，调用方用 assumeTrue 跳过。
 */
class Harness private constructor(private val proc: Process) : AutoCloseable {
    private val writer: Writer = proc.outputStream.bufferedWriter()
    private val lines = LinkedBlockingQueue<JSONObject>()
    lateinit var ready: JSONObject
        private set

    companion object {
        fun repoRoot(): File {
            var dir: File? = File("").absoluteFile
            while (dir != null && !File(dir, "relay/test/v2-harness.js").exists()) dir = dir.parentFile
            return dir ?: error("找不到仓库根目录")
        }

        private fun node(): String? = listOf("node", "/opt/homebrew/bin/node", "/usr/local/bin/node").firstOrNull {
            try {
                ProcessBuilder(it, "--version").start().waitFor(5, TimeUnit.SECONDS)
            } catch (e: Exception) {
                false
            }
        }

        fun start(): Harness? {
            val node = node() ?: return null
            val root = repoRoot()
            if (!File(root, "agent/node_modules/ws").exists()) return null
            val pb = ProcessBuilder(node, "relay/test/v2-harness.js").directory(root).redirectError(ProcessBuilder.Redirect.INHERIT)
            pb.environment()["HARNESS_PORT"] = (19100 + java.util.Random().nextInt(800)).toString()
            pb.environment().remove("ANTHROPIC_API_KEY")
            val h = Harness(pb.start())
            h.ready = h.next("ready", 30)
            return h
        }
    }

    init {
        Thread {
            val r = proc.inputStream.bufferedReader()
            while (true) {
                val line = r.readLine() ?: break
                try {
                    lines.put(JSONObject(line))
                } catch (e: Exception) { /* 日志行 */ }
            }
        }.apply { isDaemon = true }.start()
    }

    fun cmd(o: JSONObject) {
        writer.write(o.toString() + "\n")
        writer.flush()
    }

    fun next(event: String, sec: Long = 10): JSONObject {
        val end = System.currentTimeMillis() + sec * 1000
        while (true) {
            val left = end - System.currentTimeMillis()
            check(left > 0) { "等待 harness 事件 $event 超时" }
            val m = lines.poll(left, TimeUnit.MILLISECONDS) ?: continue
            if (m.optString("event") == event) return m
        }
    }

    /** 让 Agent 发出配对码；answer 为终端里的 y/n */
    fun pairCode(answer: Boolean = true): JSONObject {
        cmd(JSONObject().put("cmd", "pair").put("answer", answer))
        return next("qr").getJSONObject("qr")
    }

    val home: String get() = ready.getString("home")

    override fun close() {
        writer.close()
        if (!proc.waitFor(10, TimeUnit.SECONDS)) proc.destroyForcibly()
    }
}
