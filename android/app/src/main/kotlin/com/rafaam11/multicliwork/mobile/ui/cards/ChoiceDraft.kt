package com.rafaam11.multicliwork.mobile.ui.cards

import com.rafaam11.multicliwork.mobile.remote.Question
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/**
 * A question card's answers before they are sent: per question either option numbers (1-based) or one typed
 * line. Immutable, so a screen can keep it in state. A typed answer and picks replace each other; a multiple
 * choice question takes no typed answer (the dialog's free-text row only exists for single choice here).
 */
data class ChoiceDraft(val questions: List<Question>, private val picks: List<Set<Int>>, private val texts: List<String?>) {
    fun picks(question: Int): Set<Int> = picks[question]

    fun text(question: Int): String? = texts[question]

    fun toggle(question: Int, option: Int): ChoiceDraft {
        val current = picks[question]
        val next = when {
            !questions[question].multiSelect -> setOf(option)
            option in current -> current - option
            else -> current + option
        }
        return copy(picks = picks.replaced(question, next), texts = texts.replaced(question, null))
    }

    /** Line breaks become spaces: Enter in the dialog's field would submit early. */
    fun setText(question: Int, text: String): ChoiceDraft {
        if (questions[question].multiSelect) return this
        val line = text.replace(Regex("[\\r\\n\\u0000-\\u001f\\u007f]+"), " ")
        return copy(picks = picks.replaced(question, emptySet()), texts = texts.replaced(question, line))
    }

    val complete: Boolean
        get() = questions.indices.all { picks[it].isNotEmpty() || !texts[it].isNullOrBlank() }

    /** The `choices` of a choose answer, in question order. */
    fun choices(): JsonArray = buildJsonArray {
        for (index in questions.indices) {
            val text = texts[index]
            add(
                if (!text.isNullOrBlank()) buildJsonObject { put("text", text) }
                else buildJsonObject { put("picks", JsonArray(picks[index].sorted().map(::JsonPrimitive))) },
            )
        }
    }

    companion object {
        fun start(questions: List<Question>) = ChoiceDraft(questions, questions.map { emptySet() }, questions.map { null })
    }
}

private fun <T> List<T>.replaced(index: Int, value: T): List<T> = mapIndexed { i, old -> if (i == index) value else old }
