package com.rafaam11.multicliwork.mobile.ui.cards

import com.rafaam11.multicliwork.mobile.remote.Question
import com.rafaam11.multicliwork.mobile.remote.QuestionOption
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ChoiceDraftTest {
    private fun question(multiSelect: Boolean, count: Int = 3) =
        Question("Q", "", multiSelect, (1..count).map { QuestionOption("o$it", "") })

    @Test
    fun aSingleChoiceKeepsTheLastTap() {
        var draft = ChoiceDraft.start(listOf(question(false)))
        assertFalse(draft.complete)
        draft = draft.toggle(0, 1).toggle(0, 3)
        assertEquals(setOf(3), draft.picks(0))
        assertTrue(draft.complete)
        assertEquals("""[{"picks":[3]}]""", draft.choices().toString())
    }

    @Test
    fun aMultipleChoiceTogglesAndNeedsOne() {
        var draft = ChoiceDraft.start(listOf(question(true)))
        draft = draft.toggle(0, 3).toggle(0, 1).toggle(0, 2).toggle(0, 2)
        assertEquals("""[{"picks":[1,3]}]""", draft.choices().toString())
        draft = draft.toggle(0, 1).toggle(0, 3)
        assertFalse(draft.complete)
    }

    @Test
    fun aTypedAnswerReplacesThePicksAndTheOtherWayRound() {
        var draft = ChoiceDraft.start(listOf(question(false))).toggle(0, 2).setText(0, "보라\n색")
        assertEquals(emptySet<Int>(), draft.picks(0))
        assertEquals("""[{"text":"보라 색"}]""", draft.choices().toString())
        draft = draft.toggle(0, 1)
        assertEquals(null, draft.text(0))
        assertEquals("""[{"picks":[1]}]""", draft.choices().toString())
        assertFalse(ChoiceDraft.start(listOf(question(false))).setText(0, "   ").complete)
    }

    @Test
    fun aMultipleChoiceTakesNoTypedAnswer() {
        val draft = ChoiceDraft.start(listOf(question(true))).setText(0, "x")
        assertEquals(null, draft.text(0))
        assertFalse(draft.complete)
    }

    @Test
    fun everyQuestionNeedsAnAnswerAndTheyGoInOrder() {
        var draft = ChoiceDraft.start(listOf(question(true, 2), question(false, 2)))
        draft = draft.toggle(0, 2)
        assertFalse(draft.complete)
        draft = draft.setText(1, "teal")
        assertTrue(draft.complete)
        assertEquals("""[{"picks":[2]},{"text":"teal"}]""", draft.choices().toString())
    }
}
