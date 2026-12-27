package com.rafaam11.multicliwork.mobile.ui.read

import com.rafaam11.multicliwork.mobile.notify.SessionSummary
import com.rafaam11.multicliwork.mobile.remote.Conversation
import com.rafaam11.multicliwork.mobile.remote.ConversationView
import com.rafaam11.multicliwork.mobile.remote.Pending
import com.rafaam11.multicliwork.mobile.remote.PendingKind
import com.rafaam11.multicliwork.mobile.remote.Question
import com.rafaam11.multicliwork.mobile.remote.RunningTool
import com.rafaam11.multicliwork.mobile.remote.TalkItem
import com.rafaam11.multicliwork.mobile.remote.TurnPreview
import com.rafaam11.multicliwork.mobile.ui.turn.waitPreview
import org.junit.Assert.assertEquals
import org.junit.Test

class ReadTest {
    @Test
    fun readsTheBlocksAgentsWrite() {
        assertEquals(
            listOf(
                Block.Heading(2, "제목"),
                Block.Paragraph("첫 줄\n둘째 줄"),
                Block.Item(0, "•", "하나\n이어서"),
                Block.Item(1, "•", "안쪽"),
                Block.Item(0, "2.", "둘"),
                Block.Table(listOf(listOf("a", "b|c"), listOf("1", ""))),
                Block.Code("| x |\n  y"),
                Block.Quote("인용"),
                Block.Rule,
                Block.Paragraph("끝"),
            ),
            parseMarkdown("## 제목\n첫 줄\n둘째 줄\n- 하나\n  이어서\n  - 안쪽\n2. 둘\n\n| a | b\\|c |\n|---|:-:|\n| 1 |\n\n```ts\n| x |\n  y\n```\n> 인용\n\n---\n끝"),
        )
    }

    @Test
    fun keepsUnfinishedOrPlainTextAsItIs() {
        assertEquals(listOf(Block.Code("아직")), parseMarkdown("```\n아직"))
        assertEquals(listOf(Block.Paragraph("a | b")), parseMarkdown("a | b"))
        assertEquals(listOf(Span("2 * 3 * 4 와 __init__ 와 **열림")), parseInline("2 * 3 * 4 와 __init__ 와 **열림"))
    }

    @Test
    fun readsInlineMarks() {
        assertEquals(
            listOf(Span("굵게 ", bold = true), Span("코드", bold = true, code = true), Span("는 "), Span("링크", url = "https://a.b"), Span(" [나쁜](javascript:x) "), Span("기울임", italic = true)),
            parseInline("**굵게 `코드`**는 [링크](https://a.b) [나쁜](javascript:x) *기울임*"),
        )
    }

    private val session = SessionSummary("s1", "세션", "working", projectName = "mcw", turn = TurnPreview("요청", "t", "답", "t"))
    private fun view(vararg items: TalkItem) = ConversationView("h", "s1", true, Conversation(items.toList(), RunningTool("Bash", "npm test", null), true))

    @Test
    fun listsTheTalkAndWhatRunsNow() {
        val rows = talkRows(session, view(TalkItem.Said("1", true, "가"), TalkItem.Said("1", false, "나")), null)
        assertEquals(listOf("more", "talk/1", "talk/1/2", "running"), rows.map { it.key })
        assertEquals(TalkRow.Running(RunningTool("Bash", "npm test", null)), rows.last())
    }

    @Test
    fun fallsBackToTheLastTurnAndEndsWithTheQuestion() {
        val asking = session.copy(status = "awaiting-approval", pending = Pending(1, PendingKind.QUESTION, null, null, listOf(Question("**어느** 쪽?", "", false, emptyList())), null, true, false))
        assertEquals(listOf("prompt", "reply", "asking"), talkRows(asking, ConversationView("h", "s1", true, null), null).map { it.key })
        assertEquals("mcw · 어느 쪽?", waitPreview(asking))
        assertEquals("mcw · 답", waitPreview(session.copy(status = "awaiting-input")))
        assertEquals(listOf("empty"), talkRows(session.copy(status = "idle", turn = null), null, null).map { it.key })
    }
}
