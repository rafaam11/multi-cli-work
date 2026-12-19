package com.rafaam11.multicliwork.mobile.ui.cards

import com.rafaam11.multicliwork.mobile.notify.SessionSummary
import com.rafaam11.multicliwork.mobile.remote.Pending
import com.rafaam11.multicliwork.mobile.remote.PendingKind
import com.rafaam11.multicliwork.mobile.remote.Question
import com.rafaam11.multicliwork.mobile.remote.QuestionOption
import org.junit.Assert.assertEquals
import org.junit.Test

class CardModelTest {
    private val answering = setOf("turns-v1", "pending-v1", "answer-v1")
    private val question = Question("색?", "", false, listOf(QuestionOption("red", ""), QuestionOption("blue", "")))
    private fun pending(kind: PendingKind, id: Long? = 4, answerable: Boolean = true, questions: List<Question> = emptyList(), plan: String? = null) =
        Pending(id, kind, "Bash", "npm test", questions, plan, answerable, truncated = false)
    private fun waiting(pending: Pending?, kind: String = "claude") = SessionSummary("s1", "L", "awaiting-approval", kind = kind, pending = pending)

    @Test
    fun opensOnlyTheTerminalOnAnOlderPc() {
        assertEquals(CardActions.TerminalOnly, cardActions(waiting(pending(PendingKind.PERMISSION)), setOf("turns-v1", "pending-v1")))
        assertEquals(CardActions.TerminalOnly, cardActions(SessionSummary("s1", "L", "awaiting-input", kind = "claude"), emptySet()))
    }

    @Test
    fun answersEachKindOfApprovalTheCardCanAnswer() {
        assertEquals(CardActions.Permission(4), cardActions(waiting(pending(PendingKind.PERMISSION)), answering))
        assertEquals(CardActions.Choose(4, listOf(question)), cardActions(waiting(pending(PendingKind.QUESTION, questions = listOf(question))), answering))
        assertEquals(CardActions.Plan(4, "# 계획"), cardActions(waiting(pending(PendingKind.PLAN, plan = "# 계획")), answering))
    }

    @Test
    fun leavesTheRestToTheTerminal() {
        assertEquals(CardActions.TerminalOnly, cardActions(waiting(null), answering))
        assertEquals(CardActions.TerminalOnly, cardActions(waiting(pending(PendingKind.PERMISSION, answerable = false)), answering))
        assertEquals(CardActions.TerminalOnly, cardActions(waiting(pending(PendingKind.PERMISSION, id = null)), answering))
        assertEquals(CardActions.TerminalOnly, cardActions(waiting(pending(PendingKind.QUESTION)), answering))
        assertEquals(CardActions.TerminalOnly, cardActions(waiting(pending(PendingKind.PLAN)), answering))
        assertEquals(CardActions.TerminalOnly, cardActions(SessionSummary("s1", "L", "working", kind = "claude"), answering))
    }

    @Test
    fun repliesInTextOnlyToAgentsThatTakeIt() {
        assertEquals(CardActions.Reply, cardActions(SessionSummary("s1", "L", "awaiting-input", kind = "claude"), answering))
        assertEquals(CardActions.Reply, cardActions(SessionSummary("s1", "L", "awaiting-input", kind = "codex"), answering))
        assertEquals(CardActions.TerminalOnly, cardActions(SessionSummary("s1", "L", "awaiting-input", kind = "powershell"), answering))
    }
}
