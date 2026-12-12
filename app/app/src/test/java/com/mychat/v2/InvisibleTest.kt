package com.mychat.v2

import com.mychat.v2.ui.Invisible
import org.junit.Assert.assertEquals
import org.junit.Test

class InvisibleTest {
    @Test
    fun plainTextUnchanged() {
        val s = "ls -la ~/proj\n\techo \"中文\" 😀"
        assertEquals(listOf(Invisible.Segment(s, false)), Invisible.segments(s))
    }

    @Test
    fun bidiOverrideAndZeroWidthHighlighted() {
        val s = "echo safe‮​mr"
        assertEquals(
            listOf(Invisible.Segment("echo safe", false), Invisible.Segment("⟦U+202E⟧", true), Invisible.Segment("⟦U+200B⟧", true), Invisible.Segment("mr", false)),
            Invisible.segments(s),
        )
    }

    @Test
    fun otherSuspicious() {
        for (cp in listOf(0x00a0, 0x3000, 0xfeff, 0x2066, 0x1b, 0x0d, 0xe0041, 0xe000)) {
            assertEquals("U+%04X".format(cp), 1, Invisible.count(String(Character.toChars(cp))))
        }
    }
}

class FormatTest {
    @Test
    fun prettyModel() {
        assertEquals("Opus 5.5", com.mychat.v2.ui.prettyModel("claude-opus-5-5"))
        assertEquals("Sonnet 4.5", com.mychat.v2.ui.prettyModel("claude-sonnet-4-5-20250929"))
        assertEquals("glm-5.3", com.mychat.v2.ui.prettyModel("glm-5.3"))
        assertEquals("Haiku 5.5", com.mychat.v2.ui.prettyModel("claude-haiku-5-5"))
        assertEquals("模型", com.mychat.v2.ui.prettyModel(null))
    }

    @Test
    fun shortPath() {
        assertEquals("~/proj", com.mychat.v2.ui.shortPath("/Users/alex/proj"))
        assertEquals("/opt/x", com.mychat.v2.ui.shortPath("/opt/x"))
    }
}
